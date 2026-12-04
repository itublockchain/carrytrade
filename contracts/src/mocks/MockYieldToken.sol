// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {MockToken} from "./MockToken.sol";

/// @title MockYieldToken
/// @notice Sample rate token. The number of tokens stays constant and the unit value
/// grows, which is the only form MarketEngine accepts. The growth is not in the token:
/// it is the NAV feed in PriceModule, set by hand in the demo.
contract MockYieldToken is MockToken {
    constructor(string memory name_, string memory symbol_) MockToken(name_, symbol_) {}
}
