// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {Feeds, FxSource, IPriceModule, Observation, Update} from "./interfaces/IPriceModule.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {MathLib} from "./libraries/MathLib.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title PriceModule
/// @notice Dollar price of a token from two separate feeds: the fund value in its own
/// currency (NAV) and the FX rate of that currency. price = nav x fx.
/// @dev Pull model. Nobody pushes prices on a schedule, a signed payload travels with
/// the transaction that needs it. The module does not care who brings the payload, only
/// who signed it. In the demo the signer is our server, later it is a price provider's
/// signer set and the reading contracts do not notice.
///
/// The same structure prices rate tokens and funding units:
///   lira rate token  nav feed + lira FX feed
///   JPYC             no nav feed, yen FX feed
///   WUSDC            no feeds, always 1e18
contract PriceModule is IPriceModule, AccessControl {
    using MathLib for uint256;

    uint256 internal constant WAD = MathLib.WAD;

    mapping(address => Feeds) internal _feeds;
    mapping(bytes32 => Observation) internal _latest;
    mapping(address => bool) public isSigner;
    /// @inheritdoc IPriceModule
    /// @dev Written by setFeeds for both feeds of the token. If two tokens share a feed
    /// with different limits, the one configured last wins.
    mapping(bytes32 => uint64) public maxJumpOf;

    constructor(address admin) {
        if (admin == address(0)) revert Errors.ZeroAddress();
        _grantRole(Roles.OWNER, admin);
    }

    // ---- configuration

    /// @inheritdoc IPriceModule
    /// @dev All four limits must be set, also for a token without feeds. A non-zero
    /// maxJump is what marks a token as configured.
    function setFeeds(address token, Feeds calldata f) external onlyRole(Roles.CURATOR) {
        if (token == address(0)) revert Errors.ZeroAddress();
        if (f.navMaxAge == 0 || f.fxMaxAgeMarket == 0 || f.fxMaxAgeOffHours == 0 || f.maxJump == 0) {
            revert Errors.InvalidParams();
        }
        _feeds[token] = f;
        if (f.navFeedId != 0) maxJumpOf[f.navFeedId] = f.maxJump;
        if (f.fxFeedId != 0) maxJumpOf[f.fxFeedId] = f.maxJump;
        emit Events.FeedsSet(token, f.navFeedId, f.fxFeedId);
    }

    /// @inheritdoc IPriceModule
    function setSigner(address signer, bool allowed) external onlyRole(Roles.OWNER) {
        if (signer == address(0)) revert Errors.ZeroAddress();
        isSigner[signer] = allowed;
        emit Events.SignerSet(signer, allowed);
    }

    // ---- updates

    /// @inheritdoc IPriceModule
    function update(bytes calldata payload) external {
        (Update[] memory updates, bytes[] memory signatures) = abi.decode(payload, (Update[], bytes[]));
        uint256 n = updates.length;
        if (n != signatures.length) revert Errors.InvalidPayload();
        for (uint256 i; i < n; ++i) {
            _apply(updates[i], signatures[i]);
        }
    }

    /// @inheritdoc IPriceModule
    /// @dev Chain id and contract address are part of the digest, so a signature made
    /// for another chain or another deployment does not pass here.
    function digest(Update calldata u) external view returns (bytes32) {
        return _digest(u);
    }

    function _digest(Update memory u) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), u));
    }

    /// @dev An observation that is not newer than the stored one is skipped, not
    /// rejected. Two transactions that carry different payloads land in an order
    /// nobody controls, and the later one must not fail because a fresher price is
    /// already on chain. An older value can never overwrite a newer one either way.
    function _apply(Update memory u, bytes memory signature) internal {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(_digest(u), signature);
        if (err != ECDSA.RecoverError.NoError || !isSigner[signer]) revert Errors.InvalidSigner();
        if (u.value == 0) revert Errors.InvalidPayload();
        if (u.timestamp > block.timestamp) revert Errors.FutureUpdate();

        Observation memory prev = _latest[u.feedId];
        if (u.timestamp <= prev.timestamp) return;

        if (prev.timestamp != 0) {
            uint256 limit = maxJumpOf[u.feedId];
            if (limit != 0) {
                uint256 diff = u.value > prev.value ? u.value - prev.value : prev.value - u.value;
                if (diff * WAD > uint256(prev.value) * limit) revert Errors.JumpTooLarge(u.feedId);
            }
        }

        _latest[u.feedId] = Observation({value: u.value, timestamp: u.timestamp, source: u.source});
        emit Events.PriceUpdated(u.feedId, u.value, u.timestamp, u.source);
    }

    // ---- reads

    /// @inheritdoc IPriceModule
    function getPrice(address token) external view returns (uint256 price, bool offHours) {
        bool configured;
        bool stale;
        (price,, offHours, stale, configured) = _read(token);
        if (!configured) revert Errors.AssetNotListed(token);
        if (stale) revert Errors.StalePrice(token);
    }

    /// @inheritdoc IPriceModule
    function peek(address token) external view returns (uint256 price, uint40 oldest, bool offHours, bool stale) {
        (price, oldest, offHours, stale,) = _read(token);
    }

    /// @inheritdoc IPriceModule
    function feeds(address token) external view returns (Feeds memory) {
        return _feeds[token];
    }

    /// @inheritdoc IPriceModule
    function latest(bytes32 feedId) external view returns (Observation memory) {
        return _latest[feedId];
    }

    function _read(address token)
        internal
        view
        returns (uint256 price, uint40 oldest, bool offHours, bool stale, bool configured)
    {
        Feeds memory f = _feeds[token];
        if (f.maxJump == 0) return (0, 0, false, true, false);
        configured = true;

        uint256 nav = WAD;
        uint256 fx = WAD;
        oldest = uint40(block.timestamp);

        if (f.navFeedId != 0) {
            Observation memory o = _latest[f.navFeedId];
            nav = o.value;
            oldest = o.timestamp;
            if (o.timestamp == 0 || block.timestamp - o.timestamp > f.navMaxAge) stale = true;
        }
        if (f.fxFeedId != 0) {
            Observation memory o = _latest[f.fxFeedId];
            fx = o.value;
            offHours = o.source == FxSource.OffHours;
            if (o.timestamp < oldest) oldest = o.timestamp;
            uint256 maxAge = offHours ? f.fxMaxAgeOffHours : f.fxMaxAgeMarket;
            if (o.timestamp == 0 || block.timestamp - o.timestamp > maxAge) stale = true;
        }

        price = nav.mulDivDown(fx, WAD);
    }

    /// @dev One error for every failed permission check in the protocol.
    function _checkRole(bytes32 role, address account) internal view override {
        if (!hasRole(role, account)) revert Errors.NotAuthorized();
    }
}
