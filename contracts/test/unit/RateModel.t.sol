// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {RateModel} from "../../src/RateModel.sol";
import {Curve} from "../../src/interfaces/IRateModel.sol";
import {Errors} from "../../src/libraries/Errors.sol";

contract RateModelTest is Test {
    RateModel internal model;

    function setUp() public {
        model = new RateModel(Curve({base: 0.02e18, slope1: 0.075e18, kink: 0.8e18, slope2: 1.6e18}));
    }

    /// The interest table of the technical design, row by row.
    function test_borrowRate_table() public view {
        assertEq(model.borrowRate(0), 0.02e18, "0%: floor");
        assertEq(model.borrowRate(0.4e18), 0.05e18, "40%: pool is relaxed");
        assertEq(model.borrowRate(0.8e18), 0.08e18, "80%: target");
        assertEq(model.borrowRate(0.9e18), 0.24e18, "90%: pool is tight");
        assertEq(model.borrowRate(1e18), 0.4e18, "100%: nothing left to withdraw");
    }

    function test_borrowRate_clampsAboveFullUtilization() public view {
        assertEq(model.borrowRate(1e18 + 1), 0.4e18);
        assertEq(model.borrowRate(type(uint256).max), 0.4e18);
    }

    function test_borrowRate_isContinuousAtTheKink() public view {
        assertEq(model.borrowRate(0.8e18), 0.08e18);
        assertApproxEqAbs(model.borrowRate(0.8e18 + 1), 0.08e18, 2);
    }

    function test_curve_returnsWhatWasDeployed() public view {
        Curve memory c = model.curve();
        assertEq(c.base, 0.02e18);
        assertEq(c.slope1, 0.075e18);
        assertEq(c.kink, 0.8e18);
        assertEq(c.slope2, 1.6e18);
    }

    function test_constructor_rejectsKinkAboveOne() public {
        vm.expectRevert(Errors.InvalidParams.selector);
        new RateModel(Curve({base: 0, slope1: 0, kink: 1e18 + 1, slope2: 0}));
    }

    function testFuzz_borrowRate_neverDecreases(uint256 a, uint256 b) public view {
        a = bound(a, 0, 1e18);
        b = bound(b, a, 1e18);
        assertLe(model.borrowRate(a), model.borrowRate(b));
    }
}
