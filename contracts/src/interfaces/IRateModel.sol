// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @notice Kinked interest curve. All fields are 1e18 scaled.
struct Curve {
    uint64 base; // rate at zero utilization, 0.02e18
    uint64 slope1; // slope below the kink, 0.075e18
    uint64 kink; // target utilization, 0.80e18
    uint64 slope2; // slope above the kink, 1.6e18
}

interface IRateModel {
    /// @param utilization totalBorrowAssets / totalSupplyAssets, 1e18 scaled.
    /// @return annualRate Annual borrow rate, 1e18 scaled.
    function borrowRate(uint256 utilization) external view returns (uint256 annualRate);
}
