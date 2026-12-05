// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {FxSource} from "../interfaces/IPriceModule.sol";

/// @title Events
/// @notice Every event of the protocol. They are the indexer's only data source:
/// position history, market statistics and the carry league are built from them.
library Events {
    // ---- MarketEngine
    event MarketCreated(bytes32 indexed id, address indexed collateral, address indexed debt);
    event Supply(bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 assets, uint256 shares);
    event Withdraw(
        bytes32 indexed id,
        address indexed caller,
        address indexed onBehalf,
        address receiver,
        uint256 assets,
        uint256 shares
    );
    event SupplyCollateral(bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 amount);
    event WithdrawCollateral(
        bytes32 indexed id, address indexed caller, address indexed onBehalf, address receiver, uint256 amount
    );
    event Borrow(
        bytes32 indexed id,
        address indexed caller,
        address indexed onBehalf,
        address receiver,
        uint256 assets,
        uint256 shares
    );
    event Repay(bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 assets, uint256 shares);
    event Liquidate(
        bytes32 indexed id, address indexed liquidator, address indexed borrower, uint256 repaid, uint256 seized
    );
    event BadDebt(bytes32 indexed id, address indexed borrower, uint256 amount);
    event Accrue(bytes32 indexed id, uint256 rate, uint256 interest, uint256 feeShares);
    event RiskParamsSet(bytes32 indexed id, uint64 ltv, uint64 lltv, uint64 liqBonus, uint128 borrowCap);
    event OperatorSet(address indexed owner, address indexed operator, bool approved);
    event MarketPausedSet(bytes32 indexed id, bool paused);
    event FeeRecipientSet(address indexed feeRecipient);
    event Flash(address indexed caller, address indexed token, uint256 amount);
    event GuaranteeVaultSet(address indexed vault);
    /// @dev Bad debt the insurance fund paid. BadDebt carries only what reached the lenders.
    event BadDebtCovered(bytes32 indexed id, address indexed borrower, uint256 amount);

    // ---- PriceModule
    event PriceUpdated(bytes32 indexed feedId, uint128 value, uint40 timestamp, FxSource source);
    event FeedsSet(address indexed token, bytes32 navFeedId, bytes32 fxFeedId);
    event SignerSet(address indexed signer, bool allowed);

    // ---- Registry
    event AssetRegistered(address indexed token, bytes3 currency, address issuer);
    event CapsSet(address indexed token, uint128 mintCap, uint128 dailyInflowCap);
    event AssetPausedSet(address indexed token, bool paused);

    // ---- SwapPool
    event Swap(bytes32 indexed poolId, address indexed tokenIn, uint256 amountIn, uint256 amountOut, address to);
    event PoolCreated(
        bytes32 indexed poolId, address indexed base, address indexed quote, uint16 feeBps, uint16 offHoursFeeBps
    );
    event LiquidityAdded(bytes32 indexed poolId, uint256 baseIn, uint256 quoteIn);
    event LiquidityRemoved(bytes32 indexed poolId, uint256 baseOut, uint256 quoteOut);
    event PoolPausedSet(bytes32 indexed poolId, bool paused);

    // ---- GuaranteeVault
    event BondDeposited(address indexed issuer, uint256 amount);
    event BondExitRequested(address indexed issuer, uint256 availableAt);
    event BondExitCancelled(address indexed issuer);
    event BondWithdrawn(address indexed issuer, address receiver, uint256 amount);
    event BondRequiredSet(address indexed issuer, uint128 required);
    event InsuranceFunded(address indexed token, address indexed from, uint256 amount);
    event InsurancePaid(bytes32 indexed marketId, address indexed token, uint256 amount);
    event ClaimRaised(uint256 indexed id, address indexed issuer, address asset, uint128 amount);
    event ClaimDisputed(uint256 indexed id);
    event ClaimResolved(uint256 indexed id, bool upheld);
    event ClaimExecuted(uint256 indexed id, address indexed issuer, uint256 cut);

    // ---- Gateway
    event RouteSet(address indexed token, address tokenRemote, bytes32 homeChainId, address tokenHome, bool active);
    event Admitted(address indexed token, address indexed owner, uint256 amount);
    event Quarantined(uint256 indexed pendingId, address indexed token, address indexed owner, uint256 amount);
    event BridgedBack(uint256 indexed pendingId, address indexed token, address indexed owner, uint256 amount);
    event Exited(address indexed token, address indexed from, address recipient, uint256 amount);
    event Reconciled(address indexed token, uint256 released);

    // ---- IndexVault
    event ComponentAdded(address indexed token, bytes32 poolId);
    event WeightsProposed(uint16[] targetBps, uint40 effectiveAt);
    event WeightsApplied(uint16[] targetBps);
    event WeightsCancelled();
    event Rebalanced(uint256 totalAssets);
    event ManagementFeeAccrued(uint256 feeShares);

    // ---- CarryRouter
    event PositionOpened(
        address indexed user, bytes32 indexed marketId, uint256 equity, uint256 borrowAmount, uint256 collateralOut
    );
    event PositionClosed(
        address indexed user, bytes32 indexed marketId, uint256 repaid, uint256 collateralIn, uint256 usdcOut
    );
}
