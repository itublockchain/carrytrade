// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

struct OpenParams {
    bytes32 marketId;
    uint256 borrowAmount; // in funding units, 0 for an unlevered position
    uint256 minCollateralOut;
    uint40 deadline;
    bytes priceUpdate;
}

struct CloseParams {
    bytes32 marketId;
    uint256 repayShares; // type(uint256).max repays the whole debt
    uint256 collateralIn; // collateral to sell, type(uint256).max sells all of it
    uint256 minUsdcOut;
    uint40 deadline;
    bytes priceUpdate;
}

struct Preview {
    uint256 collateralOut;
    uint256 collateralValue;
    uint256 debtValue;
    uint256 leverage;
    uint256 healthFactor;
    uint256 liqPrice; // liquidation starts if the collateral token falls to this dollar price
}

/// @notice The only contract a user talks to. Builds and unwinds a carry position in
/// one transaction. Holds no state and no tokens between transactions.
interface ICarryRouter {
    /// @notice The user's own money comes in as msg.value in native USDC.
    /// @dev The caller must have called MarketEngine.setOperator(router, true) once.
    function open(OpenParams calldata p) external payable returns (uint256 collateralOut);

    /// @notice Repays debt, sells collateral and sends what is left as native USDC.
    function close(CloseParams calldata p) external returns (uint256 usdcOut);

    /// @notice What open would produce at the prices currently stored on chain.
    function previewOpen(bytes32 marketId, uint256 equity, uint256 borrowAmount)
        external
        view
        returns (Preview memory);
}
