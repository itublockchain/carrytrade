// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {AccessList as IssuerAccessList} from "../../src/AccessList.sol";
import {MarketEngine} from "../../src/MarketEngine.sol";
import {IFlashReceiver, MarketConfig, MarketState, Position} from "../../src/interfaces/IMarketEngine.sol";
import {IPriceModule} from "../../src/interfaces/IPriceModule.sol";
import {Asset, IRegistry} from "../../src/interfaces/IRegistry.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {MockYieldToken} from "../../src/mocks/MockYieldToken.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

/// Borrows a token for one call and gives it back, or not.
contract FlashBorrower is IFlashReceiver {
    MarketEngine internal immutable engine;
    bool public repay = true;
    uint256 public seenBalance;
    bytes public seenData;

    constructor(MarketEngine engine_) {
        engine = engine_;
    }

    function setRepay(bool repay_) external {
        repay = repay_;
    }

    function go(address token, uint256 amount, bytes calldata data) external {
        engine.flash(token, amount, data);
    }

    function onFlash(address token, uint256 amount, bytes calldata data) external {
        seenBalance = IERC20(token).balanceOf(address(this));
        seenData = data;
        if (repay) IERC20(token).approve(msg.sender, amount);
    }
}

/// Reports a failed transferFrom with `false` instead of reverting.
contract QuietToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }
}

contract MarketEngineTest is BaseTest {
    MockYieldToken internal real; // registered, without a market

    function setUp() public override {
        super.setUp();
        vm.startPrank(admin);
        real = new MockYieldToken("Carrywall Real Rate Token", "cBRL");
        registry.register(address(real), _asset("BRL", false));
        vm.stopPrank();
        _seedLending();
    }

    function _cfg() internal view returns (MarketConfig memory) {
        return _marketConfig(address(real), address(wusdc), address(usdRate), 500_000e18);
    }

    function _approveEngine(address who) internal {
        vm.startPrank(who);
        wusdc.approve(address(engine), type(uint256).max);
        lira.approve(address(engine), type(uint256).max);
        yen.approve(address(engine), type(uint256).max);
        vm.stopPrank();
    }

    /// alice: 800,000 rate tokens (20,000 dollar), 10,000 WUSDC of debt.
    function _openAlice() internal {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        _borrow(liraUsdc, alice, 10_000e18);
    }

    function _fundLiquidator(uint256 amount) internal {
        _mintWusdc(liquidator, amount);
        _approveEngine(liquidator);
    }

    // =========================================================================
    // createMarket
    // =========================================================================

    function test_createMarket() public {
        bytes32 expectedId = keccak256(abi.encode(address(real), address(wusdc)));
        vm.expectEmit(address(engine));
        emit Events.MarketCreated(expectedId, address(real), address(wusdc));
        vm.expectEmit(address(engine));
        emit Events.RiskParamsSet(expectedId, 0.65e18, 0.72e18, 0.08e18, 500_000e18);
        vm.prank(admin);
        bytes32 id = engine.createMarket(_cfg());

        assertEq(id, expectedId);
        assertEq(id, engine.marketId(address(real), address(wusdc)));
        MarketConfig memory c = engine.config(id);
        assertEq(c.collateral, address(real));
        assertEq(c.debt, address(wusdc));
        assertEq(c.rateModel, address(usdRate));
        assertEq(c.ltv, 0.65e18);
        assertEq(c.lltv, 0.72e18);
        assertEq(c.liqBonus, 0.08e18);
        assertEq(c.closeFactor, 0.5e18);
        assertEq(c.weekendHaircut, 0.1e18);
        assertEq(c.protocolFeeBps, 1000);
        assertEq(c.borrowCap, 500_000e18);
        assertFalse(c.permissioned);
        assertFalse(c.paused);
        assertEq(engine.state(id).lastAccrual, block.timestamp);

        bytes32[] memory all = engine.allMarkets();
        assertEq(all.length, 3);
        assertEq(all[0], liraUsdc);
        assertEq(all[1], liraYen);
        assertEq(all[2], id);
    }

    function test_createMarket_onlyCurator() public {
        vm.prank(guardian);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.createMarket(_cfg());
    }

    /// The same collateral and debt pair cannot have a second market.
    function test_createMarket_rejectsDuplicatePair() public {
        vm.startPrank(admin);
        bytes32 id = engine.createMarket(_cfg());
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketExists.selector, id));
        engine.createMarket(_cfg());
        vm.stopPrank();
    }

    function test_createMarket_rejectsUnlistedTokens() public {
        MarketConfig memory c = _cfg();
        c.collateral = stranger;
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, stranger));
        engine.createMarket(c);

        c = _cfg();
        c.debt = stranger;
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, stranger));
        engine.createMarket(c);
        vm.stopPrank();
    }

    function test_createMarket_rejectsBadParameters() public {
        vm.startPrank(admin);
        MarketConfig memory c = _cfg();
        c.debt = c.collateral;
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.rateModel = address(0);
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.ltv = 0;
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.ltv = c.lltv; // ltv has to be below lltv
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.lltv = 1e18;
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.lltv = 0.95e18;
        c.liqBonus = 0.08e18; // 0.95 x 1.08 > 1: every liquidation would hurt the position
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.closeFactor = 0;
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.closeFactor = 1e18 + 1;
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.weekendHaircut = c.ltv + 1;
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);

        c = _cfg();
        c.protocolFeeBps = 10_001;
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);
        vm.stopPrank();
    }

    /// The three currencies of the technical design all pass validation.
    function test_createMarket_acceptsTheDocumentedParameterSets() public {
        vm.startPrank(admin);
        MarketConfig memory c = _cfg(); // real: 70 / 77 / 7
        c.ltv = 0.7e18;
        c.lltv = 0.77e18;
        c.liqBonus = 0.07e18;
        engine.createMarket(c);

        c = _marketConfig(address(real), address(yen), address(jpyRate), 1e18); // peso: 75 / 82 / 5
        c.ltv = 0.75e18;
        c.lltv = 0.82e18;
        c.liqBonus = 0.05e18;
        engine.createMarket(c);
        vm.stopPrank();
    }

    // =========================================================================
    // setRiskParams, setPaused, setFeeRecipient
    // =========================================================================

    function test_setRiskParams() public {
        vm.expectEmit(address(engine));
        emit Events.RiskParamsSet(liraUsdc, 0.6e18, 0.7e18, 0.05e18, 1e18);
        vm.prank(admin);
        engine.setRiskParams(liraUsdc, 0.6e18, 0.7e18, 0.05e18, 1e18);

        MarketConfig memory c = engine.config(liraUsdc);
        assertEq(c.ltv, 0.6e18);
        assertEq(c.lltv, 0.7e18);
        assertEq(c.liqBonus, 0.05e18);
        assertEq(c.borrowCap, 1e18);
    }

    function test_setRiskParams_guards() public {
        vm.prank(guardian);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.setRiskParams(liraUsdc, 0.6e18, 0.7e18, 0.05e18, 1e18);

        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(uint256(1))));
        engine.setRiskParams(bytes32(uint256(1)), 0.6e18, 0.7e18, 0.05e18, 1e18);
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.setRiskParams(liraUsdc, 0.7e18, 0.7e18, 0.05e18, 1e18);
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.setRiskParams(liraUsdc, 0.05e18, 0.7e18, 0.05e18, 1e18); // below the weekend haircut
        vm.stopPrank();
    }

    /// Lowering the threshold makes existing positions liquidatable. That is the curator's lever.
    function test_setRiskParams_appliesToExistingPositions() public {
        _openAlice();
        assertEq(engine.healthFactor(liraUsdc, alice), 1.44e18);
        vm.prank(admin);
        engine.setRiskParams(liraUsdc, 0.4e18, 0.45e18, 0.08e18, 500_000e18);
        assertEq(engine.healthFactor(liraUsdc, alice), 0.9e18);
    }

    function test_setPaused_guardianPausesOwnerLifts() public {
        vm.expectEmit(address(engine));
        emit Events.MarketPausedSet(liraUsdc, true);
        vm.prank(guardian);
        engine.setPaused(liraUsdc, true);
        assertTrue(engine.config(liraUsdc).paused);

        vm.prank(guardian);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.setPaused(liraUsdc, false);

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.setPaused(liraUsdc, true);

        vm.prank(admin);
        engine.setPaused(liraUsdc, false);
        assertFalse(engine.config(liraUsdc).paused);

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(0)));
        engine.setPaused(bytes32(0), true);
    }

    /// A pause closes new debt and nothing that lowers a user's risk.
    function test_pause_closesBorrowOnly() public {
        _openAlice();
        _approveEngine(alice);
        _setLiraPrice(0.01725e18);
        _fundLiquidator(5_000e18);
        vm.prank(guardian);
        engine.setPaused(liraUsdc, true);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketPaused.selector, liraUsdc));
        engine.borrow(liraUsdc, 1e18, alice, alice);

        // liquidation: open
        vm.prank(liquidator);
        engine.liquidate(liraUsdc, alice, 1_000e18, "");
        // repay: open
        vm.prank(alice);
        engine.repay(liraUsdc, 1e27, alice);
        // adding collateral: open
        _supplyCollateral(liraUsdc, alice, 1_000e18);
        // lenders leaving: open
        vm.prank(lender);
        engine.withdraw(liraUsdc, 1e27, lender, lender);
        // new lenders: open
        _supply(liraUsdc, bob, 1e18);
        // the other market is not affected
        _supplyCollateral(liraYen, bob, 800_000e18);
        _borrow(liraYen, bob, 1_000_000e18);
    }

    function test_setFeeRecipient() public {
        address next = makeAddr("next");
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.setFeeRecipient(next);

        vm.startPrank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        engine.setFeeRecipient(address(0));
        vm.expectEmit(address(engine));
        emit Events.FeeRecipientSet(next);
        engine.setFeeRecipient(next);
        vm.stopPrank();
        assertEq(engine.feeRecipient(), next);

        // fees of interest accrued from now on go to the new recipient
        _openAlice();
        skip(30 days);
        engine.accrue(liraUsdc);
        assertGt(engine.position(liraUsdc, next).supplyShares, 0);
        assertEq(engine.position(liraUsdc, feeRecipient).supplyShares, 0);
    }

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MarketEngine(IPriceModule(address(0)), registry, feeRecipient);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MarketEngine(priceModule, IRegistry(address(0)), feeRecipient);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MarketEngine(priceModule, registry, address(0));
    }

    // =========================================================================
    // supply and withdraw
    // =========================================================================

    function test_supply() public {
        _mintWusdc(bob, 1_000e18);
        _approveEngine(bob);
        MarketState memory before = engine.state(liraUsdc);

        vm.expectEmit(address(engine));
        emit Events.Supply(liraUsdc, bob, bob, 1_000e18, 1_000e24);
        vm.prank(bob);
        uint256 shares = engine.supply(liraUsdc, 1_000e18, bob);

        assertEq(shares, 1_000e24);
        assertEq(engine.position(liraUsdc, bob).supplyShares, shares);
        MarketState memory s = engine.state(liraUsdc);
        assertEq(s.totalSupplyAssets, before.totalSupplyAssets + 1_000e18);
        assertEq(s.totalSupplyShares, before.totalSupplyShares + shares);
        assertEq(wusdc.balanceOf(bob), 0);
        assertEq(engine.supplyBalance(liraUsdc, bob), 1_000e18);
    }

    function test_supply_onBehalfOfSomeoneElse() public {
        _mintWusdc(bob, 1_000e18);
        _approveEngine(bob);
        vm.prank(bob);
        engine.supply(liraUsdc, 1_000e18, alice);
        assertEq(engine.position(liraUsdc, alice).supplyShares, 1_000e24);
        assertEq(engine.position(liraUsdc, bob).supplyShares, 0);
    }

    function test_supply_guards() public {
        vm.startPrank(bob);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.supply(liraUsdc, 0, bob);
        vm.expectRevert(Errors.ZeroAddress.selector);
        engine.supply(liraUsdc, 1, address(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(0)));
        engine.supply(bytes32(0), 1, bob);
        vm.stopPrank();
    }

    function test_withdraw() public {
        uint256 shares = engine.position(liraUsdc, lender).supplyShares;
        vm.expectEmit(address(engine));
        emit Events.Withdraw(liraUsdc, lender, lender, bob, 250_000e18, shares / 4);
        vm.prank(lender);
        uint256 assets = engine.withdraw(liraUsdc, shares / 4, lender, bob);

        assertEq(assets, 250_000e18);
        assertEq(wusdc.balanceOf(bob), 250_000e18);
        assertEq(engine.position(liraUsdc, lender).supplyShares, shares - shares / 4);
        assertEq(engine.state(liraUsdc).totalSupplyAssets, 750_000e18);
    }

    function test_withdraw_needsTheOwnerOrAnOperator() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.withdraw(liraUsdc, 1e24, lender, stranger);

        vm.prank(lender);
        engine.setOperator(bob, true);
        vm.prank(bob);
        engine.withdraw(liraUsdc, 1e24, lender, bob);
        assertEq(wusdc.balanceOf(bob), 1e18);

        vm.prank(lender);
        engine.setOperator(bob, false);
        vm.prank(bob);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.withdraw(liraUsdc, 1e24, lender, bob);
    }

    /// What is lent out cannot be withdrawn.
    function test_withdraw_limitedByLiquidity() public {
        _supplyCollateral(liraUsdc, alice, 40_000_000e18);
        _borrow(liraUsdc, alice, 500_000e18);

        uint256 shares = engine.position(liraUsdc, lender).supplyShares;
        vm.startPrank(lender);
        vm.expectRevert(Errors.InsufficientLiquidity.selector);
        engine.withdraw(liraUsdc, shares / 2 + 1e24, lender, lender);
        engine.withdraw(liraUsdc, shares / 2, lender, lender);
        vm.stopPrank();
        assertEq(engine.state(liraUsdc).totalSupplyAssets, engine.state(liraUsdc).totalBorrowAssets);
    }

    function test_withdraw_guards() public {
        vm.startPrank(lender);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.withdraw(liraUsdc, 0, lender, lender);
        vm.expectRevert(Errors.ZeroAddress.selector);
        engine.withdraw(liraUsdc, 1, lender, address(0));
        uint256 shares = engine.position(liraUsdc, lender).supplyShares;
        vm.expectRevert(); // more shares than the position holds
        engine.withdraw(liraUsdc, shares + 1, lender, lender);
        vm.stopPrank();
    }

    // =========================================================================
    // collateral
    // =========================================================================

    function test_supplyCollateral() public {
        _mint(address(lira), bob, 100e18);
        _approveEngine(bob);
        vm.expectEmit(address(engine));
        emit Events.SupplyCollateral(liraUsdc, bob, alice, 100e18);
        vm.prank(bob);
        engine.supplyCollateral(liraUsdc, 100e18, alice);

        assertEq(engine.position(liraUsdc, alice).collateral, 100e18);
        assertEq(engine.state(liraUsdc).totalCollateral, 100e18);
        assertEq(lira.balanceOf(address(engine)), 100e18);
    }

    function test_supplyCollateral_guards() public {
        vm.startPrank(bob);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.supplyCollateral(liraUsdc, 0, bob);
        vm.expectRevert(Errors.ZeroAddress.selector);
        engine.supplyCollateral(liraUsdc, 1, address(0));
        vm.stopPrank();
    }

    function test_withdrawCollateral() public {
        _openAlice();
        vm.expectEmit(address(engine));
        emit Events.WithdrawCollateral(liraUsdc, alice, alice, bob, 100_000e18);
        vm.prank(alice);
        engine.withdrawCollateral(liraUsdc, 100_000e18, alice, bob);

        assertEq(lira.balanceOf(bob), 100_000e18);
        assertEq(engine.position(liraUsdc, alice).collateral, 700_000e18);
        assertEq(engine.state(liraUsdc).totalCollateral, 700_000e18);
    }

    /// 10,000 of debt at ltv 0.65 needs 15,384.62 dollar of collateral: 615,384.62 tokens.
    function test_withdrawCollateral_cannotLeaveTheLtv() public {
        _openAlice();
        // smallest amount whose value, rounded down, still covers 10,000 / 0.65
        uint256 mustStay = 615_384_615_384_615_384_615_400;
        vm.startPrank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        engine.withdrawCollateral(liraUsdc, 800_000e18 - mustStay + 1, alice, alice);
        engine.withdrawCollateral(liraUsdc, 800_000e18 - mustStay, alice, alice);
        vm.stopPrank();
    }

    /// Without debt no price is needed. Collateral can leave even while the feed is down.
    function test_withdrawCollateral_withoutDebtNeedsNoPrice() public {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        skip(30 days);
        vm.prank(alice);
        engine.withdrawCollateral(liraUsdc, 800_000e18, alice, alice);
        assertEq(lira.balanceOf(alice), 800_000e18);
    }

    function test_withdrawCollateral_needsTheOwnerOrAnOperator() public {
        _openAlice();
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.withdrawCollateral(liraUsdc, 1e18, alice, stranger);

        vm.prank(alice);
        engine.setOperator(bob, true);
        vm.prank(bob);
        engine.withdrawCollateral(liraUsdc, 1e18, alice, bob);
        assertEq(lira.balanceOf(bob), 1e18);
    }

    function test_withdrawCollateral_guards() public {
        _openAlice();
        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.withdrawCollateral(liraUsdc, 0, alice, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        engine.withdrawCollateral(liraUsdc, 1, alice, address(0));
        vm.expectRevert();
        engine.withdrawCollateral(liraUsdc, 800_000e18 + 1, alice, alice);
        vm.stopPrank();
    }

    // =========================================================================
    // borrow and repay
    // =========================================================================

    function test_borrow() public {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        vm.expectEmit(address(engine));
        emit Events.Borrow(liraUsdc, alice, alice, bob, 10_000e18, 10_000e24);
        vm.prank(alice);
        uint256 shares = engine.borrow(liraUsdc, 10_000e18, alice, bob);

        assertEq(shares, 10_000e24);
        assertEq(wusdc.balanceOf(bob), 10_000e18);
        assertEq(engine.position(liraUsdc, alice).borrowShares, shares);
        assertEq(engine.state(liraUsdc).totalBorrowAssets, 10_000e18);
        assertEq(engine.borrowBalance(liraUsdc, alice), 10_000e18);
    }

    /// 20,000 dollar of collateral allows at most 13,000 of debt, 65%.
    function test_borrow_cannotExceedTheLtv() public {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        vm.startPrank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        engine.borrow(liraUsdc, 13_000e18 + 1, alice, alice);
        engine.borrow(liraUsdc, 13_000e18, alice, alice);
        vm.stopPrank();
    }

    function test_borrow_withoutCollateral() public {
        vm.prank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        engine.borrow(liraUsdc, 1, alice, alice);
    }

    function test_borrow_cannotExceedTheCap() public {
        _supplyCollateral(liraUsdc, alice, 80_000_000e18);
        vm.startPrank(alice);
        vm.expectRevert(Errors.BorrowCapExceeded.selector);
        engine.borrow(liraUsdc, 500_000e18 + 1, alice, alice);
        engine.borrow(liraUsdc, 500_000e18, alice, alice);
        vm.stopPrank();
    }

    function test_borrow_cannotExceedTheSupply() public {
        vm.prank(admin);
        engine.setRiskParams(liraUsdc, 0.65e18, 0.72e18, 0.08e18, type(uint128).max);
        _supplyCollateral(liraUsdc, alice, 80_000_000e18);
        vm.startPrank(alice);
        vm.expectRevert(Errors.InsufficientLiquidity.selector);
        engine.borrow(liraUsdc, 1_000_000e18 + 1, alice, alice);
        engine.borrow(liraUsdc, 1_000_000e18, alice, alice);
        vm.stopPrank();
    }

    function test_borrow_needsTheOwnerOrAnOperator() public {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.borrow(liraUsdc, 1e18, alice, stranger);

        vm.prank(alice);
        engine.setOperator(bob, true);
        vm.prank(bob);
        engine.borrow(liraUsdc, 1e18, alice, bob);
        assertEq(wusdc.balanceOf(bob), 1e18);
        assertEq(engine.borrowBalance(liraUsdc, alice), 1e18);
    }

    function test_borrow_guards() public {
        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.borrow(liraUsdc, 0, alice, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        engine.borrow(liraUsdc, 1, alice, address(0));
        vm.stopPrank();
    }

    /// Yen debt: the dollar value of the debt moves with the yen.
    function test_borrow_yenDebtMovesWithTheYen() public {
        _supplyCollateral(liraYen, alice, 800_000e18);
        _borrow(liraYen, alice, 1_562_500e18); // 10,000 dollar at 0.0064
        assertEq(engine.healthFactor(liraYen, alice), 1.44e18);

        _setYenPrice(0.008e18); // the yen gains 25%
        assertEq(engine.healthFactor(liraYen, alice), 1.152e18);
        _setYenPrice(0.0093e18);
        assertLt(engine.healthFactor(liraYen, alice), 1e18);
    }

    function test_repay() public {
        _openAlice();
        _approveEngine(alice);
        vm.expectEmit(address(engine));
        emit Events.Repay(liraUsdc, alice, alice, 4_000e18, 4_000e24);
        vm.prank(alice);
        uint256 assets = engine.repay(liraUsdc, 4_000e24, alice);

        assertEq(assets, 4_000e18);
        assertEq(engine.borrowBalance(liraUsdc, alice), 6_000e18);
        assertEq(wusdc.balanceOf(alice), 6_000e18);
        assertEq(engine.state(liraUsdc).totalBorrowAssets, 6_000e18);
    }

    function test_repay_everythingWithMax() public {
        _openAlice();
        _approveEngine(alice);
        skip(10 days);
        uint256 owed = engine.borrowBalance(liraUsdc, alice);
        assertGt(owed, 10_000e18);
        _mintWusdc(alice, 100e18);

        vm.prank(alice);
        uint256 assets = engine.repay(liraUsdc, type(uint256).max, alice);

        assertEq(assets, owed);
        assertEq(engine.position(liraUsdc, alice).borrowShares, 0);
        assertEq(engine.state(liraUsdc).totalBorrowShares, 0);
        assertEq(engine.state(liraUsdc).totalBorrowAssets, 0);
    }

    function test_repay_anyoneCanRepayForAnyone() public {
        _openAlice();
        _mintWusdc(bob, 1_000e18);
        _approveEngine(bob);
        vm.prank(bob);
        engine.repay(liraUsdc, 1_000e24, alice);
        assertEq(engine.borrowBalance(liraUsdc, alice), 9_000e18);
        assertEq(wusdc.balanceOf(bob), 0);
    }

    function test_repay_nothingToRepay() public {
        vm.prank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.repay(liraUsdc, 1e24, alice);
    }

    // =========================================================================
    // accrue
    // =========================================================================

    /// 500,000 of 1,000,000 borrowed: utilization 50%, rate 2% + 7.5% x 0.5 = 5.75%.
    function test_accrue_simpleInterestOverElapsedTime() public {
        _supplyCollateral(liraUsdc, alice, 40_000_000e18);
        _borrow(liraUsdc, alice, 500_000e18);
        skip(73 days); // a fifth of a year

        uint256 interest = uint256(500_000e18) * 0.0575e18 / 1e18 / 5;
        assertEq(interest, 5_750e18);
        vm.expectEmit(false, false, false, false, address(engine));
        emit Events.Accrue(liraUsdc, 0, 0, 0);
        engine.accrue(liraUsdc);

        MarketState memory s = engine.state(liraUsdc);
        assertEq(s.totalBorrowAssets, 500_000e18 + interest);
        assertEq(s.totalSupplyAssets, 1_000_000e18 + interest);
        assertEq(s.lastAccrual, block.timestamp);
        // a tenth of the interest belongs to the protocol
        assertApproxEqAbs(engine.supplyBalance(liraUsdc, feeRecipient), interest / 10, 1);
        assertApproxEqAbs(engine.supplyBalance(liraUsdc, lender), 1_000_000e18 + interest * 9 / 10, 1);
        assertEq(engine.borrowBalance(liraUsdc, alice), 500_000e18 + interest);
    }

    function test_accrue_sameBlockIsANoOp() public {
        _openAlice();
        skip(1 days);
        engine.accrue(liraUsdc);
        MarketState memory a = engine.state(liraUsdc);
        engine.accrue(liraUsdc);
        MarketState memory b = engine.state(liraUsdc);
        assertEq(a.totalBorrowAssets, b.totalBorrowAssets);
        assertEq(a.totalSupplyShares, b.totalSupplyShares);
    }

    function test_accrue_emptyMarketOnlyMovesTheClock() public {
        skip(100 days);
        engine.accrue(liraUsdc);
        MarketState memory s = engine.state(liraUsdc);
        assertEq(s.totalSupplyAssets, 1_000_000e18);
        assertEq(s.totalBorrowAssets, 0);
        assertEq(s.lastAccrual, block.timestamp);
    }

    /// A market nobody has supplied to yet has no utilization. Time passes, nothing happens.
    function test_accrue_marketWithoutSupply() public {
        vm.prank(admin);
        bytes32 id = engine.createMarket(_cfg());
        skip(30 days);
        engine.accrue(id);
        assertEq(engine.state(id).totalSupplyAssets, 0);
        assertEq(engine.state(id).lastAccrual, block.timestamp);
        assertEq(engine.supplyBalance(id, lender), 0);
    }

    function test_accrue_unknownMarket() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(0)));
        engine.accrue(bytes32(0));
    }

    /// The views show interest up to the current block without anyone calling accrue.
    function test_views_includePendingInterest() public {
        _openAlice();
        skip(30 days);
        uint256 debt = engine.borrowBalance(liraUsdc, alice);
        uint256 claim = engine.supplyBalance(liraUsdc, lender);
        uint256 health = engine.healthFactor(liraUsdc, alice);
        assertGt(debt, 10_000e18);
        assertGt(claim, 1_000_000e18);

        _pushPrices(); // healthFactor reads the stored price, keep it the same
        engine.accrue(liraUsdc);
        assertEq(engine.borrowBalance(liraUsdc, alice), debt);
        assertEq(engine.supplyBalance(liraUsdc, lender), claim);
        assertEq(engine.healthFactor(liraUsdc, alice), health);
    }

    /// The view never divides by zero, whatever the price module answers.
    function test_healthFactor_zeroDebtValueIsMax() public {
        _openAlice();
        vm.mockCall(
            address(priceModule),
            abi.encodeCall(IPriceModule.peek, (address(wusdc))),
            abi.encode(uint256(0), uint40(0), false, true)
        );
        assertEq(engine.healthFactor(liraUsdc, alice), type(uint256).max);
    }

    function test_healthFactor_withoutDebtIsMax() public {
        _supplyCollateral(liraUsdc, alice, 1e18);
        assertEq(engine.healthFactor(liraUsdc, alice), type(uint256).max);
        assertEq(engine.healthFactor(liraUsdc, stranger), type(uint256).max);
    }

    // =========================================================================
    // liquidate
    // =========================================================================

    function test_liquidate_healthyPositionCannotBeLiquidated() public {
        _openAlice();
        _fundLiquidator(5_000e18);
        vm.prank(liquidator);
        vm.expectRevert(Errors.Healthy.selector);
        engine.liquidate(liraUsdc, alice, 5_000e18, "");
    }

    function test_liquidate_emitsAndMovesTokens() public {
        _openAlice();
        _setLiraPrice(0.01725e18);
        _fundLiquidator(5_000e18);

        vm.expectEmit(address(engine));
        emit Events.Liquidate(liraUsdc, liquidator, alice, 5_000e18, 313_043_478_260_869_565_217_390);
        vm.prank(liquidator);
        (uint256 seized, uint256 repaid) = engine.liquidate(liraUsdc, alice, 5_000e18, "");

        assertEq(repaid, 5_000e18);
        assertEq(lira.balanceOf(liquidator), seized);
        assertEq(wusdc.balanceOf(liquidator), 0);
        assertEq(engine.state(liraUsdc).totalBorrowAssets, 5_000e18);
        assertEq(engine.state(liraUsdc).totalCollateral, 800_000e18 - seized);
    }

    /// The liquidator has to bring the current price. With a stale one nothing happens.
    function test_liquidate_needsAFreshPrice() public {
        _openAlice();
        _setLiraPrice(0.01725e18);
        _fundLiquidator(5_000e18);
        skip(11 minutes);

        vm.prank(liquidator);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        engine.liquidate(liraUsdc, alice, 5_000e18, "");

        bytes memory payload = _pricePayload();
        vm.prank(liquidator);
        (, uint256 repaid) = engine.liquidate(liraUsdc, alice, 5_000e18, payload);
        assertGt(repaid, 0);
    }

    /// A price that recovered saves the position, even if the stored one was lower.
    function test_liquidate_usesThePriceInThePayload() public {
        _openAlice();
        _setLiraPrice(0.01725e18);
        _fundLiquidator(5_000e18);

        fxTry = FX_TRY_0;
        bytes memory recovered = _pricePayload();
        vm.prank(liquidator);
        vm.expectRevert(Errors.Healthy.selector);
        engine.liquidate(liraUsdc, alice, 5_000e18, recovered);
    }

    /// Collateral worth less than the debt: everything is seized, the repayment shrinks
    /// and what remains is written off against the lenders of this market only.
    function test_liquidate_badDebtStaysInTheMarket() public {
        _supply(liraUsdc, bob, 1_000_000e18); // lender and bob own half of the pool each
        _supply(liraYen, bob, 1_000_000e18);
        _openAlice();
        _setLiraPrice(0.0125e18); // 10,000 dollar
        _setLiraPrice(0.00625e18); // 5,000 dollar against 10,000 of debt
        _fundLiquidator(5_000e18);

        uint256 yenClaimBefore = engine.supplyBalance(liraYen, bob);
        // 800,000 tokens x 0.00625 / 1.08 = 4,629.63 dollar buys all the collateral
        uint256 expectedRepaid = 4_629_629_629_629_629_629_630;
        uint256 expectedBadDebt = 10_000e18 - expectedRepaid;

        vm.expectEmit(address(engine));
        emit Events.Liquidate(liraUsdc, liquidator, alice, expectedRepaid, 800_000e18);
        vm.expectEmit(address(engine));
        emit Events.BadDebt(liraUsdc, alice, expectedBadDebt);
        vm.prank(liquidator);
        (uint256 seized, uint256 repaid) = engine.liquidate(liraUsdc, alice, 5_000e18, "");

        assertEq(seized, 800_000e18);
        assertEq(repaid, expectedRepaid);
        Position memory p = engine.position(liraUsdc, alice);
        assertEq(p.collateral, 0);
        assertEq(p.borrowShares, 0);

        MarketState memory s = engine.state(liraUsdc);
        assertEq(s.totalBorrowAssets, 0);
        assertEq(s.totalBorrowShares, 0);
        assertEq(s.totalSupplyAssets, 2_000_000e18 - expectedBadDebt);
        // the loss is shared pro rata by the lenders of this market
        assertApproxEqAbs(engine.supplyBalance(liraUsdc, lender), 1_000_000e18 - expectedBadDebt / 2, 2);
        assertApproxEqAbs(engine.supplyBalance(liraUsdc, bob), 1_000_000e18 - expectedBadDebt / 2, 2);
        // and does not reach the yen market
        assertEq(engine.supplyBalance(liraYen, bob), yenClaimBefore);
        assertEq(engine.supplyBalance(liraYen, lender), 200_000_000e18);
    }

    /// A debt of one wei: half of it rounds to nothing, and nothing cannot be repaid.
    function test_liquidate_dustDebtRoundsToZero() public {
        _supplyCollateral(liraUsdc, alice, 100);
        _borrow(liraUsdc, alice, 1);
        _setLiraPrice(0.0125e18);
        _fundLiquidator(1e18);
        assertLt(engine.healthFactor(liraUsdc, alice), 1e18);

        vm.prank(liquidator);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.liquidate(liraUsdc, alice, 1e18, "");
    }

    function test_liquidate_guards() public {
        _openAlice();
        _fundLiquidator(5_000e18);
        vm.startPrank(liquidator);
        vm.expectRevert(Errors.ZeroAmount.selector);
        engine.liquidate(liraUsdc, alice, 0, "");
        vm.expectRevert(abi.encodeWithSelector(Errors.MarketNotFound.selector, bytes32(0)));
        engine.liquidate(bytes32(0), alice, 1, "");
        // an address without debt is always healthy
        vm.expectRevert(Errors.Healthy.selector);
        engine.liquidate(liraUsdc, stranger, 1e18, "");
        vm.stopPrank();
    }

    // =========================================================================
    // permissioned market
    // =========================================================================

    function _permissionedMarket() internal returns (bytes32 id, MockYieldToken token, IssuerAccessList list) {
        address issuer = makeAddr("issuer");
        list = new IssuerAccessList(issuer);
        vm.startPrank(admin);
        token = new MockYieldToken("Permissioned Rate Token", "pTRY");
        Asset memory a = _asset("TRY", false);
        a.issuer = issuer;
        a.permissioned = true;
        a.accessList = address(list);
        registry.register(address(token), a);
        priceModule.setFeeds(address(token), _feeds(NAV_LIRA, FX_TRY));

        MarketConfig memory c = _marketConfig(address(token), address(wusdc), address(usdRate), 500_000e18);
        // an open market for a permissioned token is refused
        vm.expectRevert(Errors.InvalidRiskParams.selector);
        engine.createMarket(c);
        c.permissioned = true;
        id = engine.createMarket(c);

        token.mint(alice, 800_000e18);
        token.mint(bob, 800_000e18);
        vm.stopPrank();

        vm.prank(issuer);
        list.setAllowed(alice, true);
        vm.prank(alice);
        token.approve(address(engine), type(uint256).max);
        vm.prank(bob);
        token.approve(address(engine), type(uint256).max);
    }

    /// The borrower and the liquidator have to be on the issuer's list. The lender does not:
    /// a permissioned token's market can be funded with anyone's USDC.
    function test_permissioned_whoHasToBeOnTheList() public {
        (bytes32 id, MockYieldToken token, IssuerAccessList list) = _permissionedMarket();
        _supply(id, stranger, 100_000e18); // lender: not listed, fine

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAllowed.selector, bob));
        engine.supplyCollateral(id, 800_000e18, bob);
        // not on behalf of an unlisted address either
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAllowed.selector, bob));
        engine.supplyCollateral(id, 800_000e18, bob);

        vm.startPrank(alice);
        engine.supplyCollateral(id, 800_000e18, alice);
        engine.borrow(id, 10_000e18, alice, alice);
        vm.stopPrank();

        // removed from the list: no new debt, repaying still works
        vm.prank(list.issuer());
        list.setAllowed(alice, false);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAllowed.selector, alice));
        engine.borrow(id, 1e18, alice, alice);
        wusdc.approve(address(engine), type(uint256).max);
        engine.repay(id, 1_000e24, alice);
        vm.stopPrank();

        // liquidation hands the token over, so the liquidator has to be listed
        _setLiraPrice(0.0155e18);
        _fundLiquidator(5_000e18);
        vm.prank(liquidator);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAllowed.selector, liquidator));
        engine.liquidate(id, alice, 1_000e18, "");

        vm.prank(list.issuer());
        list.setAllowed(liquidator, true);
        vm.prank(liquidator);
        (uint256 seized,) = engine.liquidate(id, alice, 1_000e18, "");
        assertEq(token.balanceOf(liquidator), seized);
    }

    // =========================================================================
    // flash and operators
    // =========================================================================

    function test_flash_lendsAndTakesBack() public {
        FlashBorrower borrower = new FlashBorrower(engine);
        MarketState memory before = engine.state(liraUsdc);

        vm.expectEmit(address(engine));
        emit Events.Flash(address(borrower), address(wusdc), 400_000e18);
        borrower.go(address(wusdc), 400_000e18, hex"c0ffee");

        assertEq(borrower.seenBalance(), 400_000e18);
        assertEq(borrower.seenData(), hex"c0ffee");
        assertEq(wusdc.balanceOf(address(borrower)), 0);
        assertEq(wusdc.balanceOf(address(engine)), 1_000_000e18);
        assertEq(engine.state(liraUsdc).totalSupplyAssets, before.totalSupplyAssets);
    }

    function test_flash_revertsIfNotRepaid() public {
        FlashBorrower borrower = new FlashBorrower(engine);
        borrower.setRepay(false);
        vm.expectRevert(Errors.FlashNotRepaid.selector);
        borrower.go(address(wusdc), 1e18, "");
    }

    function test_flash_revertsIfTheTokenReportsFailure() public {
        QuietToken quiet = new QuietToken();
        quiet.mint(address(engine), 10e18);
        FlashBorrower borrower = new FlashBorrower(engine);
        borrower.setRepay(false);
        vm.expectRevert(Errors.FlashNotRepaid.selector);
        borrower.go(address(quiet), 1e18, "");
    }

    function test_flash_guards() public {
        FlashBorrower borrower = new FlashBorrower(engine);
        vm.expectRevert(Errors.ZeroAmount.selector);
        borrower.go(address(wusdc), 0, "");
        vm.expectRevert(); // more than the engine holds
        borrower.go(address(wusdc), 1_000_000e18 + 1, "");
    }

    function test_setOperator() public {
        vm.expectEmit(address(engine));
        emit Events.OperatorSet(alice, bob, true);
        vm.prank(alice);
        engine.setOperator(bob, true);
        assertTrue(engine.isOperator(alice, bob));
        assertFalse(engine.isOperator(bob, alice));

        vm.prank(alice);
        engine.setOperator(bob, false);
        assertFalse(engine.isOperator(alice, bob));
    }

    /// An operator is never needed to add value to a position.
    function test_operator_notNeededForRiskReducingCalls() public {
        _openAlice();
        _mintWusdc(stranger, 101e18);
        _mint(address(lira), stranger, 100e18);
        _approveEngine(stranger);
        vm.startPrank(stranger);
        engine.repay(liraUsdc, 100e24, alice);
        engine.supplyCollateral(liraUsdc, 100e18, alice);
        engine.supply(liraUsdc, 1, alice);
        vm.stopPrank();
    }
}
