// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {MarketState, Position} from "../../src/interfaces/IMarketEngine.sol";
import {FxSource, Update} from "../../src/interfaces/IPriceModule.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {MathLib} from "../../src/libraries/MathLib.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

contract MarketEngineFuzzTest is BaseTest {
    using MathLib for uint256;

    function setUp() public override {
        super.setUp();
        _seedLending();
    }

    function _approveEngine(address who) internal {
        vm.startPrank(who);
        wusdc.approve(address(engine), type(uint256).max);
        lira.approve(address(engine), type(uint256).max);
        yen.approve(address(engine), type(uint256).max);
        vm.stopPrank();
    }

    /// A lender who supplies and leaves gets back the deposit, never more, plus
    /// whatever interest accrued in between.
    function testFuzz_supplyThenWithdraw(uint256 assets, uint256 wait) public {
        assets = bound(assets, 1, 10_000_000e18);
        wait = bound(wait, 0, 365 days);
        _supplyCollateral(liraUsdc, alice, 40_000_000e18);
        _borrow(liraUsdc, alice, 300_000e18);

        uint256 shares = _supply(liraUsdc, bob, assets);
        uint256 noWait = engine.supplyBalance(liraUsdc, bob);
        assertLe(noWait, assets);
        assertApproxEqAbs(noWait, assets, 1);

        skip(wait);
        vm.prank(bob);
        uint256 back = engine.withdraw(liraUsdc, shares, bob, bob);
        assertGe(back, noWait);
        assertEq(wusdc.balanceOf(bob), back);
        assertEq(engine.position(liraUsdc, bob).supplyShares, 0);
    }

    /// Whoever borrows and repays pays back at least what was taken.
    function testFuzz_borrowThenRepay(uint256 assets, uint256 wait) public {
        assets = bound(assets, 1, 500_000e18);
        wait = bound(wait, 0, 365 days);
        _supplyCollateral(liraUsdc, alice, 40_000_000e18);
        _borrow(liraUsdc, alice, assets);
        _approveEngine(alice);

        skip(wait);
        _mintWusdc(alice, assets); // enough for a year of interest at any utilization below the cap
        vm.prank(alice);
        uint256 repaid = engine.repay(liraUsdc, type(uint256).max, alice);

        assertGe(repaid, assets);
        assertEq(engine.position(liraUsdc, alice).borrowShares, 0);
        MarketState memory s = engine.state(liraUsdc);
        assertEq(s.totalBorrowShares, 0);
        assertLe(s.totalBorrowAssets, 1);
    }

    /// borrow succeeds exactly when the debt fits under collateral value x ltv.
    function testFuzz_borrow_boundaryIsTheLtv(uint256 collateral, uint256 assets, uint256 price) public {
        collateral = bound(collateral, 1e18, 10_000_000e18);
        price = bound(price, 0.015e18, 0.035e18);
        _setLiraPriceApprox(price);
        price = _liraPrice();
        _supplyCollateral(liraUsdc, alice, collateral);

        uint256 maxDebt = collateral.mulDivDown(price, WAD).mulDivDown(0.65e18, WAD);
        assets = bound(assets, 1, maxDebt * 2 + 1);
        vm.assume(assets <= 500_000e18);

        vm.prank(alice);
        if (assets > maxDebt) {
            vm.expectRevert(Errors.Unhealthy.selector);
            engine.borrow(liraUsdc, assets, alice, alice);
        } else {
            engine.borrow(liraUsdc, assets, alice, alice);
            assertEq(engine.borrowBalance(liraUsdc, alice), assets);
            assertGe(engine.healthFactor(liraUsdc, alice), uint256(0.72e18) * 1e18 / 0.65e18);
        }
    }

    /// Interest never lowers what a supply share is worth, at any utilization and for any wait.
    function testFuzz_accrue_shareValueNeverFalls(uint256 borrowed, uint256 wait, uint256 secondWait) public {
        borrowed = bound(borrowed, 1, 500_000e18);
        wait = bound(wait, 1, 730 days);
        secondWait = bound(secondWait, 1, 730 days);
        _supplyCollateral(liraUsdc, alice, 40_000_000e18);
        _borrow(liraUsdc, alice, borrowed);

        uint256 before = engine.supplyBalance(liraUsdc, lender);
        skip(wait);
        engine.accrue(liraUsdc);
        uint256 middle = engine.supplyBalance(liraUsdc, lender);
        skip(secondWait);
        engine.accrue(liraUsdc);
        uint256 afterTwo = engine.supplyBalance(liraUsdc, lender);

        assertGe(middle, before);
        assertGe(afterTwo, middle);
        MarketState memory s = engine.state(liraUsdc);
        assertLe(s.totalBorrowAssets, s.totalSupplyAssets);
        // the fee recipient and the lender together own the whole pool
        assertApproxEqAbs(
            engine.supplyBalance(liraUsdc, lender) + engine.supplyBalance(liraUsdc, feeRecipient),
            s.totalSupplyAssets,
            2
        );
    }

    /// Liquidation at any price below the threshold and for any repayment:
    /// the liquidator never receives more than the bonus allows, the position is never
    /// made worse while it still has collateral to cover the bonus, and the totals stay sane.
    function testFuzz_liquidate(uint256 price, uint256 repayAssets) public {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        _borrow(liraUsdc, alice, 13_000e18);
        // liquidatable below 13,000 / 0.72 / 800,000 = 0.02257
        price = bound(price, 0.004e18, 0.0225e18);
        _walkLiraPrice(price);
        price = _liraPrice();

        repayAssets = bound(repayAssets, 1e6, 20_000e18);
        _mintWusdc(liquidator, repayAssets);
        _approveEngine(liquidator);

        uint256 healthBefore = engine.healthFactor(liraUsdc, alice);
        uint256 collateralValueBefore = uint256(800_000e18).mulDivDown(price, WAD);
        assertLt(healthBefore, 1e18);

        vm.prank(liquidator);
        (uint256 seized, uint256 repaid) = engine.liquidate(liraUsdc, alice, repayAssets, "");

        // never more than half the debt, never more than offered
        assertLe(repaid, 6_500e18);
        assertLe(repaid, repayAssets);
        assertEq(wusdc.balanceOf(liquidator), repayAssets - repaid);
        assertEq(lira.balanceOf(liquidator), seized);
        // the seized collateral is worth at most the repayment plus the 8% bonus
        assertLe(seized.mulDivDown(price, WAD), repaid.mulDivUp(1.08e18, WAD));

        Position memory p = engine.position(liraUsdc, alice);
        MarketState memory s = engine.state(liraUsdc);
        assertEq(p.collateral, 800_000e18 - seized);
        assertEq(s.totalCollateral, p.collateral);
        assertLe(s.totalBorrowAssets, s.totalSupplyAssets);

        if (p.collateral == 0) {
            // nothing left to seize: the remaining debt was written off
            assertEq(p.borrowShares, 0);
            assertEq(s.totalBorrowShares, 0);
        } else if (collateralValueBefore >= uint256(13_000e18).mulDivUp(1.08e18, WAD)) {
            // the collateral covered debt plus bonus, so the position must not get worse
            assertGe(engine.healthFactor(liraUsdc, alice), healthBefore);
        }
    }

    /// The health factor on chain is the documented formula, for any position and price.
    function testFuzz_healthFactor_isTheFormula(uint256 collateral, uint256 debt, uint256 price) public {
        collateral = bound(collateral, 1_000e18, 10_000_000e18);
        price = bound(price, 0.015e18, 0.035e18);
        _setLiraPriceApprox(price);
        price = _liraPrice();
        uint256 collateralValue = collateral.mulDivDown(price, WAD);
        debt = bound(debt, 1e18, MathLib.min(collateralValue.mulDivDown(0.65e18, WAD), 500_000e18));

        _supplyCollateral(liraUsdc, alice, collateral);
        _borrow(liraUsdc, alice, debt);

        assertEq(engine.healthFactor(liraUsdc, alice), collateralValue.mulDivDown(0.72e18, debt));
    }

    /// The jump limit: an update is accepted exactly when it moves by at most maxJump.
    function testFuzz_priceJumpLimit(uint128 next) public {
        next = uint128(bound(next, 1, 1e18));
        uint256 prev = priceModule.latest(FX_TRY).value;
        uint256 diff = next > prev ? next - prev : prev - next;
        bytes memory payload = _payload(
            Update({feedId: FX_TRY, value: next, timestamp: uint40(block.timestamp), source: FxSource.Market})
        );

        if (diff * 1e18 > prev * _maxJump()) {
            vm.expectRevert(abi.encodeWithSelector(Errors.JumpTooLarge.selector, FX_TRY));
            priceModule.update(payload);
        } else {
            priceModule.update(payload);
            assertEq(priceModule.latest(FX_TRY).value, next);
        }
    }
}
