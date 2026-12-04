// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {PriceModule} from "../../src/PriceModule.sol";
import {Feeds, FxSource, Observation, Update} from "../../src/interfaces/IPriceModule.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

contract PriceModuleTest is BaseTest {
    function _now() internal view returns (uint40) {
        return uint40(block.timestamp);
    }

    function _fx(uint128 value, uint40 timestamp, FxSource source) internal pure returns (Update memory) {
        return Update({feedId: FX_TRY, value: value, timestamp: timestamp, source: source});
    }

    // ---- configuration

    function test_setFeeds_storesAndSetsTheJumpLimitOfBothFeeds() public {
        bytes32 navId = keccak256("nav:mBRL");
        bytes32 fxId = keccak256("fx:BRL/USD");
        Feeds memory f = _feeds(navId, fxId);
        f.maxJump = 0.07e18;

        vm.expectEmit(address(priceModule));
        emit Events.FeedsSet(bob, navId, fxId);
        vm.prank(admin);
        priceModule.setFeeds(bob, f);

        Feeds memory stored = priceModule.feeds(bob);
        assertEq(stored.navFeedId, navId);
        assertEq(stored.fxFeedId, fxId);
        assertEq(stored.navMaxAge, 36 hours);
        assertEq(stored.fxMaxAgeMarket, 10 minutes);
        assertEq(stored.fxMaxAgeOffHours, 60 minutes);
        assertEq(priceModule.maxJumpOf(navId), 0.07e18);
        assertEq(priceModule.maxJumpOf(fxId), 0.07e18);
    }

    function test_setFeeds_onlyCurator() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        priceModule.setFeeds(bob, _feeds(0, 0));
    }

    function test_setFeeds_rejectsMissingLimits() public {
        vm.startPrank(admin);
        Feeds memory f = _feeds(0, 0);
        f.maxJump = 0;
        vm.expectRevert(Errors.InvalidParams.selector);
        priceModule.setFeeds(bob, f);

        f = _feeds(0, 0);
        f.navMaxAge = 0;
        vm.expectRevert(Errors.InvalidParams.selector);
        priceModule.setFeeds(bob, f);

        f = _feeds(0, 0);
        f.fxMaxAgeMarket = 0;
        vm.expectRevert(Errors.InvalidParams.selector);
        priceModule.setFeeds(bob, f);

        f = _feeds(0, 0);
        f.fxMaxAgeOffHours = 0;
        vm.expectRevert(Errors.InvalidParams.selector);
        priceModule.setFeeds(bob, f);

        vm.expectRevert(Errors.ZeroAddress.selector);
        priceModule.setFeeds(address(0), _feeds(0, 0));
        vm.stopPrank();
    }

    function test_setSigner_onlyOwner() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        priceModule.setSigner(stranger, true);

        vm.expectEmit(address(priceModule));
        emit Events.SignerSet(bob, true);
        vm.prank(admin);
        priceModule.setSigner(bob, true);
        assertTrue(priceModule.isSigner(bob));

        vm.prank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        priceModule.setSigner(address(0), true);
    }

    // ---- update

    function test_update_storesTheObservation() public {
        Update memory u = _fx(0.02e18, _now(), FxSource.OffHours);
        vm.expectEmit(address(priceModule));
        emit Events.PriceUpdated(FX_TRY, 0.02e18, _now(), FxSource.OffHours);
        vm.prank(stranger); // anyone can carry a payload
        priceModule.update(_payload(u));

        Observation memory o = priceModule.latest(FX_TRY);
        assertEq(o.value, 0.02e18);
        assertEq(o.timestamp, _now());
        assertEq(uint8(o.source), uint8(FxSource.OffHours));
    }

    function test_update_digestBindsChainAndContract() public view {
        Update memory u = _fx(0.02e18, _now(), FxSource.Market);
        assertEq(priceModule.digest(u), keccak256(abi.encode(block.chainid, address(priceModule), u)));
    }

    function test_update_rejectsUnknownSigner() public {
        Update[] memory updates = new Update[](1);
        updates[0] = _fx(0.02e18, _now(), FxSource.Market);
        bytes[] memory signatures = new bytes[](1);
        signatures[0] = _signWith(0xBAD, updates[0]);
        vm.expectRevert(Errors.InvalidSigner.selector);
        priceModule.update(abi.encode(updates, signatures));
    }

    function test_update_rejectsRemovedSigner() public {
        vm.prank(admin);
        priceModule.setSigner(signer, false);
        vm.expectRevert(Errors.InvalidSigner.selector);
        priceModule.update(_payload(_fx(0.02e18, _now(), FxSource.Market)));
    }

    /// A signature made for another chain does not pass here.
    function test_update_rejectsSignatureForAnotherChain() public {
        bytes memory payload = _payload(_fx(0.02e18, _now(), FxSource.Market));
        vm.chainId(block.chainid + 1);
        vm.expectRevert(Errors.InvalidSigner.selector);
        priceModule.update(payload);
    }

    function test_update_rejectsSignatureForAnotherDeployment() public {
        bytes memory payload = _payload(_fx(0.02e18, _now(), FxSource.Market));
        vm.startPrank(admin);
        PriceModule other = new PriceModule(admin);
        other.setSigner(signer, true);
        vm.stopPrank();
        vm.expectRevert(Errors.InvalidSigner.selector);
        other.update(payload);
    }

    function test_update_rejectsTamperedValue() public {
        Update[] memory updates = new Update[](1);
        updates[0] = _fx(0.02e18, _now(), FxSource.Market);
        bytes[] memory signatures = new bytes[](1);
        signatures[0] = _sign(updates[0]);
        updates[0].value = 0.03e18;
        vm.expectRevert(Errors.InvalidSigner.selector);
        priceModule.update(abi.encode(updates, signatures));
    }

    function test_update_rejectsMalformedSignature() public {
        Update[] memory updates = new Update[](1);
        updates[0] = _fx(0.02e18, _now(), FxSource.Market);
        bytes[] memory signatures = new bytes[](1);
        signatures[0] = hex"1234";
        vm.expectRevert(Errors.InvalidSigner.selector);
        priceModule.update(abi.encode(updates, signatures));
    }

    function test_update_rejectsLengthMismatch() public {
        Update[] memory updates = new Update[](2);
        updates[0] = _fx(0.02e18, _now(), FxSource.Market);
        updates[1] = _fx(0.02e18, _now(), FxSource.Market);
        bytes[] memory signatures = new bytes[](1);
        signatures[0] = _sign(updates[0]);
        vm.expectRevert(Errors.InvalidPayload.selector);
        priceModule.update(abi.encode(updates, signatures));
    }

    function test_update_rejectsZeroValue() public {
        vm.expectRevert(Errors.InvalidPayload.selector);
        priceModule.update(_payload(_fx(0, _now(), FxSource.Market)));
    }

    function test_update_rejectsFutureTimestamp() public {
        vm.expectRevert(Errors.FutureUpdate.selector);
        priceModule.update(_payload(_fx(0.02e18, _now() + 1, FxSource.Market)));
    }

    /// Two transactions carrying different payloads must not be able to revert each
    /// other. The older observation is ignored and the newer one stays.
    function test_update_skipsWhatIsNotNewer() public {
        priceModule.update(_payload(_fx(0.0205e18, _now(), FxSource.Market)));

        // older
        priceModule.update(_payload(_fx(0.0195e18, _now() - 10, FxSource.Market)));
        assertEq(priceModule.latest(FX_TRY).value, 0.0205e18);
        // same timestamp, the same packet arriving twice
        priceModule.update(_payload(_fx(0.0205e18, _now(), FxSource.Market)));
        assertEq(priceModule.latest(FX_TRY).value, 0.0205e18);
        assertEq(priceModule.latest(FX_TRY).timestamp, _now());
    }

    function test_update_appliesEveryEntryOfThePayload() public {
        Update[] memory updates = new Update[](3);
        updates[0] = Update({feedId: NAV_LIRA, value: 1.21e18, timestamp: _now(), source: FxSource.Market});
        updates[1] = _fx(0.0205e18, _now(), FxSource.Market);
        updates[2] = Update({feedId: FX_JPY, value: 0.0065e18, timestamp: _now(), source: FxSource.Market});
        priceModule.update(_payload(updates));

        assertEq(priceModule.latest(NAV_LIRA).value, 1.21e18);
        assertEq(priceModule.latest(FX_TRY).value, 0.0205e18);
        assertEq(priceModule.latest(FX_JPY).value, 0.0065e18);
    }

    // ---- reads

    function test_getPrice_navTimesFx() public view {
        (uint256 price, bool offHours) = priceModule.getPrice(address(lira));
        assertEq(price, uint256(NAV_LIRA_0) * FX_TRY_0 / 1e18);
        assertEq(price, 0.025e18);
        assertFalse(offHours);
    }

    /// A token without a NAV feed is priced by its FX rate alone.
    function test_getPrice_fundingUnit() public view {
        (uint256 price,) = priceModule.getPrice(address(yen));
        assertEq(price, 0.0064e18);
    }

    /// A token without any feed is a dollar.
    function test_getPrice_dollarToken() public {
        (uint256 price, bool offHours) = priceModule.getPrice(address(wusdc));
        assertEq(price, 1e18);
        assertFalse(offHours);
        skip(365 days);
        (price,) = priceModule.getPrice(address(wusdc));
        assertEq(price, 1e18);
    }

    function test_getPrice_fundValueGrowsThePrice() public {
        nav = 1.2012e18; // one day of interest
        _pushPrices();
        (uint256 price,) = priceModule.getPrice(address(lira));
        assertEq(price, uint256(1.2012e18) * FX_TRY_0 / 1e18);
        assertGt(price, 0.025e18);
    }

    function test_getPrice_unconfiguredToken() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, stranger));
        priceModule.getPrice(stranger);

        (uint256 price, uint40 oldest, bool offHours, bool stale) = priceModule.peek(stranger);
        assertEq(price, 0);
        assertEq(oldest, 0);
        assertFalse(offHours);
        assertTrue(stale);
    }

    /// Market hours: an FX observation is good for 10 minutes.
    function test_getPrice_fxGoesStaleAfterTenMinutes() public {
        priceModule.update(_payload(_fx(FX_TRY_0, _now(), FxSource.Market)));
        skip(10 minutes);
        priceModule.getPrice(address(lira));
        skip(1);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        priceModule.getPrice(address(lira));
    }

    /// Off-hours: 60 minutes.
    function test_getPrice_offHoursFxGoesStaleAfterSixtyMinutes() public {
        priceModule.update(_payload(_fx(FX_TRY_0, _now(), FxSource.OffHours)));
        skip(60 minutes);
        (, bool offHours) = priceModule.getPrice(address(lira));
        assertTrue(offHours);
        skip(1);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        priceModule.getPrice(address(lira));
    }

    /// The fund value is published once a day and is good for 36 hours.
    function test_getPrice_navGoesStaleAfterThirtySixHours() public {
        Update[] memory updates = new Update[](1);
        updates[0] = Update({feedId: NAV_LIRA, value: NAV_LIRA_0, timestamp: _now(), source: FxSource.Market});
        priceModule.update(_payload(updates));

        skip(36 hours);
        priceModule.update(_payload(_fx(FX_TRY_0, _now(), FxSource.Market)));
        priceModule.getPrice(address(lira));

        skip(1);
        priceModule.update(_payload(_fx(FX_TRY_0, _now(), FxSource.Market)));
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        priceModule.getPrice(address(lira));
    }

    function test_getPrice_feedWithoutObservationIsStale() public {
        vm.prank(admin);
        priceModule.setFeeds(bob, _feeds(0, keccak256("fx:BRL/USD")));
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, bob));
        priceModule.getPrice(bob);
    }

    function test_peek_neverReverts() public {
        priceModule.update(_payload(_fx(FX_TRY_0, _now(), FxSource.Market)));
        uint40 fxTime = _now();
        (uint256 price, uint40 oldest, bool offHours, bool stale) = priceModule.peek(address(lira));
        assertEq(price, 0.025e18);
        assertEq(oldest, priceModule.latest(NAV_LIRA).timestamp);
        assertFalse(offHours);
        assertFalse(stale);

        skip(11 minutes);
        (price, oldest,, stale) = priceModule.peek(address(lira));
        assertEq(price, 0.025e18);
        assertLe(oldest, fxTime);
        assertTrue(stale);

        (, oldest,, stale) = priceModule.peek(address(wusdc));
        assertEq(oldest, _now());
        assertFalse(stale);
    }

    function test_constructor_rejectsZeroAdmin() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new PriceModule(address(0));
    }
}

/// @notice The jump limit at its production value of 5%.
contract PriceModuleJumpTest is BaseTest {
    function _maxJump() internal pure override returns (uint64) {
        return 0.05e18;
    }

    function _fx(uint128 value) internal view returns (bytes memory) {
        return
            _payload(
                Update({feedId: FX_TRY, value: value, timestamp: uint40(block.timestamp), source: FxSource.Market})
            );
    }

    function setUp() public override {
        super.setUp();
        priceModule.update(_fx(0.02e18));
        skip(1);
    }

    function test_update_acceptsAMoveOfExactlyFivePercent() public {
        priceModule.update(_fx(0.021e18));
        assertEq(priceModule.latest(FX_TRY).value, 0.021e18);
        skip(1);
        priceModule.update(_fx(0.01995e18));
        assertEq(priceModule.latest(FX_TRY).value, 0.01995e18);
    }

    function test_update_rejectsAMoveAboveFivePercent() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.JumpTooLarge.selector, FX_TRY));
        priceModule.update(_fx(0.021e18 + 1));
        vm.expectRevert(abi.encodeWithSelector(Errors.JumpTooLarge.selector, FX_TRY));
        priceModule.update(_fx(0.019e18 - 1));
        assertEq(priceModule.latest(FX_TRY).value, 0.02e18);
    }

    /// One bad entry rejects the whole payload, nothing is half applied.
    function test_update_oneBadEntryRejectsThePayload() public {
        Update[] memory updates = new Update[](2);
        updates[0] =
            Update({feedId: FX_JPY, value: 0.0065e18, timestamp: uint40(block.timestamp), source: FxSource.Market});
        updates[1] =
            Update({feedId: FX_TRY, value: 0.03e18, timestamp: uint40(block.timestamp), source: FxSource.Market});
        vm.expectRevert(abi.encodeWithSelector(Errors.JumpTooLarge.selector, FX_TRY));
        priceModule.update(_payload(updates));
        assertEq(priceModule.latest(FX_JPY).value, FX_JPY_0);
    }

    function test_update_firstObservationOfAFeedHasNoLimit() public {
        bytes32 feedId = keccak256("fx:BRL/USD");
        vm.prank(admin);
        priceModule.setFeeds(bob, _feeds(0, feedId));
        priceModule.update(
            _payload(
                Update({feedId: feedId, value: 0.18e18, timestamp: uint40(block.timestamp), source: FxSource.Market})
            )
        );
        (uint256 price,) = priceModule.getPrice(bob);
        assertEq(price, 0.18e18);
    }

    /// The curator can widen the limit when a real move has to be let through.
    function test_update_limitFollowsTheConfiguration() public {
        Feeds memory f = _feeds(NAV_LIRA, FX_TRY);
        f.maxJump = 0.5e18;
        vm.prank(admin);
        priceModule.setFeeds(address(lira), f);
        priceModule.update(_fx(0.014e18));
        assertEq(priceModule.latest(FX_TRY).value, 0.014e18);
    }
}
