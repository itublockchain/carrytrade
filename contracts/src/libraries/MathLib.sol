// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @title MathLib
/// @notice Fixed point helpers. Every division in the protocol goes through
/// mulDivDown or mulDivUp so the rounding direction is explicit at the call site.
/// @dev Mirrored in packages/math/src/mulDiv.ts.
library MathLib {
    uint256 internal constant WAD = 1e18;

    /// @dev floor(x * y / d). Reverts on overflow and on d == 0.
    function mulDivDown(uint256 x, uint256 y, uint256 d) internal pure returns (uint256) {
        return (x * y) / d;
    }

    /// @dev ceil(x * y / d). Reverts on overflow and on d == 0.
    function mulDivUp(uint256 x, uint256 y, uint256 d) internal pure returns (uint256) {
        return (x * y + (d - 1)) / d;
    }

    function min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    /// @dev max(0, a - b)
    function zeroFloorSub(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? a - b : 0;
    }
}
