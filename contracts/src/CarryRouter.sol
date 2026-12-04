// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {CloseParams, ICarryRouter, OpenParams, Preview} from "./interfaces/ICarryRouter.sol";
import {IFlashReceiver, IMarketEngine, MarketConfig, MarketState, Position} from "./interfaces/IMarketEngine.sol";
import {IPriceModule} from "./interfaces/IPriceModule.sol";
import {ISwapPool} from "./interfaces/ISwapPool.sol";
import {IWUSDC} from "./interfaces/IWUSDC.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {MathLib} from "./libraries/MathLib.sol";
import {SharesLib} from "./libraries/SharesLib.sol";

/// @title CarryRouter
/// @notice The only contract a user talks to. Wraps native USDC, refreshes the price,
/// and makes the swap and market calls in the right order so that a leveraged carry
/// position is built or unwound with one signature.
/// @dev The router keeps no position and no tokens. Positions live in MarketEngine
/// under the user's own address, and the router acts on them through the operator
/// permission the user gives it once. A faulty router can be replaced by deploying a
/// new one: nothing has to be migrated.
///
/// Instead of looping (borrow, swap, supply, borrow again) the router reaches the same
/// position in one round with a flash loan from the engine: one swap, lower fees.
/// If any step fails the whole transaction reverts, nobody is left with half a position.
contract CarryRouter is ICarryRouter, IFlashReceiver {
    using MathLib for uint256;
    using SharesLib for uint256;
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = MathLib.WAD;

    uint256 private constant IDLE = 1;
    uint256 private constant OPENING = 2;
    uint256 private constant CLOSING = 3;

    IMarketEngine public immutable engine;
    ISwapPool public immutable swapPool;
    IPriceModule public immutable priceModule;
    IWUSDC public immutable wusdc;

    /// @dev Reentrancy lock, and the proof for onFlash that the router started the flash.
    uint256 private _phase = IDLE;

    constructor(IMarketEngine engine_, ISwapPool swapPool_, IPriceModule priceModule_, IWUSDC wusdc_) {
        if (
            address(engine_) == address(0) || address(swapPool_) == address(0) || address(priceModule_) == address(0)
                || address(wusdc_) == address(0)
        ) revert Errors.ZeroAddress();
        engine = engine_;
        swapPool = swapPool_;
        priceModule = priceModule_;
        wusdc = wusdc_;
    }

    modifier lock(uint256 next) {
        if (_phase != IDLE) revert Errors.Reentrancy();
        _phase = next;
        _;
        _phase = IDLE;
    }

    /// @dev Native USDC only arrives here when WUSDC is unwrapped.
    receive() external payable {
        if (msg.sender != address(wusdc)) revert Errors.NotAuthorized();
    }

    // =========================================================================
    // Open
    // =========================================================================

    /// @inheritdoc ICarryRouter
    /// @dev Call order:
    ///   1. native USDC arrives as msg.value
    ///   2. PriceModule.update
    ///   3. WUSDC.deposit
    ///   4. MarketEngine.flash(debt, borrowAmount)
    ///   5.   onFlash
    ///   6.   debt token to WUSDC, unless the debt token is WUSDC
    ///   7.   all WUSDC to the rate token, minCollateralOut enforced by the pool
    ///   8.   supplyCollateral on behalf of the user
    ///   9.   borrow on behalf of the user, to the router
    ///  10. the engine pulls the flash loan back
    ///  11. anything left on the router goes to the user
    function open(OpenParams calldata p) external payable lock(OPENING) returns (uint256 collateralOut) {
        if (block.timestamp > p.deadline) revert Errors.Expired();
        if (msg.value == 0) revert Errors.ZeroAmount();
        MarketConfig memory c = _market(p.marketId);
        if (p.priceUpdate.length != 0) priceModule.update(p.priceUpdate);

        uint256 collateralBefore = engine.position(p.marketId, msg.sender).collateral;
        wusdc.deposit{value: msg.value}();

        if (p.borrowAmount == 0) {
            _buyAndSupply(p.marketId, c.collateral, msg.sender, p.minCollateralOut);
        } else {
            engine.flash(c.debt, p.borrowAmount, abi.encode(msg.sender, p.marketId, c.collateral, p.minCollateralOut));
        }

        collateralOut = engine.position(p.marketId, msg.sender).collateral - collateralBefore;
        _sweep(c.collateral, c.debt, msg.sender);
        emit Events.PositionOpened(msg.sender, p.marketId, msg.value, p.borrowAmount, collateralOut);
    }

    function _onOpen(address debt, uint256 borrowAmount, bytes calldata data) internal {
        (address user, bytes32 id, address collateral, uint256 minCollateralOut) =
            abi.decode(data, (address, bytes32, address, uint256));

        if (debt != address(wusdc)) {
            _approve(debt, address(swapPool), borrowAmount);
            swapPool.swapExactIn(swapPool.poolId(debt, address(wusdc)), debt, borrowAmount, 0, address(this));
        }
        _buyAndSupply(id, collateral, user, minCollateralOut);
        engine.borrow(id, borrowAmount, user, address(this));
    }

    /// @dev Turns every WUSDC the router holds into the rate token and posts it as collateral.
    function _buyAndSupply(bytes32 id, address collateral, address user, uint256 minCollateralOut) internal {
        uint256 quoteIn = wusdc.balanceOf(address(this));
        _approve(address(wusdc), address(swapPool), quoteIn);
        uint256 out = swapPool.swapExactIn(
            swapPool.poolId(collateral, address(wusdc)), address(wusdc), quoteIn, minCollateralOut, address(this)
        );
        _approve(collateral, address(engine), out);
        engine.supplyCollateral(id, out, user);
    }

    // =========================================================================
    // Close
    // =========================================================================

    /// @inheritdoc ICarryRouter
    /// @dev Call order:
    ///   1. PriceModule.update, MarketEngine.accrue
    ///   2. MarketEngine.flash(debt, amount owed for repayShares)
    ///   3.   repay on behalf of the user
    ///   4.   withdrawCollateral to the router
    ///   5.   rate token to WUSDC
    ///   6.   WUSDC to the debt token for exactly the flash amount, unless the debt token is WUSDC
    ///   7. the engine pulls the flash loan back
    ///   8. the remaining WUSDC is unwrapped and sent to the user, minUsdcOut enforced
    /// A partial close must leave the position inside the market's LTV, the engine checks it.
    function close(CloseParams calldata p) external lock(CLOSING) returns (uint256 usdcOut) {
        if (block.timestamp > p.deadline) revert Errors.Expired();
        MarketConfig memory c = _market(p.marketId);
        if (p.priceUpdate.length != 0) priceModule.update(p.priceUpdate);
        // After this the share price below is the one repay will use.
        engine.accrue(p.marketId);

        Position memory pos = engine.position(p.marketId, msg.sender);
        uint256 shares = MathLib.min(p.repayShares, pos.borrowShares);
        uint256 collateralIn = p.collateralIn == type(uint256).max ? pos.collateral : p.collateralIn;
        if (shares == 0 && collateralIn == 0) revert Errors.ZeroAmount();

        uint256 repaid;
        if (shares != 0) {
            MarketState memory s = engine.state(p.marketId);
            repaid = shares.toAssetsUp(s.totalBorrowAssets, s.totalBorrowShares);
            engine.flash(c.debt, repaid, abi.encode(msg.sender, p.marketId, c.collateral, shares, collateralIn));
        } else {
            _withdrawAndSell(p.marketId, c.collateral, msg.sender, collateralIn);
        }

        usdcOut = wusdc.balanceOf(address(this));
        if (usdcOut < p.minUsdcOut) revert Errors.Slippage();
        if (usdcOut != 0) {
            wusdc.withdraw(usdcOut);
            (bool ok,) = msg.sender.call{value: usdcOut}("");
            if (!ok) revert Errors.NativeTransferFailed();
        }
        _sweep(c.collateral, c.debt, msg.sender);
        emit Events.PositionClosed(msg.sender, p.marketId, repaid, collateralIn, usdcOut);
    }

    function _onClose(address debt, uint256 owed, bytes calldata data) internal {
        (address user, bytes32 id, address collateral, uint256 shares, uint256 collateralIn) =
            abi.decode(data, (address, bytes32, address, uint256, uint256));

        _approve(debt, address(engine), owed);
        engine.repay(id, shares, user);
        if (collateralIn != 0) _withdrawAndSell(id, collateral, user, collateralIn);

        if (debt != address(wusdc)) {
            bytes32 pool = swapPool.poolId(debt, address(wusdc));
            uint256 quoteIn = swapPool.quoteExactOut(pool, debt, owed);
            _approve(address(wusdc), address(swapPool), quoteIn);
            swapPool.swapExactIn(pool, address(wusdc), quoteIn, owed, address(this));
        }
    }

    function _withdrawAndSell(bytes32 id, address collateral, address user, uint256 collateralIn) internal {
        engine.withdrawCollateral(id, collateralIn, user, address(this));
        _approve(collateral, address(swapPool), collateralIn);
        swapPool.swapExactIn(swapPool.poolId(collateral, address(wusdc)), collateral, collateralIn, 0, address(this));
    }

    // =========================================================================
    // Flash callback
    // =========================================================================

    /// @inheritdoc IFlashReceiver
    /// @dev Only the engine may call, and only inside an open or close this router
    /// started. The engine calls back whoever asked for the flash, so nobody else can
    /// point a flash at the router.
    function onFlash(address token, uint256 amount, bytes calldata data) external {
        uint256 current = _phase;
        if (msg.sender != address(engine) || current == IDLE) revert Errors.NotAuthorized();
        if (current == OPENING) {
            _onOpen(token, amount, data);
        } else {
            _onClose(token, amount, data);
        }
        // the engine pulls the loan back right after this returns
        _approve(token, address(engine), amount);
    }

    // =========================================================================
    // Preview
    // =========================================================================

    /// @inheritdoc ICarryRouter
    /// @dev liqPrice = debtValue / (collateralOut x lltv). For a debt token other than
    /// WUSDC it assumes the debt token keeps its current dollar price.
    function previewOpen(bytes32 marketId, uint256 equity, uint256 borrowAmount)
        external
        view
        returns (Preview memory pv)
    {
        MarketConfig memory c = _market(marketId);
        address quoteToken = address(wusdc);

        uint256 quoteIn = equity;
        if (borrowAmount != 0) {
            quoteIn += c.debt == quoteToken
                ? borrowAmount
                : swapPool.quote(swapPool.poolId(c.debt, quoteToken), c.debt, borrowAmount);
        }
        pv.collateralOut = swapPool.quote(swapPool.poolId(c.collateral, quoteToken), quoteToken, quoteIn);

        (uint256 priceCollateral,) = priceModule.getPrice(c.collateral);
        (uint256 priceDebt,) = priceModule.getPrice(c.debt);
        pv.collateralValue = pv.collateralOut.mulDivDown(priceCollateral, WAD);
        pv.debtValue = borrowAmount.mulDivUp(priceDebt, WAD);
        if (pv.collateralValue > pv.debtValue) {
            pv.leverage = pv.collateralValue.mulDivDown(WAD, pv.collateralValue - pv.debtValue);
        }
        pv.healthFactor =
            pv.debtValue == 0 ? type(uint256).max : pv.collateralValue.mulDivDown(c.lltv, pv.debtValue);
        if (pv.debtValue != 0 && pv.collateralOut != 0) {
            pv.liqPrice = (pv.debtValue * WAD).mulDivUp(WAD, pv.collateralOut * c.lltv);
        }
    }

    // =========================================================================
    // Internals
    // =========================================================================

    function _market(bytes32 id) internal view returns (MarketConfig memory c) {
        c = engine.config(id);
        if (c.collateral == address(0)) revert Errors.MarketNotFound(id);
    }

    /// @dev The engine and the pool are fixed at deployment and the router holds
    /// nothing between transactions, so an unlimited allowance to them is safe.
    function _approve(address token, address spender, uint256 amount) internal {
        if (IERC20(token).allowance(address(this), spender) < amount) {
            IERC20(token).forceApprove(spender, type(uint256).max);
        }
    }

    /// @dev Leaves the router empty. Exact-output swaps can overshoot by a few wei, and
    /// anyone can send tokens here. Reverting on a leftover would let a one wei
    /// donation block every user, so leftovers go to the caller instead.
    function _sweep(address collateral, address debt, address to) internal {
        _sweepToken(collateral, to);
        _sweepToken(debt, to);
        if (debt != address(wusdc)) _sweepToken(address(wusdc), to);
    }

    function _sweepToken(address token, address to) internal {
        uint256 balance = IERC20(token).balanceOf(address(this));
        if (balance != 0) IERC20(token).safeTransfer(to, balance);
    }
}
