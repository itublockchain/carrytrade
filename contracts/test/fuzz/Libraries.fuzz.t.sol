// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {MathLib} from "../../src/libraries/MathLib.sol";
import {SharesLib} from "../../src/libraries/SharesLib.sol";

/// @notice Rounding rules of the two math libraries. Every rounding has to favour the protocol.
contract LibrariesFuzzTest is Test {
    function testFuzz_mulDivUp_isDownOrOneAbove(uint128 x, uint128 y, uint128 d) public pure {
        vm.assume(d != 0);
        uint256 down = MathLib.mulDivDown(x, y, d);
        uint256 up = MathLib.mulDivUp(x, y, d);
        assertTrue(up == down || up == down + 1);
        assertEq(up == down, mulmod(x, y, d) == 0);
    }

    function testFuzz_zeroFloorSub(uint256 a, uint256 b) public pure {
        assertEq(MathLib.zeroFloorSub(a, b), a > b ? a - b : 0);
        assertEq(MathLib.min(a, b), a < b ? a : b);
    }

    /// Supplying and withdrawing right away never returns more than was put in.
    function testFuzz_supplyWithdraw_neverCreatesValue(uint256 assets, uint256 totalAssets, uint256 totalShares)
        public
        pure
    {
        assets = bound(assets, 1, 1e30);
        totalAssets = bound(totalAssets, 0, 1e30);
        // up to a billion times the ratio a fresh pool starts with
        totalShares = bound(totalShares, 0, (totalAssets + 1) * 1e15);

        uint256 minted = SharesLib.toSharesDown(assets, totalAssets, totalShares);
        uint256 back = SharesLib.toAssetsDown(minted, totalAssets + assets, totalShares + minted);
        assertLe(back, assets);
    }

    /// Borrowing and repaying right away never repays less than was taken.
    function testFuzz_borrowRepay_neverDestroysDebt(uint256 assets, uint256 totalAssets, uint256 totalShares)
        public
        pure
    {
        assets = bound(assets, 1, 1e30);
        totalAssets = bound(totalAssets, 0, 1e30);
        // up to a billion times the ratio a fresh pool starts with
        totalShares = bound(totalShares, 0, (totalAssets + 1) * 1e15);

        uint256 debtShares = SharesLib.toSharesUp(assets, totalAssets, totalShares);
        uint256 owed = SharesLib.toAssetsUp(debtShares, totalAssets + assets, totalShares + debtShares);
        assertGe(owed, assets);
    }

    function testFuzz_shares_upIsNeverBelowDown(uint256 amount, uint256 totalAssets, uint256 totalShares) public pure {
        amount = bound(amount, 0, 1e30);
        totalAssets = bound(totalAssets, 0, 1e30);
        // up to a billion times the ratio a fresh pool starts with
        totalShares = bound(totalShares, 0, (totalAssets + 1) * 1e15);
        assertGe(
            SharesLib.toSharesUp(amount, totalAssets, totalShares),
            SharesLib.toSharesDown(amount, totalAssets, totalShares)
        );
        assertGe(
            SharesLib.toAssetsUp(amount, totalAssets, totalShares),
            SharesLib.toAssetsDown(amount, totalAssets, totalShares)
        );
    }

    /// The reason for the virtual shares: the first depositor cannot inflate the share
    /// price and swallow the next deposit through rounding.
    function testFuzz_firstDepositorCannotStealByDonating(uint256 donation, uint256 victim) public pure {
        donation = bound(donation, 1, 1e27);
        victim = bound(victim, 1e12, 1e27);

        // attacker supplies one wei, then the pool's assets grow by `donation`
        uint256 attackerShares = SharesLib.toSharesDown(1, 0, 0);
        uint256 totalAssets = 1 + donation;
        uint256 victimShares = SharesLib.toSharesDown(victim, totalAssets, attackerShares);
        uint256 attackerClaim =
            SharesLib.toAssetsDown(attackerShares, totalAssets + victim, attackerShares + victimShares);

        // the attacker cannot end up with more than was put in
        assertLe(attackerClaim, 1 + donation);
    }
}
