// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @title Errors
/// @notice Every custom error of the protocol. The interface maps each of these to a
/// sentence the user can act on.
library Errors {
    // ---- shared
    error ZeroAmount();
    error ZeroAddress();
    error NotAuthorized();
    error InvalidParams();

    // ---- MarketEngine
    error MarketNotFound(bytes32 id);
    error MarketExists(bytes32 id);
    error MarketPaused(bytes32 id);
    error InvalidRiskParams();
    error InsufficientLiquidity();
    error BorrowCapExceeded();
    /// @dev The position would end outside the limit that applies to the operation.
    error Unhealthy();
    /// @dev A healthy position cannot be liquidated.
    error Healthy();
    error NotAllowed(address user);
    error FlashNotRepaid();

    // ---- PriceModule
    error StalePrice(address token);
    error InvalidSigner();
    error InvalidPayload();
    error FutureUpdate();
    error JumpTooLarge(bytes32 feedId);

    // ---- Registry
    error AssetNotListed(address token);
    error AssetExists(address token);
    error AssetPaused(address token);
    error InvalidDecimals(address token);
    error MintCapExceeded();
    error DailyInflowExceeded();

    // ---- SwapPool
    error PoolNotFound(bytes32 poolId);
    error PoolExists(bytes32 poolId);
    error PoolPaused(bytes32 poolId);
    error Slippage();

    // ---- GuaranteeVault
    /// @dev The bond is held by the requirement or by the exit delay.
    error BondLocked();
    error OpenClaims();
    error InvalidClaimStatus(uint256 id);
    error DisputeWindowOpen(uint256 id);
    error DisputeWindowClosed(uint256 id);

    // ---- IndexVault
    /// @dev The weights do not add up to 100% or one currency is above its ceiling.
    error InvalidWeights();
    error WeightsNotReady();
    error RebalanceNotDue();

    // ---- CarryRouter
    error Reentrancy();
    error Expired();
    error NativeTransferFailed();
}
