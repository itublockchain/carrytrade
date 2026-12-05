// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IPriceModule} from "./IPriceModule.sol";

/// @notice Parameters of one isolated market. Ratios are 1e18 scaled.
struct MarketConfig {
    address collateral; // rate token
    address debt; // funding unit
    address rateModel;
    uint64 ltv; // 0.65e18, ceiling for new debt
    uint64 lltv; // 0.72e18, liquidation threshold
    uint64 liqBonus; // 0.08e18
    uint64 closeFactor; // 0.50e18
    uint64 weekendHaircut; // 0.10e18, taken off ltv while the FX feed is off-hours
    uint16 protocolFeeBps; // 1000
    uint128 borrowCap;
    bool permissioned;
    bool paused;
}

/// @notice Totals of one market. Changes on every operation.
struct MarketState {
    uint128 totalSupplyAssets; // owed to lenders, accrued interest included
    uint128 totalSupplyShares;
    uint128 totalBorrowAssets; // owed by borrowers, accrued interest included
    uint128 totalBorrowShares;
    uint128 totalCollateral;
    uint40 lastAccrual;
}

/// @notice One address in one market.
struct Position {
    uint128 supplyShares;
    uint128 borrowShares;
    uint128 collateral;
}

interface IFlashReceiver {
    function onFlash(address token, uint256 amount, bytes calldata data) external;
}

/// @notice Holds collateral, debt, interest and liquidation of every market.
/// @dev withdraw and repay take shares. supply, borrow and liquidate take assets.
/// Whatever is derived from the input is rounded in favour of the protocol.
interface IMarketEngine {
    // ---- administration

    function createMarket(MarketConfig calldata cfg) external returns (bytes32 id);

    function setRiskParams(bytes32 id, uint64 ltv, uint64 lltv, uint64 liqBonus, uint128 borrowCap) external;

    /// @notice A pause only closes borrow. repay, supplyCollateral, withdraw and
    /// liquidate cannot be closed by anyone.
    function setPaused(bytes32 id, bool paused) external;

    function setFeeRecipient(address newFeeRecipient) external;

    /// @notice Connects the guarantee layer. With the zero address the engine behaves as
    /// in the demo: no insurance share, bad debt goes straight to the lenders.
    function setGuaranteeVault(address vault) external;

    // ---- interest

    function accrue(bytes32 id) external;

    // ---- lenders

    function supply(bytes32 id, uint256 assets, address onBehalf) external returns (uint256 shares);

    function withdraw(bytes32 id, uint256 shares, address onBehalf, address receiver) external returns (uint256 assets);

    // ---- borrowers

    function supplyCollateral(bytes32 id, uint256 amount, address onBehalf) external;

    function withdrawCollateral(bytes32 id, uint256 amount, address onBehalf, address receiver) external;

    function borrow(bytes32 id, uint256 assets, address onBehalf, address receiver) external returns (uint256 shares);

    /// @param shares Borrow shares to clear. Capped at the position, so type(uint256).max repays everything.
    function repay(bytes32 id, uint256 shares, address onBehalf) external returns (uint256 assets);

    // ---- liquidation

    /// @param repayAssets Debt the liquidator offers to repay. Capped by the close factor.
    /// @param priceUpdate Signed price payload for PriceModule. May be empty if the stored price is fresh.
    function liquidate(bytes32 id, address borrower, uint256 repayAssets, bytes calldata priceUpdate)
        external
        returns (uint256 seized, uint256 repaid);

    // ---- flash and operators

    /// @notice Lends any token the engine holds for the duration of the call. No fee.
    function flash(address token, uint256 amount, bytes calldata data) external;

    function setOperator(address operator, bool approved) external;

    // ---- views

    /// @return collateralValue x lltv / debtValue, 1e18 scaled. type(uint256).max without debt.
    function healthFactor(bytes32 id, address user) external view returns (uint256);

    /// @notice Debt of a user in debt token units, interest up to this block included.
    function borrowBalance(bytes32 id, address user) external view returns (uint256);

    /// @notice Claim of a lender in debt token units, interest up to this block included.
    function supplyBalance(bytes32 id, address user) external view returns (uint256);

    function config(bytes32 id) external view returns (MarketConfig memory);

    function state(bytes32 id) external view returns (MarketState memory);

    function position(bytes32 id, address user) external view returns (Position memory);

    function isOperator(address owner, address operator) external view returns (bool);

    /// @notice keccak256(abi.encode(collateral, debt)). One market per pair.
    function marketId(address collateral, address debt) external pure returns (bytes32);

    function allMarkets() external view returns (bytes32[] memory);

    function feeRecipient() external view returns (address);

    function guaranteeVault() external view returns (address);

    function priceModule() external view returns (IPriceModule);
}
