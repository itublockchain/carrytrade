// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {CloseParams, OpenParams, Preview} from "../../src/interfaces/ICarryRouter.sol";
import {MarketState, Position} from "../../src/interfaces/IMarketEngine.sol";
import {FxSource} from "../../src/interfaces/IPriceModule.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {SharesLib} from "../../src/libraries/SharesLib.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

/// @notice The numbered examples of the product plan and the technical design, run on
/// the real contracts. Expected values come from packages/math/scenarios.json, the same
/// file the TypeScript tests read. If the two sides disagree the build breaks.
contract ScenariosTest is BaseTest {
    string internal json;

    function setUp() public virtual override {
        super.setUp();
        json = vm.readFile(string.concat(vm.projectRoot(), "/../packages/math/scenarios.json"));
        _seedLending();
        _seedPools();
    }

    function _u(string memory path) internal view returns (uint256) {
        return vm.parseJsonUint(json, path);
    }

    /// 800,000 rate tokens worth 20,000 dollar, 10,000 WUSDC borrowed against them.
    function _openDocPosition() internal {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        _borrow(liraUsdc, alice, 10_000e18);
    }

    // ---- price

    function test_price_fundValueTimesFx() public view {
        assertEq(nav, _u(".price.liraToken.nav"));
        assertEq(fxTry, _u(".price.liraToken.fx"));
        (uint256 price, bool offHours) = priceModule.getPrice(address(lira));
        assertEq(price, _u(".price.liraToken.expected"));
        assertEq(price, 0.025e18);
        assertFalse(offHours);
    }

    // ---- health factor

    function test_healthFactor_open() public {
        _openDocPosition();
        assertEq(engine.healthFactor(liraUsdc, alice), _u(".healthFactor.open.expected"));
        assertEq(engine.healthFactor(liraUsdc, alice), 1.44e18);
    }

    function test_healthFactor_liraDown20() public {
        _openDocPosition();
        _setLiraPrice(0.02e18); // 16,000 dollar of collateral
        assertEq(engine.healthFactor(liraUsdc, alice), _u(".healthFactor.fxDown20.expected"));
        assertEq(engine.healthFactor(liraUsdc, alice), 1.152e18);

        _mintWusdc(liquidator, 5_000e18);
        vm.startPrank(liquidator);
        wusdc.approve(address(engine), type(uint256).max);
        vm.expectRevert(Errors.Healthy.selector);
        engine.liquidate(liraUsdc, alice, 5_000e18, "");
        vm.stopPrank();
    }

    function test_healthFactor_liraDown31() public {
        _openDocPosition();
        _setLiraPrice(0.01725e18); // 13,800 dollar of collateral
        assertEq(engine.healthFactor(liraUsdc, alice), _u(".healthFactor.fxDown31.expected"));
        assertEq(engine.healthFactor(liraUsdc, alice), 0.9936e18);
    }

    // ---- liquidation

    function test_liquidation_halfTheDebtWithEightPercentBonus() public {
        _openDocPosition();
        _setLiraPrice(_u(".liquidation.docExample.priceCollateral"));
        assertEq(engine.healthFactor(liraUsdc, alice), _u(".liquidation.docExample.expected.healthBefore"));

        _mintWusdc(liquidator, 5_000e18);
        vm.startPrank(liquidator);
        wusdc.approve(address(engine), type(uint256).max);
        (uint256 seized, uint256 repaid) =
            engine.liquidate(liraUsdc, alice, _u(".liquidation.docExample.repayAssets"), _pricePayload());
        vm.stopPrank();

        assertEq(repaid, _u(".liquidation.docExample.expected.repaid"));
        assertEq(seized, _u(".liquidation.docExample.expected.seized"));
        assertEq(lira.balanceOf(liquidator), seized);
        assertEq(wusdc.balanceOf(liquidator), 0);

        Position memory p = engine.position(liraUsdc, alice);
        assertEq(p.collateral, _u(".liquidation.docExample.expected.collateralAfter"));
        assertEq(engine.borrowBalance(liraUsdc, alice), _u(".liquidation.docExample.expected.debtAfter"));
        assertEq(engine.healthFactor(liraUsdc, alice), _u(".liquidation.docExample.expected.healthAfter"));
        assertEq(engine.healthFactor(liraUsdc, alice), 1.2096e18);

        // 5,400 dollar of collateral for 5,000 dollar: the 400 dollar premium
        assertApproxEqAbs(seized * _liraPrice() / WAD, 5_400e18, 1e6);
        // 8,400 dollar of collateral is left
        assertEq(uint256(p.collateral) * _liraPrice() / WAD, 8_400e18);
    }

    function test_liquidation_cannotCloseMoreThanHalf() public {
        _openDocPosition();
        _setLiraPrice(0.01725e18);

        _mintWusdc(liquidator, 10_000e18);
        vm.startPrank(liquidator);
        wusdc.approve(address(engine), type(uint256).max);
        (, uint256 repaid) = engine.liquidate(liraUsdc, alice, 10_000e18, _pricePayload());
        vm.stopPrank();

        assertEq(repaid, 5_000e18);
        assertEq(wusdc.balanceOf(liquidator), 5_000e18);
    }

    // ---- interest

    function test_borrowRate_fivePointsOfTheCurve() public view {
        for (uint256 i; i < 5; ++i) {
            string memory point = string.concat(".borrowRate.points[", vm.toString(i), "]");
            assertEq(usdRate.borrowRate(_u(string.concat(point, ".utilization"))), _u(string.concat(point, ".expected")));
        }
        assertEq(usdRate.borrowRate(0.9e18), 0.24e18);
    }

    /// Utilization 80%, borrow rate 8%, protocol fee 10%: the lender earns 5.76%.
    function test_lenderYield_oneYear() public {
        // A market of its own: 1,000 supplied, 800 borrowed.
        vm.prank(admin);
        bytes32 id = engine.createMarket(_marketConfig(address(yen), address(wusdc), address(usdRate), 1_000_000e18));
        _supply(id, bob, _u(".accrue.oneYear.totalSupplyAssets"));
        _mint(address(yen), alice, 1_000_000e18);
        vm.startPrank(alice);
        yen.approve(address(engine), type(uint256).max);
        engine.supplyCollateral(id, 1_000_000e18, alice);
        engine.borrow(id, _u(".accrue.oneYear.totalBorrowAssets"), alice, alice);
        vm.stopPrank();

        MarketState memory s = engine.state(id);
        assertEq(s.totalSupplyShares, _u(".accrue.oneYear.totalSupplyShares"));
        assertEq(s.totalBorrowShares, _u(".accrue.oneYear.totalBorrowShares"));

        skip(_u(".accrue.oneYear.dt"));
        // the view already includes the year of interest
        assertEq(engine.supplyBalance(id, bob), _u(".accrue.oneYear.expected.lenderAssets"));
        engine.accrue(id);

        s = engine.state(id);
        assertEq(s.totalBorrowAssets, 800e18 + _u(".accrue.oneYear.expected.interest"));
        assertEq(s.totalSupplyAssets, 1_000e18 + _u(".accrue.oneYear.expected.interest"));
        assertEq(engine.position(id, feeRecipient).supplyShares, _u(".accrue.oneYear.expected.feeShares"));
        assertEq(engine.supplyBalance(id, bob), _u(".accrue.oneYear.expected.lenderAssets"));
        // 57.6 on 1,000
        assertApproxEqAbs(engine.supplyBalance(id, bob), 1_057.6e18, 1);
        assertApproxEqAbs(engine.supplyBalance(id, feeRecipient), 6.4e18, 1);
        assertEq(engine.borrowBalance(id, alice), 864e18);
    }

    // ---- weekend mode

    /// FX feed on its off-hours source: ltv 0.65 becomes 0.55 for new debt.
    function test_weekendMode_tenPointsLessForNewDebt() public {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        _setFxSource(FxSource.OffHours);

        uint256 maxDebt = _u(".weekend.docExample.maxDebtValue");
        assertEq(maxDebt, 11_000e18);

        vm.startPrank(alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        engine.borrow(liraUsdc, maxDebt + 1, alice, alice);
        engine.borrow(liraUsdc, maxDebt, alice, alice);
        vm.stopPrank();

        // Back on the market source the full 65% is available again.
        _setFxSource(FxSource.Market);
        vm.startPrank(alice);
        engine.borrow(liraUsdc, 2_000e18, alice, alice);
        vm.expectRevert(Errors.Unhealthy.selector);
        engine.borrow(liraUsdc, 1, alice, alice);
        vm.stopPrank();
        assertEq(engine.borrowBalance(liraUsdc, alice), 13_000e18);
    }

    /// The liquidation threshold does not move on weekends, existing positions are left alone.
    function test_weekendMode_doesNotTouchExistingPositions() public {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        _borrow(liraUsdc, alice, 13_000e18);
        uint256 before = engine.healthFactor(liraUsdc, alice);

        _setFxSource(FxSource.OffHours);
        assertEq(engine.healthFactor(liraUsdc, alice), before);

        _mintWusdc(liquidator, 1_000e18);
        vm.startPrank(liquidator);
        wusdc.approve(address(engine), type(uint256).max);
        vm.expectRevert(Errors.Healthy.selector);
        engine.liquidate(liraUsdc, alice, 1_000e18, "");
        vm.stopPrank();
    }

    // ---- stale price

    /// An FX observation that is 11 minutes old: borrow stops, repay keeps working.
    function test_stalePrice_borrowStopsRepayWorks() public {
        _openDocPosition();
        skip(11 minutes);

        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        engine.borrow(liraUsdc, 100e18, alice, alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        engine.withdrawCollateral(liraUsdc, 1e18, alice, alice);

        wusdc.approve(address(engine), type(uint256).max);
        engine.repay(liraUsdc, engine.position(liraUsdc, alice).borrowShares / 2, alice);
        lira.approve(address(engine), type(uint256).max);
        vm.stopPrank();
        _supplyCollateral(liraUsdc, alice, 1e18);

        // lenders can leave too
        uint256 shares = engine.position(liraUsdc, lender).supplyShares;
        vm.prank(lender);
        engine.withdraw(liraUsdc, shares / 10, lender, lender);
    }

    // ---- router

    function _assertPreview(string memory key, Preview memory pv) internal view {
        string memory e = string.concat(".routerOpen.", key, ".expected.");
        assertEq(pv.collateralOut, _u(string.concat(e, "collateralOut")), "collateralOut");
        assertEq(pv.collateralValue, _u(string.concat(e, "collateralValue")), "collateralValue");
        assertEq(pv.debtValue, _u(string.concat(e, "debtValue")), "debtValue");
        assertEq(pv.leverage, _u(string.concat(e, "leverage")), "leverage");
        assertEq(pv.healthFactor, _u(string.concat(e, "healthFactor")), "healthFactor");
        assertEq(pv.liqPrice, _u(string.concat(e, "liqPrice")), "liqPrice");
    }

    /// 10,000 USDC of equity, 10,000 USDC borrowed: collateral is worth 20,000 dollar
    /// minus the swap fee.
    function test_router_openWithUsdc() public {
        uint256 equity = _u(".routerOpen.usdc.equity");
        uint256 borrowAmount = _u(".routerOpen.usdc.borrowAmount");
        _assertPreview("usdc", router.previewOpen(liraUsdc, equity, borrowAmount));

        uint256 collateralOut = _open(liraUsdc, alice, equity, borrowAmount);

        assertEq(collateralOut, _u(".routerOpen.usdc.expected.collateralOut"));
        Position memory p = engine.position(liraUsdc, alice);
        assertEq(p.collateral, collateralOut);
        assertEq(engine.borrowBalance(liraUsdc, alice), borrowAmount);
        assertEq(engine.healthFactor(liraUsdc, alice), _u(".routerOpen.usdc.expected.healthFactor"));
        // 20,000 dollar less the 0.10% fee
        assertEq(uint256(p.collateral) * _liraPrice() / WAD, 19_980e18);
        _assertRouterEmpty();
    }

    /// The same position funded in yen. The interface shows it as one step.
    function test_router_openWithYen() public {
        uint256 equity = _u(".routerOpen.jpy.equity");
        uint256 borrowAmount = _u(".routerOpen.jpy.borrowAmount");
        _assertPreview("jpy", router.previewOpen(liraYen, equity, borrowAmount));

        uint256 collateralOut = _open(liraYen, alice, equity, borrowAmount);

        assertEq(collateralOut, _u(".routerOpen.jpy.expected.collateralOut"));
        assertEq(engine.borrowBalance(liraYen, alice), borrowAmount);
        assertEq(engine.healthFactor(liraYen, alice), _u(".routerOpen.jpy.expected.healthFactor"));
        _assertRouterEmpty();
    }

    /// Full close: no debt, no collateral, nothing left on the router.
    function test_router_closeEverything() public {
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        uint256 balanceBefore = alice.balance;

        uint256 usdcOut = _closeAll(liraUsdc, alice);

        Position memory p = engine.position(liraUsdc, alice);
        assertEq(p.borrowShares, 0);
        assertEq(p.collateral, 0);
        assertEq(alice.balance - balanceBefore, usdcOut);
        // 19,980 dollar of collateral sold with a 0.10% fee, 10,000 repaid
        assertEq(usdcOut, 19_980e18 * 9_990 / 10_000 - 10_000e18);
        _assertRouterEmpty();
    }

    function test_router_closeEverythingWithYen() public {
        _open(liraYen, alice, 10_000e18, 1_562_500e18);
        uint256 balanceBefore = alice.balance;

        uint256 usdcOut = _closeAll(liraYen, alice);

        Position memory p = engine.position(liraYen, alice);
        assertEq(p.borrowShares, 0);
        assertEq(p.collateral, 0);
        assertEq(alice.balance - balanceBefore, usdcOut);
        // four swaps at 0.10% on roughly 10,000 and 20,000 dollar
        assertApproxEqAbs(usdcOut, 10_000e18 - 60e18, 1e18);
        _assertRouterEmpty();
        // exact-output dust goes to the user, not to the router
        assertLt(yen.balanceOf(alice), 1e6);
    }

    // ---- pure math, pinned to the same table as packages/math

    function test_shares_matchTheTable() public view {
        assertEq(
            SharesLib.toSharesDown(_u(".shares.firstDeposit.assets"), 0, 0), _u(".shares.firstDeposit.sharesDown")
        );
        assertEq(
            SharesLib.toSharesDown(
                _u(".shares.afterGrowth.assets"),
                _u(".shares.afterGrowth.totalAssets"),
                _u(".shares.afterGrowth.totalShares")
            ),
            _u(".shares.afterGrowth.sharesDown")
        );
        assertEq(
            SharesLib.toSharesUp(
                _u(".shares.afterGrowth.assets"),
                _u(".shares.afterGrowth.totalAssets"),
                _u(".shares.afterGrowth.totalShares")
            ),
            _u(".shares.afterGrowth.sharesUp")
        );
        assertEq(
            SharesLib.toAssetsDown(
                _u(".shares.redeemAll.shares"), _u(".shares.redeemAll.totalAssets"), _u(".shares.redeemAll.totalShares")
            ),
            _u(".shares.redeemAll.assetsDown")
        );
        assertEq(
            SharesLib.toAssetsUp(
                _u(".shares.redeemAll.shares"), _u(".shares.redeemAll.totalAssets"), _u(".shares.redeemAll.totalShares")
            ),
            _u(".shares.redeemAll.assetsUp")
        );
    }

    function test_swap_exactOutputMatchesTheTable() public view {
        uint256 amountOut = _u(".swap.exactOut.amountOut");
        uint256 amountIn = pool.quoteExactOut(yenPool, address(yen), amountOut);
        assertEq(amountIn, _u(".swap.exactOut.expectedIn"));
        assertEq(pool.quote(yenPool, address(wusdc), amountIn), _u(".swap.exactOut.outForExpectedIn"));
    }
}

/// @notice The liquidation price example of the architecture document assumes no swap
/// fee: 800,000 tokens and 10,000 dollar of debt.
contract ZeroFeeScenariosTest is BaseTest {
    string internal json;

    function setUp() public override {
        super.setUp();
        json = vm.readFile(string.concat(vm.projectRoot(), "/../packages/math/scenarios.json"));
        _seedLending();
        _seedPools();
    }

    function _feeBps() internal pure override returns (uint16) {
        return 0;
    }

    function test_liqPrice_31PercentBelowEntry() public {
        Preview memory pv = router.previewOpen(liraUsdc, 10_000e18, 10_000e18);
        assertEq(pv.collateralOut, vm.parseJsonUint(json, ".liqPrice.docExample.collateral"));
        assertEq(pv.debtValue, vm.parseJsonUint(json, ".liqPrice.docExample.debtValue"));
        assertEq(pv.liqPrice, vm.parseJsonUint(json, ".liqPrice.docExample.expected"));
        assertEq(pv.leverage, 2e18);
        assertEq(pv.healthFactor, 1.44e18);
        // 0.01736 dollar, about 31% under 0.025
        assertApproxEqAbs(pv.liqPrice, 0.01736e18, 0.00001e18);

        // The number on the screen is where liquidation really starts.
        _open(liraUsdc, alice, 10_000e18, 10_000e18);
        _mintWusdc(liquidator, 5_000e18);
        vm.prank(liquidator);
        wusdc.approve(address(engine), type(uint256).max);

        _setLiraPrice(pv.liqPrice);
        vm.prank(liquidator);
        vm.expectRevert(Errors.Healthy.selector);
        engine.liquidate(liraUsdc, alice, 5_000e18, "");

        _setLiraPrice(pv.liqPrice - 1);
        vm.prank(liquidator);
        engine.liquidate(liraUsdc, alice, 5_000e18, "");
    }

    /// The loop of the technical design reaches the same place in one round:
    /// 20,000 dollar of collateral, 10,000 dollar of debt, health 1.44.
    function test_router_oneRoundEqualsTheLoop() public {
        uint256 collateralOut = _open(liraUsdc, alice, 10_000e18, 10_000e18);
        assertEq(collateralOut, 800_000e18);
        assertEq(engine.borrowBalance(liraUsdc, alice), 10_000e18);
        assertEq(engine.healthFactor(liraUsdc, alice), 1.44e18);
        _assertRouterEmpty();
    }
}
