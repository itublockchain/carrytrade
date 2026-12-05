// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AaveWrapper} from "../../src/bridge/AaveWrapper.sol";
import {BridgedToken} from "../../src/bridge/BridgedToken.sol";
import {HubRelay} from "../../src/bridge/HubRelay.sol";
import {L1Portal, Waiting} from "../../src/bridge/L1Portal.sol";
import {SourcePortal} from "../../src/bridge/SourcePortal.sol";
import {IAavePool} from "../../src/interfaces/IAave.sol";
import {Any2EVMMessage, EVMTokenAmount, IAny2EVMMessageReceiver, IRouterClient} from "../../src/interfaces/ICCIP.sol";
import {FxSource, Update} from "../../src/interfaces/IPriceModule.sol";
import {Asset} from "../../src/interfaces/IRegistry.sol";
import {ITeleporterMessenger} from "../../src/interfaces/ITeleporter.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {BaseTest} from "../helpers/BaseTest.sol";
import {MockAToken, MockAavePool, MockCcipRouter, MockTeleporter, MockUsdc} from "../mocks/BridgeMocks.sol";

/// The three chains of the bridge in one test: the source chain with Aave and the lock,
/// the hub on C-Chain, and the L1 with the mint and the lending market. Messages do not
/// move by themselves here. The test carries each one across, like CCIP and the ICM
/// relayer do.
contract BridgeTest is BaseTest {
    uint64 internal constant SEL_SOURCE = 16_015_286_601_757_825_753; // Ethereum Sepolia
    uint64 internal constant SEL_HUB = 14_767_482_510_784_806_043; // Avalanche Fuji
    bytes32 internal constant HUB_CHAIN = 0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5;
    bytes32 internal constant L1_CHAIN = 0x9479d5cf29cd8582aa13943d6efc5677fc94e7b9987f481dcf4c0ac9cb046a86;
    bytes32 internal constant NAV_WA = keccak256("nav:waUSDC");
    uint256 internal constant FEE = 0.001 ether;

    MockUsdc internal usdc;
    MockAavePool internal aave;
    MockAToken internal aToken;
    AaveWrapper internal wrapper;

    MockCcipRouter internal routerSource;
    MockCcipRouter internal routerHub;
    MockTeleporter internal tpHub;
    MockTeleporter internal tpL1;

    SourcePortal internal source;
    HubRelay internal hub;
    L1Portal internal portal;
    BridgedToken internal bridged;

    bytes32 internal market;
    uint128 internal navWa = 1e18;
    bool internal ready;

    // how many messages of each leg have been carried across
    uint256 internal toHub;
    uint256 internal toL1;
    uint256 internal backToHub;
    uint256 internal backToSource;

    function setUp() public override {
        super.setUp();

        usdc = new MockUsdc();
        aave = new MockAavePool(IERC20(address(usdc)));
        aToken = aave.aToken();
        wrapper = new AaveWrapper(
            IERC20(address(aToken)), IERC20(address(usdc)), IAavePool(address(aave)), "Wrapped Aave USDC", "waUSDC"
        );

        routerSource = new MockCcipRouter();
        routerHub = new MockCcipRouter();
        tpHub = new MockTeleporter();
        tpL1 = new MockTeleporter();

        source = new SourcePortal(wrapper, routerSource, SEL_HUB, admin);
        hub = new HubRelay(routerHub, SEL_SOURCE, tpHub, L1_CHAIN, admin);
        portal = new L1Portal(registry, tpL1, HUB_CHAIN, "Aave Sepolia USDC", "waUSDC");
        bridged = portal.token();

        vm.startPrank(admin);
        source.setHub(address(hub));
        hub.setPeers(address(source), address(portal));
        portal.setHub(address(hub));

        Asset memory a = _asset("USD", false);
        a.issuer = address(portal);
        a.mintCap = 1_000_000e18;
        a.dailyInflowCap = 1_000_000e18;
        registry.register(address(bridged), a);
        registry.grantRole(Roles.MINTER, address(portal));
        priceModule.setFeeds(address(bridged), _feeds(NAV_WA, 0));
        market = engine.createMarket(_marketConfig(address(bridged), address(wusdc), address(usdRate), 500_000e18));
        vm.stopPrank();

        vm.deal(address(hub), 10 ether);
        ready = true;
        _pushPrices();
    }

    function _extraUpdates(uint40 ts) internal view override returns (Update[] memory extra) {
        if (!ready) return new Update[](0);
        extra = new Update[](1);
        extra[0] = Update({feedId: NAV_WA, value: navWa, timestamp: ts, source: FxSource.Market});
    }

    // ---- helpers

    function _wrap(address who, uint256 assets) internal returns (uint256 shares) {
        usdc.mint(who, assets);
        vm.startPrank(who);
        usdc.approve(address(wrapper), assets);
        shares = wrapper.depositUnderlying(assets, who);
        vm.stopPrank();
    }

    /// Borrowers on the source chain pay interest: every aToken balance grows, and the
    /// pool receives the underlying it now owes.
    function _accrue(uint256 newIndex) internal {
        uint256 owed = aToken.totalSupply();
        aave.accrue(newIndex);
        usdc.mint(address(aave), aToken.totalSupply() - owed);
    }

    function _carryToHub() internal {
        MockCcipRouter.Sent memory m = routerSource.sent(toHub++);
        routerHub.deliver(m.id, SEL_SOURCE, m.sender, m.receiver, m.data);
    }

    function _carryToL1() internal {
        MockTeleporter.Sent memory m = tpHub.sent(toL1++);
        tpL1.deliver(HUB_CHAIN, m.sender, m.destinationAddress, m.requiredGasLimit, m.message);
    }

    function _carryBackToHub() internal {
        MockTeleporter.Sent memory m = tpL1.sent(backToHub++);
        tpHub.deliver(L1_CHAIN, m.sender, m.destinationAddress, m.requiredGasLimit, m.message);
    }

    function _carryBackToSource() internal {
        MockCcipRouter.Sent memory m = routerHub.sent(backToSource++);
        routerSource.deliver(m.id, SEL_HUB, m.sender, m.receiver, m.data);
    }

    /// From a stablecoin on the source chain to tokens on the L1.
    function _bridge(address who, uint256 assets) internal returns (uint256 amount) {
        usdc.mint(who, assets);
        vm.deal(who, who.balance + FEE);
        vm.startPrank(who);
        usdc.approve(address(source), assets);
        (, amount) = source.wrapAndLock{value: FEE}(assets, who);
        vm.stopPrank();
        _carryToHub();
        _carryToL1();
    }

    function _fromHub(bytes32 id, address recipient, uint256 amount) internal view returns (Any2EVMMessage memory) {
        return Any2EVMMessage({
            messageId: id,
            sourceChainSelector: SEL_HUB,
            sender: abi.encode(address(hub)),
            data: abi.encode(recipient, amount),
            destTokenAmounts: new EVMTokenAmount[](0)
        });
    }

    /// What is locked on the source chain covers what exists or waits on the L1.
    function _assertCovered() internal view {
        assertGe(
            source.locked(), bridged.totalSupply() + portal.totalWaiting(), "tokens on the L1 without a locked share"
        );
        assertEq(wrapper.balanceOf(address(source)), source.locked(), "the lock does not hold what it counts");
    }

    // ---- wrapper

    function test_wrapper_oneShareForOneDollarAtTheStart() public {
        uint256 shares = _wrap(alice, 1000e6);

        assertEq(shares, 1000e18);
        assertEq(wrapper.decimals(), 18);
        assertEq(wrapper.rate(), 1e18);
        assertEq(aToken.balanceOf(address(wrapper)), 1000e6);
        assertEq(usdc.balanceOf(alice), 0);
    }

    function test_wrapper_interestRaisesTheRateNotTheShareCount() public {
        uint256 shares = _wrap(alice, 1000e6);

        _accrue(1.1e27);

        assertEq(wrapper.balanceOf(alice), shares);
        assertApproxEqAbs(wrapper.rate(), 1.1e18, 2e12);

        vm.prank(alice);
        uint256 out = wrapper.redeemToUnderlying(shares, alice, alice);
        assertApproxEqAbs(out, 1100e6, 2);
        assertEq(usdc.balanceOf(alice), out);
        assertEq(wrapper.totalSupply(), 0);
    }

    function test_wrapper_rateKeepsItsPrecisionForATokenWithTwoDecimals() public {
        // EURS has two decimals. One share must still show interest of a hundredth of a percent.
        MockUsdc eurs = new MockUsdc();
        vm.mockCall(address(eurs), abi.encodeWithSignature("decimals()"), abi.encode(uint8(2)));
        MockAavePool pool2 = new MockAavePool(IERC20(address(eurs)));
        MockAToken a2 = pool2.aToken();
        vm.mockCall(address(a2), abi.encodeWithSignature("decimals()"), abi.encode(uint8(2)));
        AaveWrapper w2 =
            new AaveWrapper(IERC20(address(a2)), IERC20(address(eurs)), IAavePool(address(pool2)), "w", "w");

        eurs.mint(alice, 1_000_000);
        vm.startPrank(alice);
        eurs.approve(address(w2), 1_000_000);
        uint256 shares = w2.depositUnderlying(1_000_000, alice);
        vm.stopPrank();
        assertEq(shares, 10_000e18);
        assertEq(w2.decimals(), 18);
        assertEq(w2.rate(), 1e18);

        pool2.accrue(1.0001e27);
        assertApproxEqRel(w2.rate(), 1.0001e18, 1e9);
    }

    function test_wrapper_takesATokensDirectlyToo() public {
        usdc.mint(alice, 100e6);
        vm.startPrank(alice);
        usdc.approve(address(aave), 100e6);
        aave.supply(address(usdc), 100e6, alice, 0);
        aToken.approve(address(wrapper), 100e6);
        uint256 shares = wrapper.deposit(100e6, alice);
        vm.stopPrank();

        assertEq(shares, 100e18);
        assertEq(aToken.balanceOf(alice), 0);
    }

    function test_wrapper_redeemingSomeoneElsesSharesNeedsAnAllowance() public {
        uint256 shares = _wrap(alice, 500e6);

        vm.prank(stranger);
        vm.expectRevert();
        wrapper.redeemToUnderlying(shares, stranger, alice);

        vm.prank(alice);
        wrapper.approve(bob, shares);
        vm.prank(bob);
        wrapper.redeemToUnderlying(shares, bob, alice);
        assertEq(usdc.balanceOf(bob), 500e6);
        assertEq(wrapper.balanceOf(alice), 0);
    }

    function test_wrapper_guards() public {
        vm.expectRevert(Errors.ZeroAmount.selector);
        wrapper.depositUnderlying(0, alice);

        usdc.mint(address(this), 1e6);
        usdc.approve(address(wrapper), 1e6);
        vm.expectRevert(Errors.ZeroAddress.selector);
        wrapper.depositUnderlying(1e6, address(0));

        vm.expectRevert(Errors.ZeroAmount.selector);
        wrapper.redeemToUnderlying(0, alice, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        wrapper.redeemToUnderlying(1, address(0), address(this));

        // more shares than the caller has
        wrapper.depositUnderlying(1e6, address(this));
        vm.expectRevert();
        wrapper.redeemToUnderlying(1e18 + 1, address(this), address(this));
    }

    function test_wrapper_constructorGuards() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new AaveWrapper(IERC20(address(aToken)), IERC20(address(0)), IAavePool(address(aave)), "w", "w");
        vm.expectRevert(Errors.ZeroAddress.selector);
        new AaveWrapper(IERC20(address(aToken)), IERC20(address(usdc)), IAavePool(address(0)), "w", "w");
    }

    /// The classic attack on a vault: be the first depositor with a dust amount, donate
    /// to inflate the share price, and let the next depositor's shares round to nothing.
    function testFuzz_wrapper_firstDepositorCannotStealByDonating(uint256 first, uint256 donation, uint256 victim)
        public
    {
        first = bound(first, 1, 10e6);
        donation = bound(donation, 0, 1_000_000e6);
        victim = bound(victim, 1e6, 1_000_000e6);

        uint256 attackerShares = _wrap(stranger, first);
        if (donation != 0) {
            usdc.mint(stranger, donation);
            vm.startPrank(stranger);
            usdc.approve(address(aave), donation);
            aave.supply(address(usdc), donation, address(wrapper), 0);
            vm.stopPrank();
        }

        uint256 victimShares = _wrap(alice, victim);
        vm.prank(alice);
        uint256 back = wrapper.redeemToUnderlying(victimShares, alice, alice);
        assertGe(back + 2, victim, "the victim lost more than rounding");

        vm.prank(stranger);
        uint256 attackerOut = wrapper.redeemToUnderlying(attackerShares, stranger, stranger);
        assertLe(attackerOut, first + donation, "the attacker came out ahead");
    }

    // ---- lock on the source chain

    function test_lock_takesTheSharesAndSendsTheMessage() public {
        uint256 shares = _wrap(alice, 1000e6);
        vm.deal(alice, 1 ether);

        vm.startPrank(alice);
        wrapper.approve(address(source), shares);
        bytes32 id = source.lock{value: 0.01 ether}(shares, bob);
        vm.stopPrank();

        assertEq(wrapper.balanceOf(alice), 0);
        assertEq(source.locked(), shares);
        _assertCovered();
        assertEq(alice.balance, 1 ether - FEE, "only the fee is kept");
        assertEq(address(routerSource).balance, FEE);
        assertEq(address(source).balance, 0);
        assertEq(source.quote(), FEE);

        MockCcipRouter.Sent memory m = routerSource.sent(0);
        assertEq(m.id, id);
        assertEq(m.destination, SEL_HUB);
        assertEq(m.sender, address(source));
        assertEq(m.receiver, address(hub));
        assertEq(m.data, abi.encode(bob, shares));
        assertEq(m.extraArgs, abi.encodeWithSelector(bytes4(0x97a657c9), uint256(400_000)));
    }

    function test_lock_guards() public {
        uint256 shares = _wrap(alice, 100e6);
        vm.deal(alice, 1 ether);
        vm.startPrank(alice);
        wrapper.approve(address(source), type(uint256).max);

        vm.expectRevert(Errors.ZeroAmount.selector);
        source.lock{value: FEE}(0, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        source.lock{value: FEE}(shares, address(0));
        vm.expectRevert(abi.encodeWithSelector(SourcePortal.InsufficientFee.selector, FEE));
        source.lock{value: FEE - 1}(shares, alice);
        vm.expectRevert();
        source.lock{value: FEE}(shares + 1, alice);
        vm.stopPrank();

        assertEq(source.locked(), 0);
        assertEq(wrapper.balanceOf(alice), shares);
        assertEq(routerSource.sentCount(), 0);
    }

    function test_lock_needsTheHubToBeNamedFirst() public {
        SourcePortal fresh = new SourcePortal(wrapper, routerSource, SEL_HUB, admin);
        uint256 shares = _wrap(alice, 100e6);
        vm.deal(alice, 1 ether);
        vm.startPrank(alice);
        wrapper.approve(address(fresh), shares);
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.lock{value: FEE}(shares, alice);
        vm.stopPrank();
    }

    function test_lock_changeThatCannotBeReturnedReverts() public {
        // this test contract takes no plain transfers
        uint256 shares = _wrap(address(this), 10e6);
        wrapper.approve(address(source), shares);
        vm.deal(address(this), 1 ether);
        vm.expectRevert(Errors.NativeTransferFailed.selector);
        source.lock{value: FEE + 1}(shares, alice);
    }

    function test_wrapAndLock_fromStablecoinToLockedSharesInOneCall() public {
        usdc.mint(alice, 2000e6);
        vm.deal(alice, 1 ether);

        vm.startPrank(alice);
        usdc.approve(address(source), 2000e6);
        (bytes32 id, uint256 amount) = source.wrapAndLock{value: FEE}(2000e6, alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        source.wrapAndLock{value: FEE}(0, alice);
        vm.stopPrank();

        assertEq(amount, 2000e18);
        assertEq(source.locked(), amount);
        assertEq(aToken.balanceOf(address(wrapper)), 2000e6);
        assertEq(usdc.balanceOf(alice), 0);
        assertEq(usdc.balanceOf(address(source)), 0);
        assertEq(routerSource.sent(0).id, id);
        assertEq(routerSource.sent(0).data, abi.encode(alice, amount));
        _assertCovered();
    }

    function test_unlock_onlyTheRouterWithAMessageFromTheHub() public {
        uint256 amount = _bridge(alice, 1000e6);
        Any2EVMMessage memory m = _fromHub(keccak256("return"), alice, amount);

        vm.expectRevert(Errors.NotAuthorized.selector);
        source.ccipReceive(m);

        vm.expectRevert(SourcePortal.UnknownPeer.selector);
        routerSource.deliver(m.messageId, SEL_SOURCE, address(hub), address(source), m.data);
        vm.expectRevert(SourcePortal.UnknownPeer.selector);
        routerSource.deliver(m.messageId, SEL_HUB, stranger, address(source), m.data);

        assertEq(source.locked(), amount);
        assertEq(wrapper.balanceOf(alice), 0);
    }

    function test_unlock_handsTheSharesOutOnce() public {
        uint256 amount = _bridge(alice, 1000e6);
        bytes32 id = keccak256("return");

        routerSource.deliver(id, SEL_HUB, address(hub), address(source), abi.encode(bob, amount / 4));
        assertEq(wrapper.balanceOf(bob), amount / 4);
        assertEq(source.locked(), amount - amount / 4);
        assertTrue(source.processed(id));

        vm.expectRevert(abi.encodeWithSelector(SourcePortal.AlreadyProcessed.selector, id));
        routerSource.deliver(id, SEL_HUB, address(hub), address(source), abi.encode(bob, amount / 4));

        // never more than is locked
        vm.expectRevert();
        routerSource.deliver(keccak256("too much"), SEL_HUB, address(hub), address(source), abi.encode(bob, amount));
    }

    function test_sourcePortal_hubIsNamedOnceByTheOwner() public {
        SourcePortal fresh = new SourcePortal(wrapper, routerSource, SEL_HUB, admin);

        vm.prank(stranger);
        vm.expectRevert();
        fresh.setHub(address(hub));

        vm.startPrank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.setHub(address(0));
        fresh.setHub(address(hub));
        vm.expectRevert(SourcePortal.PeerAlreadySet.selector);
        fresh.setHub(stranger);
        vm.stopPrank();
        assertEq(fresh.hub(), address(hub));

        vm.expectRevert(Errors.ZeroAddress.selector);
        new SourcePortal(AaveWrapper(address(0)), routerSource, SEL_HUB, admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new SourcePortal(wrapper, IRouterClient(address(0)), SEL_HUB, admin);
    }

    function test_receivers_declareTheCcipInterface() public view {
        bytes4 receiver = type(IAny2EVMMessageReceiver).interfaceId;
        assertEq(receiver, bytes4(0x85572ffb));
        assertTrue(source.supportsInterface(receiver));
        assertTrue(hub.supportsInterface(receiver));
        assertTrue(source.supportsInterface(0x01ffc9a7));
        assertTrue(hub.supportsInterface(0x01ffc9a7));
        assertFalse(source.supportsInterface(0xffffffff));
        assertFalse(hub.supportsInterface(0xffffffff));
    }

    // ---- hub on C-Chain

    function test_hub_passesALockOnToTheL1Once() public {
        usdc.mint(alice, 1000e6);
        vm.deal(alice, FEE);
        vm.startPrank(alice);
        usdc.approve(address(source), 1000e6);
        (bytes32 id, uint256 amount) = source.wrapAndLock{value: FEE}(1000e6, bob);
        vm.stopPrank();

        _carryToHub();

        MockTeleporter.Sent memory m = tpHub.sent(0);
        assertEq(m.sender, address(hub));
        assertEq(m.destinationBlockchainID, L1_CHAIN);
        assertEq(m.destinationAddress, address(portal));
        assertEq(m.requiredGasLimit, 400_000);
        assertEq(m.message, abi.encode(bob, amount));
        assertTrue(hub.processed(id));

        vm.expectRevert(abi.encodeWithSelector(HubRelay.AlreadyProcessed.selector, id));
        routerHub.deliver(id, SEL_SOURCE, address(source), address(hub), abi.encode(bob, amount));
        assertEq(tpHub.sentCount(), 1);
    }

    function test_hub_acceptsOnlyItsTwoPortals() public {
        bytes memory data = abi.encode(alice, uint256(1e18));
        bytes32 id = keccak256("forged");

        vm.expectRevert(Errors.NotAuthorized.selector);
        hub.ccipReceive(
            Any2EVMMessage({
                messageId: id,
                sourceChainSelector: SEL_SOURCE,
                sender: abi.encode(address(source)),
                data: data,
                destTokenAmounts: new EVMTokenAmount[](0)
            })
        );
        vm.expectRevert(HubRelay.UnknownPeer.selector);
        routerHub.deliver(id, SEL_HUB, address(source), address(hub), data);
        vm.expectRevert(HubRelay.UnknownPeer.selector);
        routerHub.deliver(id, SEL_SOURCE, stranger, address(hub), data);

        vm.expectRevert(Errors.NotAuthorized.selector);
        hub.receiveTeleporterMessage(L1_CHAIN, address(portal), data);
        vm.expectRevert(HubRelay.UnknownPeer.selector);
        tpHub.deliver(HUB_CHAIN, address(portal), address(hub), 700_000, data);
        vm.expectRevert(HubRelay.UnknownPeer.selector);
        tpHub.deliver(L1_CHAIN, stranger, address(hub), 700_000, data);

        assertEq(tpHub.sentCount(), 0);
        assertEq(routerHub.sentCount(), 0);
    }

    function test_hub_returnLegIsPaidFromItsBalance() public {
        uint256 before = address(hub).balance;

        tpHub.deliver(L1_CHAIN, address(portal), address(hub), 700_000, abi.encode(alice, uint256(5e18)));

        assertEq(address(hub).balance, before - FEE);
        assertEq(hub.quoteReturn(), FEE);
        MockCcipRouter.Sent memory m = routerHub.sent(0);
        assertEq(m.destination, SEL_SOURCE);
        assertEq(m.sender, address(hub));
        assertEq(m.receiver, address(source));
        assertEq(m.data, abi.encode(alice, uint256(5e18)));
        assertEq(m.extraArgs, abi.encodeWithSelector(bytes4(0x97a657c9), uint256(200_000)));
    }

    function test_hub_emptyFeeBalanceFailsTheReturnUntilItIsToppedUp() public {
        bytes memory data = abi.encode(alice, uint256(5e18));
        uint256 balance = address(hub).balance;
        vm.prank(admin);
        hub.withdraw(payable(admin), balance);
        assertEq(admin.balance, balance);

        vm.expectRevert(abi.encodeWithSelector(HubRelay.InsufficientFee.selector, FEE));
        tpHub.deliver(L1_CHAIN, address(portal), address(hub), 700_000, data);

        vm.deal(address(this), FEE);
        (bool ok,) = address(hub).call{value: FEE}("");
        assertTrue(ok);
        tpHub.deliver(L1_CHAIN, address(portal), address(hub), 700_000, data);
        assertEq(routerHub.sentCount(), 1);
    }

    function test_hub_peersAndFeeBalanceBelongToTheOwner() public {
        HubRelay fresh = new HubRelay(routerHub, SEL_SOURCE, tpHub, L1_CHAIN, admin);

        vm.startPrank(stranger);
        vm.expectRevert();
        fresh.setPeers(address(source), address(portal));
        vm.expectRevert();
        hub.withdraw(payable(stranger), 1);
        vm.stopPrank();

        vm.startPrank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.setPeers(address(0), address(portal));
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.setPeers(address(source), address(0));
        fresh.setPeers(address(source), address(portal));
        vm.expectRevert(HubRelay.PeerAlreadySet.selector);
        fresh.setPeers(stranger, stranger);

        vm.expectRevert(Errors.ZeroAddress.selector);
        hub.withdraw(payable(address(0)), 1);
        // a receiver that takes no plain transfers
        vm.expectRevert(Errors.NativeTransferFailed.selector);
        hub.withdraw(payable(address(this)), 1);
        vm.stopPrank();

        vm.expectRevert(Errors.ZeroAddress.selector);
        new HubRelay(IRouterClient(address(0)), SEL_SOURCE, tpHub, L1_CHAIN, admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new HubRelay(routerHub, SEL_SOURCE, ITeleporterMessenger(address(0)), L1_CHAIN, admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        new HubRelay(routerHub, SEL_SOURCE, tpHub, bytes32(0), admin);
    }

    // ---- mint on the L1

    function test_arrival_mintsAndCountsAgainstTheCap() public {
        uint256 amount = _bridge(alice, 1000e6);

        assertEq(amount, 1000e18);
        assertEq(bridged.balanceOf(alice), amount);
        assertEq(bridged.totalSupply(), amount);
        assertEq(bridged.decimals(), 18);
        assertEq(registry.assets(address(bridged)).minted, amount);
        assertEq(portal.totalWaiting(), 0);
        assertEq(source.locked(), amount);
        _assertCovered();
    }

    function test_arrival_overTheCapWaitsAndIsClaimedLater() public {
        vm.prank(admin);
        registry.setCaps(address(bridged), 500e18, 1_000_000e18);

        uint256 amount = _bridge(alice, 1000e6);

        assertEq(bridged.balanceOf(alice), 0);
        assertEq(portal.totalWaiting(), amount);
        Waiting memory w = portal.waiting(0);
        assertEq(w.recipient, alice);
        assertEq(w.amount, amount);
        _assertCovered();

        vm.expectRevert(Errors.MintCapExceeded.selector);
        portal.claim(0);

        vm.prank(admin);
        registry.setCaps(address(bridged), 2000e18, 1_000_000e18);
        // anyone can trigger it, the tokens go to the recipient of the arrival
        vm.prank(stranger);
        portal.claim(0);

        assertEq(bridged.balanceOf(alice), amount);
        assertEq(bridged.balanceOf(stranger), 0);
        assertEq(portal.totalWaiting(), 0);
        assertEq(registry.assets(address(bridged)).minted, amount);

        vm.expectRevert(abi.encodeWithSelector(L1Portal.NothingWaiting.selector, 0));
        portal.claim(0);
    }

    function test_arrival_whilePausedCanBeSentBack() public {
        vm.prank(guardian);
        registry.setPaused(address(bridged), true);

        uint256 amount = _bridge(alice, 1000e6);
        assertEq(portal.totalWaiting(), amount);
        assertEq(bridged.totalSupply(), 0);

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        portal.returnWaiting(0, stranger);

        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        portal.returnWaiting(0, address(0));
        portal.returnWaiting(0, alice);
        vm.stopPrank();
        assertEq(portal.totalWaiting(), 0);

        _carryBackToHub();
        _carryBackToSource();
        assertEq(wrapper.balanceOf(alice), amount);
        assertEq(source.locked(), 0);
    }

    function test_arrival_onlyTheMessengerWithAMessageFromTheHub() public {
        bytes memory data = abi.encode(alice, uint256(1e18));

        vm.expectRevert(Errors.NotAuthorized.selector);
        portal.receiveTeleporterMessage(HUB_CHAIN, address(hub), data);
        vm.expectRevert(L1Portal.UnknownPeer.selector);
        tpL1.deliver(L1_CHAIN, address(hub), address(portal), 400_000, data);
        vm.expectRevert(L1Portal.UnknownPeer.selector);
        tpL1.deliver(HUB_CHAIN, stranger, address(portal), 400_000, data);

        assertEq(bridged.totalSupply(), 0);
        assertEq(portal.totalWaiting(), 0);
    }

    function test_arrival_withoutTheMinterRoleWaits() public {
        vm.prank(admin);
        registry.revokeRole(Roles.MINTER, address(portal));

        uint256 amount = _bridge(alice, 100e6);

        assertEq(bridged.totalSupply(), 0);
        assertEq(portal.totalWaiting(), amount);
    }

    function test_bridgeBack_burnsReleasesAndUnlocks() public {
        uint256 amount = _bridge(alice, 1000e6);

        vm.prank(alice);
        portal.bridgeBack(amount / 2, bob);

        assertEq(bridged.balanceOf(alice), amount / 2);
        assertEq(bridged.totalSupply(), amount / 2);
        assertEq(registry.assets(address(bridged)).minted, amount / 2);
        MockTeleporter.Sent memory m = tpL1.sent(0);
        assertEq(m.sender, address(portal));
        assertEq(m.destinationBlockchainID, HUB_CHAIN);
        assertEq(m.destinationAddress, address(hub));
        assertEq(m.requiredGasLimit, 700_000);
        assertEq(m.message, abi.encode(bob, amount / 2));
        _assertCovered();

        _carryBackToHub();
        _carryBackToSource();

        assertEq(wrapper.balanceOf(bob), amount / 2);
        assertEq(source.locked(), amount / 2);
        assertEq(source.locked(), bridged.totalSupply());
    }

    function test_bridgeBack_guards() public {
        uint256 amount = _bridge(alice, 100e6);

        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        portal.bridgeBack(0, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        portal.bridgeBack(amount, address(0));
        vm.expectRevert();
        portal.bridgeBack(amount + 1, alice);
        vm.stopPrank();

        // somebody without tokens cannot burn another holder's
        vm.prank(stranger);
        vm.expectRevert();
        portal.bridgeBack(amount, stranger);

        assertEq(bridged.balanceOf(alice), amount);
        assertEq(tpL1.sentCount(), 0);
    }

    function test_bridgedToken_onlyThePortalMintsAndBurns() public {
        uint256 amount = _bridge(alice, 100e6);
        assertEq(bridged.portal(), address(portal));

        vm.startPrank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        bridged.mint(stranger, 1e18);
        vm.expectRevert(Errors.NotAuthorized.selector);
        bridged.burn(alice, amount);
        vm.stopPrank();

        vm.prank(admin);
        vm.expectRevert(Errors.NotAuthorized.selector);
        bridged.mint(admin, 1e18);
    }

    function test_l1Portal_hubIsNamedOnceByTheCurator() public {
        L1Portal fresh = new L1Portal(registry, tpL1, HUB_CHAIN, "x", "x");

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        fresh.setHub(address(hub));

        vm.startPrank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.setHub(address(0));
        fresh.setHub(address(hub));
        vm.expectRevert(L1Portal.PeerAlreadySet.selector);
        fresh.setHub(stranger);
        vm.stopPrank();

        vm.expectRevert(Errors.ZeroAddress.selector);
        new L1Portal(registry, ITeleporterMessenger(address(0)), HUB_CHAIN, "x", "x");
        vm.expectRevert(Errors.InvalidParams.selector);
        new L1Portal(registry, tpL1, bytes32(0), "x", "x");
    }

    function test_l1Portal_returnNeedsTheHubToBeNamedFirst() public {
        // a portal that was given the minter role but never told about its hub
        L1Portal fresh = new L1Portal(registry, tpL1, HUB_CHAIN, "x", "x");
        BridgedToken freshToken = fresh.token();
        Asset memory a = _asset("USD", false);
        a.issuer = address(fresh);
        vm.startPrank(admin);
        registry.register(address(freshToken), a);
        registry.grantRole(Roles.MINTER, address(fresh));
        vm.stopPrank();

        vm.prank(address(fresh));
        freshToken.mint(alice, 1e18);
        vm.prank(alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.bridgeBack(1e18, alice);
    }

    // ---- all of it together

    /// The whole trip: a dollar earns Aave's rate on the source chain, its share is
    /// locked there and minted on the L1, it backs a loan, the interest earned on the
    /// other chain shows up in its price here, and at the end it goes home with it.
    function test_roundTrip_yieldFromAnotherChainBacksALoanAndGoesHome() public {
        uint256 amount = _bridge(alice, 10_000e6);
        _supply(market, lender, 100_000e18);

        vm.startPrank(alice);
        bridged.approve(address(engine), amount);
        engine.supplyCollateral(market, amount, alice);
        engine.borrow(market, 6000e18, alice, alice);
        vm.stopPrank();
        assertEq(wusdc.balanceOf(alice), 6000e18);
        uint256 healthBefore = engine.healthFactor(market, alice);

        // more than 65% of the collateral's value cannot be borrowed
        vm.prank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        engine.borrow(market, 600e18, alice, alice);

        // a year of interest on the source chain, carried over as the fund value
        _accrue(1.05e27);
        navWa = uint128(wrapper.rate());
        _pushPrices();
        (uint256 price,) = priceModule.getPrice(address(bridged));
        assertEq(price, wrapper.rate());
        assertApproxEqAbs(price, 1.05e18, 2e12);
        assertGt(engine.healthFactor(market, alice), healthBefore);

        // the same collateral now carries the extra loan
        vm.prank(alice);
        engine.borrow(market, 600e18, alice, alice);

        // unwind
        _mintWusdc(alice, 1e18);
        vm.startPrank(alice);
        wusdc.approve(address(engine), type(uint256).max);
        engine.repay(market, type(uint256).max, alice);
        engine.withdrawCollateral(market, amount, alice, alice);
        portal.bridgeBack(amount, alice);
        vm.stopPrank();
        _carryBackToHub();
        _carryBackToSource();

        assertEq(bridged.totalSupply(), 0);
        assertEq(source.locked(), 0);
        assertEq(registry.assets(address(bridged)).minted, 0);

        vm.prank(alice);
        uint256 home = wrapper.redeemToUnderlying(amount, alice, alice);
        assertApproxEqAbs(home, 10_500e6, 2, "the interest came home with the principal");
    }

    function test_conservation_lockedSharesCoverTheTokensOnTheL1() public {
        uint256 a = _bridge(alice, 3000e6);
        _assertCovered();
        assertEq(source.locked(), bridged.totalSupply());

        // the next arrival does not fit the cap and waits
        vm.prank(admin);
        registry.setCaps(address(bridged), uint128(a), 1_000_000e18);
        uint256 b = _bridge(bob, 2000e6);
        _assertCovered();
        assertEq(source.locked(), bridged.totalSupply() + portal.totalWaiting());

        // a return on its way: burnt on the L1, still locked on the source chain
        vm.prank(alice);
        portal.bridgeBack(a / 3, alice);
        _assertCovered();
        assertGt(source.locked(), bridged.totalSupply() + portal.totalWaiting());
        _carryBackToHub();
        _carryBackToSource();
        _assertCovered();
        assertEq(source.locked(), bridged.totalSupply() + portal.totalWaiting());

        // room was made, the waiting arrival is minted
        vm.prank(admin);
        registry.setCaps(address(bridged), uint128(a + b), 1_000_000e18);
        portal.claim(0);
        _assertCovered();
        assertEq(bridged.balanceOf(bob), b);
        assertEq(source.locked(), bridged.totalSupply());
        assertEq(portal.totalWaiting(), 0);
    }
}
