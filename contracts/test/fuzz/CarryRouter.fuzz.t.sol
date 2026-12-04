// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {CloseParams, Preview} from "../../src/interfaces/ICarryRouter.sol";
import {Position} from "../../src/interfaces/IMarketEngine.sol";
import {MathLib} from "../../src/libraries/MathLib.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

contract CarryRouterFuzzTest is BaseTest {
    using MathLib for uint256;

    function setUp() public override {
        super.setUp();
        _seedLending();
        _seedPools();
    }

    function _borrowAmount(bytes32 id, uint256 equity, uint256 leverage) internal view returns (uint256) {
        (uint256 priceDebt,) = priceModule.getPrice(engine.config(id).debt);
        return equity.mulDivDown(leverage - WAD, WAD).mulDivDown(WAD, priceDebt);
    }

    /// Open at any size and leverage the market allows, in either funding currency:
    /// the preview is what happens, and the router is empty afterwards.
    function testFuzz_open_previewIsWhatHappens(uint256 equity, uint256 leverage, bool yenFunded) public {
        bytes32 id = yenFunded ? liraYen : liraUsdc;
        equity = bound(equity, 1e18, 100_000e18);
        leverage = bound(leverage, 1e18, 2.8e18);
        uint256 borrowAmount = _borrowAmount(id, equity, leverage);

        Preview memory pv = router.previewOpen(id, equity, borrowAmount);
        uint256 collateralOut = _open(id, alice, equity, borrowAmount);

        assertEq(collateralOut, pv.collateralOut);
        assertEq(engine.position(id, alice).collateral, pv.collateralOut);
        assertEq(engine.borrowBalance(id, alice), borrowAmount);
        assertEq(engine.healthFactor(id, alice), pv.healthFactor);
        // the fee takes a little off the leverage the user asked for, never adds to it
        assertApproxEqRel(pv.leverage, leverage, 0.01e18);
        _assertRouterEmpty();
    }

    /// Open and close right away: all debt and collateral are gone, the router is empty,
    /// and the user is out the swap fees and nothing else.
    function testFuzz_openThenClose_costsOnlyTheFees(uint256 equity, uint256 leverage, bool yenFunded) public {
        bytes32 id = yenFunded ? liraYen : liraUsdc;
        equity = bound(equity, 1e18, 100_000e18);
        leverage = bound(leverage, 1e18, 2.8e18);
        uint256 borrowAmount = _borrowAmount(id, equity, leverage);

        _open(id, alice, equity, borrowAmount);
        uint256 balanceBefore = alice.balance;
        uint256 usdcOut = _closeAll(id, alice);

        Position memory p = engine.position(id, alice);
        assertEq(p.collateral, 0);
        assertEq(p.borrowShares, 0);
        assertEq(alice.balance - balanceBefore, usdcOut);
        _assertRouterEmpty();

        assertLt(usdcOut, equity);
        // 0.10% on the way in and out of the rate token on the whole position, and the
        // same again on the borrowed part when the debt is in yen
        uint256 exposure = equity.mulDivUp(leverage, WAD);
        uint256 maxFees = exposure.mulDivUp(yenFunded ? 40 : 20, 10_000) + 1e6;
        assertGe(usdcOut + maxFees, equity);
    }

    /// The liquidation price shown before opening is where liquidation starts after opening.
    function testFuzz_liqPrice_isTheLiquidationBoundary(uint256 equity, uint256 leverage) public {
        equity = bound(equity, 100e18, 100_000e18);
        leverage = bound(leverage, 1.2e18, 2.8e18);
        uint256 borrowAmount = _borrowAmount(liraUsdc, equity, leverage);

        Preview memory pv = router.previewOpen(liraUsdc, equity, borrowAmount);
        _open(liraUsdc, alice, equity, borrowAmount);

        _walkLiraPrice(pv.liqPrice + 2);
        assertGe(engine.healthFactor(liraUsdc, alice), 1e18);
        _setLiraPriceApprox(pv.liqPrice * 999 / 1000);
        assertLt(engine.healthFactor(liraUsdc, alice), 1e18);
    }

    /// Partial close of any size, keeping debt and collateral in proportion.
    function testFuzz_partialClose(uint256 equity, uint256 fraction, bool yenFunded) public {
        bytes32 id = yenFunded ? liraYen : liraUsdc;
        equity = bound(equity, 10e18, 100_000e18);
        fraction = bound(fraction, 0.01e18, 0.99e18);
        _open(id, alice, equity, _borrowAmount(id, equity, 2e18));

        Position memory before = engine.position(id, alice);
        uint256 healthBefore = engine.healthFactor(id, alice);
        uint256 repayShares = uint256(before.borrowShares).mulDivDown(fraction, WAD);
        uint256 collateralIn = uint256(before.collateral).mulDivDown(fraction, WAD);

        CloseParams memory p = _closeParamsFor(id, repayShares, collateralIn);
        vm.prank(alice);
        router.close(p);

        Position memory afterClose = engine.position(id, alice);
        assertEq(afterClose.borrowShares, before.borrowShares - repayShares);
        assertEq(afterClose.collateral, before.collateral - collateralIn);
        assertApproxEqRel(engine.healthFactor(id, alice), healthBefore, 1e12);
        _assertRouterEmpty();
    }

    function _closeParamsFor(bytes32 id, uint256 repayShares, uint256 collateralIn)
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
}
