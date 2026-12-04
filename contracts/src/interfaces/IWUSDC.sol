// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Wrapped native USDC. Same surface as the wrapped native token in the ICTT
/// repository, so either implementation can be deployed.
interface IWUSDC is IERC20 {
    event Deposit(address indexed sender, uint256 amount);
    event Withdrawal(address indexed sender, uint256 amount);

    function deposit() external payable;

    function withdraw(uint256 amount) external;
}
