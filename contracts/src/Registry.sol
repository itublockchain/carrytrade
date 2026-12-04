// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IAccessList} from "./interfaces/IAccessList.sol";
import {Asset, IRegistry} from "./interfaces/IRegistry.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title Registry
/// @notice Identity card and limits of every token on the chain. A token that is not
/// registered here can have neither a market nor a pool. Also the single place where
/// roles are assigned for MarketEngine and SwapPool.
/// @dev Only standard tokens may be listed: 18 decimals, no fee on transfer, no balance
/// that changes by itself. The decimals are checked here, the rest is on the curator.
/// A rebasing token has to be wrapped into a value accruing vault before it is listed.
contract Registry is IRegistry, AccessControl {
    using SafeCast for uint256;

    mapping(address => Asset) internal _assets;
    address[] public assetList;

    constructor(address admin) {
        if (admin == address(0)) revert Errors.ZeroAddress();
        _grantRole(Roles.OWNER, admin);
    }

    // ---- curator

    /// @inheritdoc IRegistry
    function register(address token, Asset calldata a) external onlyRole(Roles.CURATOR) {
        if (token == address(0) || a.issuer == address(0)) revert Errors.ZeroAddress();
        if (_assets[token].issuer != address(0)) revert Errors.AssetExists(token);
        if (IERC20Metadata(token).decimals() != 18) revert Errors.InvalidDecimals(token);
        if (a.permissioned != (a.accessList != address(0))) revert Errors.InvalidParams();

        Asset storage s = _assets[token];
        s.issuer = a.issuer;
        s.currency = a.currency;
        s.model = a.model;
        s.isFunding = a.isFunding;
        s.permissioned = a.permissioned;
        s.paused = a.paused;
        s.mintCap = a.mintCap;
        s.dailyInflowCap = a.dailyInflowCap;
        s.accessList = a.accessList;
        assetList.push(token);

        emit Events.AssetRegistered(token, a.currency, a.issuer);
        emit Events.CapsSet(token, a.mintCap, a.dailyInflowCap);
    }

    /// @inheritdoc IRegistry
    function setCaps(address token, uint128 mintCap, uint128 dailyInflowCap) external onlyRole(Roles.CURATOR) {
        Asset storage s = _listed(token);
        s.mintCap = mintCap;
        s.dailyInflowCap = dailyInflowCap;
        emit Events.CapsSet(token, mintCap, dailyInflowCap);
    }

    // ---- guardian and owner

    /// @inheritdoc IRegistry
    /// @dev A guardian can pause. Only the owner can lift a pause.
    function setPaused(address token, bool paused) external {
        if (!hasRole(Roles.OWNER, msg.sender) && !(paused && hasRole(Roles.GUARDIAN, msg.sender))) {
            revert Errors.NotAuthorized();
        }
        _listed(token).paused = paused;
        emit Events.AssetPausedSet(token, paused);
    }

    // ---- minters

    /// @inheritdoc IRegistry
    function consume(address token, uint256 amount) external onlyRole(Roles.MINTER) {
        Asset storage s = _listed(token);
        if (s.paused) revert Errors.AssetPaused(token);

        uint40 today = uint40(block.timestamp / 1 days);
        uint256 inflow = s.inflowDay == today ? s.inflowToday : 0;

        uint256 minted = uint256(s.minted) + amount;
        if (minted > s.mintCap) revert Errors.MintCapExceeded();
        inflow += amount;
        if (inflow > s.dailyInflowCap) revert Errors.DailyInflowExceeded();

        s.minted = minted.toUint128();
        s.inflowToday = inflow.toUint128();
        s.inflowDay = today;
    }

    /// @inheritdoc IRegistry
    function release(address token, uint256 amount) external onlyRole(Roles.MINTER) {
        Asset storage s = _listed(token);
        s.minted = amount >= s.minted ? 0 : s.minted - uint128(amount);
    }

    // ---- views

    /// @inheritdoc IRegistry
    function isListed(address token) public view returns (bool) {
        return _assets[token].issuer != address(0);
    }

    /// @inheritdoc IRegistry
    function isAllowed(address token, address user) external view returns (bool) {
        Asset storage s = _assets[token];
        if (!s.permissioned) return true;
        return IAccessList(s.accessList).isAllowed(user);
    }

    /// @inheritdoc IRegistry
    function all() external view returns (address[] memory) {
        return assetList;
    }

    /// @inheritdoc IRegistry
    function assets(address token) external view returns (Asset memory) {
        return _assets[token];
    }

    // ---- internals

    function _listed(address token) internal view returns (Asset storage s) {
        s = _assets[token];
        if (s.issuer == address(0)) revert Errors.AssetNotListed(token);
    }

    /// @dev One error for every failed permission check in the protocol.
    function _checkRole(bytes32 role, address account) internal view override {
        if (!hasRole(role, account)) revert Errors.NotAuthorized();
    }
}
