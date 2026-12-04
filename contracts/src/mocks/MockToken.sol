// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import {IRegistry} from "../interfaces/IRegistry.sol";

/// @title MockToken
/// @notice Sample token for the demo. Minting stays with the deployer and goes through
/// Registry.consume, the same door every real mint path will use, so the mint cap and
/// the daily inflow limit are live in the demo too.
/// @dev 18 decimals. The token holds the MINTER role in the Registry.
abstract contract MockToken is ERC20, Ownable {
    IRegistry public registry;

    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) Ownable(msg.sender) {}

    /// @notice Connects the token to the Registry. Until then mints are not limited.
    function setRegistry(IRegistry registry_) external onlyOwner {
        registry = registry_;
    }

    function mint(address to, uint256 amount) external onlyOwner {
        if (address(registry) != address(0)) registry.consume(address(this), amount);
        _mint(to, amount);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
        if (address(registry) != address(0)) registry.release(address(this), amount);
    }
}
