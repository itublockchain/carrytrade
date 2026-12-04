// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Curve, IRateModel} from "./interfaces/IRateModel.sol";
import {Errors} from "./libraries/Errors.sol";
import {MathLib} from "./libraries/MathLib.sol";

/// @title RateModel
/// @notice Turns a utilization into an annual borrow rate. Stateless apart from the
/// curve it was deployed with. Each market points at the RateModel holding its curve,
/// so a yen market and a dollar market can price differently without touching the engine.
/// @dev Mirrored in packages/math/src/rate.ts.
contract RateModel is IRateModel {
    using MathLib for uint256;

    uint256 internal constant WAD = MathLib.WAD;

    uint64 public immutable base;
    uint64 public immutable slope1;
    uint64 public immutable kink;
    uint64 public immutable slope2;

    constructor(Curve memory c) {
        if (c.kink > WAD) revert Errors.InvalidParams();
        base = c.base;
        slope1 = c.slope1;
        kink = c.kink;
        slope2 = c.slope2;
    }

    function curve() external view returns (Curve memory) {
        return Curve({base: base, slope1: slope1, kink: kink, slope2: slope2});
    }

    /// @inheritdoc IRateModel
    /// @dev util <= kink: base + slope1 x util
    ///      util >  kink: base + slope1 x kink + slope2 x (util - kink)
    function borrowRate(uint256 utilization) external view returns (uint256 annualRate) {
        if (utilization > WAD) utilization = WAD;
        if (utilization <= kink) {
            return base + uint256(slope1).mulDivDown(utilization, WAD);
        }
        return base + uint256(slope1).mulDivDown(kink, WAD) + uint256(slope2).mulDivDown(utilization - kink, WAD);
    }
}
