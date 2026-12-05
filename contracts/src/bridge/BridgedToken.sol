// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import {Errors} from "../libraries/Errors.sol";

/// @title BridgedToken
/// @notice The copy on the L1 of a token locked on another chain. Every unit here stands
/// for one share in the lock there. Only the portal that deployed it mints and burns.
contract BridgedToken is ERC20 {
    address public immutable portal;

    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {
        portal = msg.sender;
    }

    modifier onlyPortal() {
        if (msg.sender != portal) revert Errors.NotAuthorized();
        _;
    }

    function mint(address to, uint256 amount) external onlyPortal {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external onlyPortal {
        _burn(from, amount);
    }
}
