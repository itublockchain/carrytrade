// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {IWUSDC} from "../../src/interfaces/IWUSDC.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {WUSDC} from "../../src/tokens/WUSDC.sol";

/// Holds WUSDC but refuses native USDC.
contract NoReceive {
    function unwrap(WUSDC token, uint256 amount) external {
        token.withdraw(amount);
    }
}

contract WUSDCTest is Test {
    WUSDC internal wusdc;
    address internal alice = makeAddr("alice");

    function setUp() public {
        wusdc = new WUSDC();
        vm.deal(alice, 100e18);
    }

    function test_metadata() public view {
        assertEq(wusdc.name(), "Wrapped USDC");
        assertEq(wusdc.symbol(), "WUSDC");
        // native USDC has 18 decimals on the L1, 6 on the C-Chain
        assertEq(wusdc.decimals(), 18);
    }

    function test_deposit() public {
        vm.expectEmit(address(wusdc));
        emit IWUSDC.Deposit(alice, 40e18);
        vm.prank(alice);
        wusdc.deposit{value: 40e18}();

        assertEq(wusdc.balanceOf(alice), 40e18);
        assertEq(wusdc.totalSupply(), 40e18);
        assertEq(address(wusdc).balance, 40e18);
        assertEq(alice.balance, 60e18);
    }

    function test_plainTransferWraps() public {
        vm.prank(alice);
        (bool ok,) = address(wusdc).call{value: 25e18}("");
        assertTrue(ok);
        assertEq(wusdc.balanceOf(alice), 25e18);
    }

    function test_withdraw() public {
        vm.startPrank(alice);
        wusdc.deposit{value: 40e18}();
        vm.expectEmit(address(wusdc));
        emit IWUSDC.Withdrawal(alice, 15e18);
        wusdc.withdraw(15e18);
        vm.stopPrank();

        assertEq(wusdc.balanceOf(alice), 25e18);
        assertEq(alice.balance, 75e18);
        assertEq(address(wusdc).balance, wusdc.totalSupply());
    }

    function test_withdraw_moreThanBalance() public {
        vm.startPrank(alice);
        wusdc.deposit{value: 1e18}();
        vm.expectRevert();
        wusdc.withdraw(1e18 + 1);
        vm.stopPrank();
    }

    function test_withdraw_toAContractThatRefusesNativeUsdc() public {
        NoReceive holder = new NoReceive();
        vm.prank(alice);
        wusdc.deposit{value: 5e18}();
        vm.prank(alice);
        wusdc.transfer(address(holder), 5e18);

        vm.expectRevert(Errors.NativeTransferFailed.selector);
        holder.unwrap(wusdc, 5e18);
    }

    /// One WUSDC is always backed by one native USDC.
    function testFuzz_backing(uint96 deposited, uint96 withdrawn) public {
        vm.assume(withdrawn <= deposited);
        vm.deal(alice, deposited);
        vm.startPrank(alice);
        wusdc.deposit{value: deposited}();
        wusdc.withdraw(withdrawn);
        vm.stopPrank();
        assertEq(address(wusdc).balance, wusdc.totalSupply());
        assertEq(wusdc.balanceOf(alice), uint256(deposited) - withdrawn);
    }
}
