// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import {IWUSDC} from "../interfaces/IWUSDC.sol";
import {Errors} from "../libraries/Errors.sol";

/// @title WUSDC
/// @notice Wrapped native USDC. The gas token of the chain is the native coin, not an
/// ERC-20, so contracts cannot pull it with transferFrom. Users send and receive
/// native USDC, only WUSDC moves between the contracts. CarryRouter wraps and unwraps.
/// @dev Same surface as the wrapped native token of the ICTT repository. Native USDC
/// has 18 decimals on the L1, so does this token.
contract WUSDC is ERC20, IWUSDC {
    constructor() ERC20("Wrapped USDC", "WUSDC") {}

    receive() external payable {
        deposit();
    }

    /// @inheritdoc IWUSDC
    function deposit() public payable {
        _mint(msg.sender, msg.value);
        emit Deposit(msg.sender, msg.value);
    }

    /// @inheritdoc IWUSDC
    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        emit Withdrawal(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert Errors.NativeTransferFailed();
    }
}
