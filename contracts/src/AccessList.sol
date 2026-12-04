// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IAccessList} from "./interfaces/IAccessList.sol";
import {Errors} from "./libraries/Errors.sol";

/// @title AccessList
/// @notice Allow list of one permissioned token. The issuer runs identity checks off
/// chain and writes only the approval here. Not deployed in the demo, both sample
/// tokens are open.
contract AccessList is IAccessList {
    address public immutable issuer;
    mapping(address => bool) public isAllowed;

    event AllowedSet(address indexed user, bool allowed);

    constructor(address issuer_) {
        if (issuer_ == address(0)) revert Errors.ZeroAddress();
        issuer = issuer_;
    }

    /// @inheritdoc IAccessList
    function setAllowed(address user, bool allowed) external {
        if (msg.sender != issuer) revert Errors.NotAuthorized();
        isAllowed[user] = allowed;
        emit AllowedSet(user, allowed);
    }
}
