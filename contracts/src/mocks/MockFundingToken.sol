// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {MockToken} from "./MockToken.sol";

/// @title MockFundingToken
/// @notice Sample funding unit, the yen stablecoin of the demo. Has no NAV feed, its
/// price is the FX rate alone.
contract MockFundingToken is MockToken {
    constructor(string memory name_, string memory symbol_) MockToken(name_, symbol_) {}
}
