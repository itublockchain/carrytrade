// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {CarryRouter} from "../../src/CarryRouter.sol";
import {CloseParams, OpenParams, Preview} from "../../src/interfaces/ICarryRouter.sol";
import {IMarketEngine, Position} from "../../src/interfaces/IMarketEngine.sol";
import {FxSource, IPriceModule} from "../../src/interfaces/IPriceModule.sol";
import {ISwapPool} from "../../src/interfaces/ISwapPool.sol";
import {IWUSDC} from "../../src/interfaces/IWUSDC.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

/// Opens a position and tries to enter the router again when the close pays out.
contract ReentrantUser {
    CarryRouter internal immutable router;
    OpenParams internal again;
    bool public attack;

    constructor(CarryRouter router_, IMarketEngine engine) {
        router = router_;
        engine.setOperator(address(router_), true);
    }

    function open(OpenParams calldata p) external payable {
        router.open{value: msg.value}(p);
    }

    function close(CloseParams calldata p, OpenParams calldata again_) external {
        again = again_;
        attack = true;
        router.close(p);
    }

    receive() external payable {
        if (attack) router.open{value: msg.value}(again);
    }
}

contract CarryRouterTest is BaseTest {
    function setUp() public override {
        super.setUp();
        _seedLending();
        _seedPools();
        vm.prank(alice);
        engine.setOperator(address(router), true);
        vm.deal(alice, 1_000_000e18);
    }

    function _closeParams(bytes32 id, uint256 repayShares, uint256 collateralIn)
        internal
        returns (CloseParams memory)
    {
        return CloseParams({
            marketId: id,
            repayShares: repayShares,
            collateralIn: collateralIn,
            minUsdcOut: 0,
            deadline: uint40(block.timestamp),
            priceUpdate: _pricePayload()
        });
    }

    // =========================================================================
    // open
    // =========================================================================

    function test_open_emitsAndLeavesThePositionWithTheUser() public {
        OpenParams memory p = _openParams(liraUsdc, 10_000e18);
        vm.expectEmit(address(router));
        emit Events.PositionOpened(alice, liraUsdc, 10_000e18, 10_000e18, 799_200e18);
        vm.prank(alice);
        uint256 collateralOut = router.open{value: 10_000e18}(p);

        assertEq(collateralOut, 799_200e18);
        // the position is alice's, not the router's
        assertEq(engine.position(liraUsdc, alice).collateral, 799_200e18);
        assertEq(engine.position(liraUsdc, address(router)).collateral, 0);
        assertEq(engine.borrowBalance(liraUsdc, alice), 10_000e18);
        assertEq(alice.balance, 1_000_000e18 - 10_000e18);
        _assertRouterEmpty();
    }

    /// Unlevered: buy the rate token and hold it. No debt, nothing to liquidate.
    function test_open_unlevered() public {
        OpenParams memory p = _openParams(liraUsdc, 0);
        vm.prank(alice);
        uint256 collateralOut = router.open{value: 10_000e18}(p);

        assertEq(collateralOut, 399_600e18);
        assertEq(engine.position(liraUsdc, alice).borrowShares, 0);
        assertEq(engine.healthFactor(liraUsdc, alice), type(uint256).max);
        _assertRouterEmpty();
    }

    /// The operator permission is a separate, one-time transaction.
    function test_open_needsTheOperatorPermission() public {
        vm.deal(bob, 10_000e18);
        OpenParams memory p = _openParams(liraUsdc, 10_000e18);
        vm.prank(bob);
        vm.expectRevert(Errors.NotAuthorized.selector);
        router.open{value: 10_000e18}(p);

        // without leverage nothing is taken out of the position, so no permission is needed
        p = _openParams(liraUsdc, 0);
        vm.prank(bob);
        router.open{value: 10_000e18}(p);
    }

    function test_open_expired() public {
        OpenParams memory p = _openParams(liraUsdc, 10_000e18);
        skip(1);
        vm.prank(alice);
        vm.expectRevert(Errors.Expired.selector);
        router.open{value: 10_000e18}(p);
    }

    function test_open_guards() public {
        OpenParams memory p = _openParams(liraUsdc, 10_000e18);
        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        router.open{value: 0}(p);

        p.marketId = bytes32(0);
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(0)));
        router.open{value: 1e18}(p);
        vm.stopPrank();
    }

    /// The swap gives less than the user accepted: everything is rolled back.
    function test_open_slippage() public {
        OpenParams memory p = _openParams(liraUsdc, 10_000e18);
        p.minCollateralOut = 799_200e18 + 1;
        vm.prank(alice);
        vm.expectRevert(Errors.Slippage.selector);
        router.open{value: 10_000e18}(p);
        assertEq(alice.balance, 1_000_000e18);

        p.minCollateralOut = 799_200e18;
        vm.prank(alice);
        router.open{value: 10_000e18}(p);
    }

    /// 10,000 of equity cannot carry 19,000 of debt at ltv 0.65.
    function test_open_aboveTheLtv() public {
        OpenParams memory p = _openParams(liraUsdc, 19_000e18);
        vm.prank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        router.open{value: 10_000e18}(p);

        // 2.8x passes: 18,000 of debt on 27,972 dollar of collateral is 64.4%
        p = _openParams(liraUsdc, 18_000e18);
        vm.prank(alice);
        router.open{value: 10_000e18}(p);
    }

    /// The router refreshes the price itself with the payload the interface attached.
    function test_open_carriesItsOwnPriceUpdate() public {
        skip(1 hours); // every stored FX price is stale by now
        OpenParams memory p = _openParams(liraUsdc, 10_000e18);
        bytes memory payload = p.priceUpdate;

        p.priceUpdate = "";
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        router.open{value: 10_000e18}(p);

        p.priceUpdate = payload;
        vm.prank(alice);
        router.open{value: 10_000e18}(p);
    }

    function test_open_addsToAnExistingPosition() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        uint256 added = _open(liraUsdc, alice, 5_000e18, 5_000e18);
        assertEq(added, 399_600e18);
        assertEq(engine.position(liraUsdc, alice).collateral, 799_200e18 + 399_600e18);
        assertEq(engine.borrowBalance(liraUsdc, alice), 15_000e18);
    }

    /// Weekend: the same 2x passes, but the ceiling for new debt is ten points lower.
    function test_open_weekendCeiling() public {
        _setFxSource(FxSource.OffHours);
        OpenParams memory p = _openParams(liraUsdc, 12_500e18); // 55.8% after the 0.50% fee
        vm.prank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        router.open{value: 10_000e18}(p);

        p = _openParams(liraUsdc, 10_000e18); // 50.3%
        vm.prank(alice);
        router.open{value: 10_000e18}(p);
    }

    /// Tokens sent to the router by anyone cannot block users. They go to the next caller.
    function test_open_donationsDoNotBlockAndAreSwept() public {
        _mintWusdc(stranger, 3e18);
        _mint(address(lira), stranger, 7e18);
        _mint(address(yen), stranger, 11e18);
        vm.startPrank(stranger);
        wusdc.transfer(address(router), 3e18);
        lira.transfer(address(router), 7e18);
        yen.transfer(address(router), 11e18);
        vm.stopPrank();

        _open(liraYen, alice, 10_000e18, 1_562_500e18);
        _assertRouterEmpty();
        assertEq(lira.balanceOf(alice), 7e18);
        assertEq(yen.balanceOf(alice), 11e18);
        // donated WUSDC was swapped into alice's collateral
        assertGt(engine.position(liraYen, alice).collateral, 798_800_400e15);
    }

    // =========================================================================
    // close
    // =========================================================================

    function test_close_emits() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        CloseParams memory p = _closeParams(liraUsdc, type(uint256).max, type(uint256).max);
        uint256 expectedOut = 19_980e18 * 9_990 / 10_000 - 10_000e18;

        vm.expectEmit(address(router));
        emit Events.PositionClosed(alice, liraUsdc, 10_000e18, 799_200e18, expectedOut);
        vm.prank(alice);
        uint256 usdcOut = router.close(p);
        assertEq(usdcOut, expectedOut);
        _assertRouterEmpty();
    }

    /// Half of the debt and half of the collateral: the rest stays open and inside the LTV.
    function test_close_partial() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        Position memory before = engine.position(liraUsdc, alice);
        uint256 balanceBefore = alice.balance;

        CloseParams memory p = _closeParams(liraUsdc, before.borrowShares / 2, before.collateral / 2);
        vm.prank(alice);
        uint256 usdcOut = router.close(p);

        Position memory afterClose = engine.position(liraUsdc, alice);
        assertEq(afterClose.borrowShares, before.borrowShares / 2);
        assertEq(afterClose.collateral, before.collateral / 2);
        assertEq(engine.borrowBalance(liraUsdc, alice), 5_000e18);
        assertEq(usdcOut, 9_990e18 * 9_990 / 10_000 - 5_000e18);
        assertEq(alice.balance - balanceBefore, usdcOut);
        _assertRouterEmpty();
    }

    /// Taking out collateral without repaying enough would leave the rest above the LTV.
    function test_close_partialCannotLeaveTheLtv() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        Position memory pos = engine.position(liraUsdc, alice);
        CloseParams memory p = _closeParams(liraUsdc, pos.borrowShares / 10, pos.collateral / 2);
        vm.prank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        router.close(p);
    }

    /// Only repay: collateral is sold to pay down debt, nothing is paid out.
    function test_close_deleverage() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        Position memory pos = engine.position(liraUsdc, alice);
        // 4,000 of debt needs 4,000 / 0.999 dollar of collateral, about 160,160 tokens
        uint256 collateralIn = pool.quoteExactOut(liraPool, address(wusdc), 4_000e18);
        assertApproxEqAbs(collateralIn, 160_160.16e18, 0.01e18);
        CloseParams memory p = _closeParams(liraUsdc, pos.borrowShares * 4 / 10, collateralIn);
        vm.prank(alice);
        uint256 usdcOut = router.close(p);

        assertLt(usdcOut, 1e6);
        assertEq(engine.borrowBalance(liraUsdc, alice), 6_000e18);
        assertGt(engine.healthFactor(liraUsdc, alice), 1.44e18);
    }

    /// Selling too little collateral for the debt being repaid: the flash loan cannot be paid back.
    function test_close_collateralDoesNotCoverTheDebt() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        CloseParams memory p = _closeParams(liraUsdc, type(uint256).max, 100_000e18);
        vm.prank(alice);
        vm.expectRevert(Errors.FlashNotRepaid.selector);
        router.close(p);
    }

    function test_close_unleveredPosition() public {
        _open(liraUsdc, alice, 10_000e18, 0);
        uint256 usdcOut = _closeAll(liraUsdc, alice);
        assertEq(usdcOut, 9_990e18 * 9_990 / 10_000);
        assertEq(engine.position(liraUsdc, alice).collateral, 0);
        _assertRouterEmpty();
    }

    function test_close_minUsdcOut() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        uint256 expectedOut = 19_980e18 * 9_990 / 10_000 - 10_000e18;
        CloseParams memory p = _closeParams(liraUsdc, type(uint256).max, type(uint256).max);
        p.minUsdcOut = expectedOut + 1;
        vm.prank(alice);
        vm.expectRevert(Errors.Slippage.selector);
        router.close(p);

        p.minUsdcOut = expectedOut;
        vm.prank(alice);
        router.close(p);
    }

    function test_close_guards() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        CloseParams memory p = _closeParams(liraUsdc, 0, 0);
        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        router.close(p);

        p = _closeParams(bytes32(0), 1, 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(0)));
        router.close(p);

        p = _closeParams(liraUsdc, type(uint256).max, type(uint256).max);
        skip(1);
        vm.expectRevert(Errors.Expired.selector);
        router.close(p);
        vm.stopPrank();

        // somebody without a position has nothing to close
        p = _closeParams(liraUsdc, type(uint256).max, type(uint256).max);
        vm.prank(bob);
        vm.expectRevert(Errors.ZeroAmount.selector);
        router.close(p);
    }

    /// Interest accrued while the position was open is repaid with it.
    function test_close_afterTimeRepaysTheInterest() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        skip(30 days);
        _pushPrices();
        uint256 owed = engine.borrowBalance(liraUsdc, alice);
        assertGt(owed, 10_000e18);

        uint256 usdcOut = _closeAll(liraUsdc, alice);
        assertEq(usdcOut, 19_980e18 * 9_990 / 10_000 - owed);
        assertEq(engine.position(liraUsdc, alice).borrowShares, 0);
        assertEq(engine.state(liraUsdc).totalBorrowAssets, 0);
        _assertRouterEmpty();
    }

    /// The carry itself: a month of fund value growth with a flat FX rate ends in profit.
    function test_close_carryIsEarnedThroughTheFundValue() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        skip(30 days);
        nav = uint128(uint256(NAV_LIRA_0) * 1.03e18 / 1e18); // 3% in a month, about 37% a year
        _pushPrices();

        uint256 usdcOut = _closeAll(liraUsdc, alice);
        // 20,000 x 3% of yield, minus a month of interest on 10,000 and two swap fees
        assertGt(usdcOut, 10_000e18 + 450e18);
        assertLt(usdcOut, 10_000e18 + 600e18);
    }

    function test_close_yenPartial() public {
        _open(liraYen, alice, 10_000e18, 1_562_500e18);
        Position memory before = engine.position(liraYen, alice);
        CloseParams memory p = _closeParams(liraYen, before.borrowShares / 2, before.collateral / 2);
        vm.prank(alice);
        router.close(p);

        assertEq(engine.borrowBalance(liraYen, alice), 781_250e18);
        assertEq(engine.position(liraYen, alice).collateral, before.collateral / 2);
        _assertRouterEmpty();
    }

    // =========================================================================
    // callback, native transfers, reentrancy
    // =========================================================================

    function test_onFlash_onlyTheEngineDuringARouterCall() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        router.onFlash(address(wusdc), 1e18, "");

        // even the engine cannot call it outside an open or close
        vm.prank(address(engine));
        vm.expectRevert(Errors.NotAuthorized.selector);
        router.onFlash(address(wusdc), 1e18, "");
    }

    function test_receive_onlyFromWusdc() public {
        vm.deal(stranger, 1e18);
        vm.prank(stranger);
        (bool ok,) = address(router).call{value: 1e18}("");
        assertFalse(ok);
        assertEq(address(router).balance, 0);
    }

    function test_reentrancy_isBlocked() public {
        ReentrantUser user = new ReentrantUser(router, engine);
        vm.deal(address(this), 10_000e18);
        user.open{value: 10_000e18}(_openParams(liraUsdc, 10_000e18));

        CloseParams memory closeParams = CloseParams({
            marketId: liraUsdc,
            repayShares: type(uint256).max,
            collateralIn: type(uint256).max,
            minUsdcOut: 0,
            deadline: uint40(block.timestamp),
            priceUpdate: ""
        });
        OpenParams memory again = _openParams(liraUsdc, 0);
        // the nested open hits the lock, so the payout fails and the close reverts
        vm.expectRevert(Errors.NativeTransferFailed.selector);
        user.close(closeParams, again);
    }

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CarryRouter(IMarketEngine(address(0)), pool, priceModule, IWUSDC(address(wusdc)));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CarryRouter(engine, ISwapPool(address(0)), priceModule, IWUSDC(address(wusdc)));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CarryRouter(engine, pool, IPriceModule(address(0)), IWUSDC(address(wusdc)));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CarryRouter(engine, pool, priceModule, IWUSDC(address(0)));
    }

    /// A new router can be deployed next to the old one. Positions do not move.
    function test_routerCanBeReplaced() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);

        CarryRouter next = new CarryRouter(engine, pool, priceModule, IWUSDC(address(wusdc)));
        vm.startPrank(alice);
        engine.setOperator(address(router), false);
        engine.setOperator(address(next), true);
        uint256 usdcOut = next.close(_closeParams(liraUsdc, type(uint256).max, type(uint256).max));
        vm.stopPrank();

        assertGt(usdcOut, 9_900e18);
        assertEq(engine.position(liraUsdc, alice).collateral, 0);
    }

    // =========================================================================
    // preview
    // =========================================================================

    function test_previewOpen_matchesWhatOpenDoes() public {
        Preview memory pv = router.previewOpen(liraYen, 7_500e18, 2_000_000e18);
        uint256 collateralOut = _open(liraYen, alice, 7_500e18, 2_000_000e18);

        assertEq(collateralOut, pv.collateralOut);
        assertEq(engine.healthFactor(liraYen, alice), pv.healthFactor);
        assertEq(pv.debtValue, 12_800e18);
    }

    function test_previewOpen_unlevered() public view {
        Preview memory pv = router.previewOpen(liraUsdc, 10_000e18, 0);
        assertEq(pv.collateralOut, 399_600e18);
        assertEq(pv.collateralValue, 9_990e18);
        assertEq(pv.debtValue, 0);
        assertEq(pv.leverage, 1e18);
        assertEq(pv.healthFactor, type(uint256).max);
        assertEq(pv.liqPrice, 0);
    }

    function test_previewOpen_unknownMarket() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(0)));
        router.previewOpen(bytes32(0), 1e18, 1e18);
    }
}
