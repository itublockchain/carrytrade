// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @notice The two functions of an Aave V3 pool the wrapper uses.
interface IAavePool {
    /// @notice Supplies `amount` of `asset`. `onBehalfOf` receives the aTokens.
    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;

    /// @notice Burns aTokens of the caller and sends `amount` of `asset` to `to`.
    function withdraw(address asset, uint256 amount, address to) external returns (uint256);
}
