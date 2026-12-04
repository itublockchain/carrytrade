// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @notice Allow list of a permissioned token, managed by its issuer. Only the fact
/// that an address is approved is written on chain, never identity data.
interface IAccessList {
    function setAllowed(address user, bool allowed) external;

    function isAllowed(address user) external view returns (bool);
}
