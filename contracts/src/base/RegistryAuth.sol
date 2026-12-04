// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IRegistry} from "../interfaces/IRegistry.sol";
import {Errors} from "../libraries/Errors.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title RegistryAuth
/// @notice Access control for contracts that take their roles from the Registry.
/// Roles are assigned in one place and handed over to the Safe in one place.
abstract contract RegistryAuth {
    IRegistry public immutable registry;

    constructor(IRegistry registry_) {
        if (address(registry_) == address(0)) revert Errors.ZeroAddress();
        registry = registry_;
    }

    modifier onlyRole(bytes32 role) {
        if (!registry.hasRole(role, msg.sender)) revert Errors.NotAuthorized();
        _;
    }

    /// @dev A guardian can only switch a pause on. Lifting it takes the owner.
    function _checkPauser(bool paused) internal view {
        if (registry.hasRole(Roles.OWNER, msg.sender)) return;
        if (paused && registry.hasRole(Roles.GUARDIAN, msg.sender)) return;
        revert Errors.NotAuthorized();
    }
}
