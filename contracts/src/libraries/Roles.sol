// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @title Roles
/// @notice Role identifiers. Registry holds the assignments for itself, MarketEngine
/// and SwapPool. PriceModule keeps its own because it depends on no other contract.
library Roles {
    /// @dev Grants roles, sets the fee recipient, lifts pauses. Held by the Safe.
    bytes32 internal constant OWNER = 0x00;
    /// @dev Opens markets and pools, sets risk parameters, caps and price feeds.
    bytes32 internal constant CURATOR = keccak256("CURATOR");
    /// @dev Can only switch a pause on. Cannot lift it and cannot change parameters.
    bytes32 internal constant GUARDIAN = keccak256("GUARDIAN");
    /// @dev May call Registry.consume and Registry.release. The sample tokens in the
    /// demo, the Gateway afterwards.
    bytes32 internal constant MINTER = keccak256("MINTER");
    /// @dev Watches the reserve proof of the issuers and may raise a claim against a bond.
    bytes32 internal constant AUDITOR = keccak256("AUDITOR");
}
