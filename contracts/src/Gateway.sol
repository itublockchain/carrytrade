// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {RegistryAuth} from "./base/RegistryAuth.sol";
import {IGateway, Pending, Route} from "./interfaces/IGateway.sol";
import {IERC20SendAndCallReceiver, IERC20TokenTransferrer, SendTokensInput} from "./interfaces/IICTT.sol";
import {IRegistry} from "./interfaces/IRegistry.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title Gateway
/// @notice The door every token from outside walks through. The ICTT remote does not
/// deliver to the user, it delivers here. The Gateway tries the limits of the Registry
/// with consume: the mint cap, the daily inflow limit and the token's pause. What fits
/// goes on to its owner. What does not is kept in quarantine until the limits allow it
/// or its owner sends it back.
///
/// If a bridge produces a faulty message, what can enter the chain in a day is known in
/// advance. Nothing is lost on the way: a transfer is either with its owner, waiting
/// here, or on its way back.
///
/// @dev Holds the MINTER role in the Registry.
///
/// The limits only bind transfers that are addressed to the Gateway. A standard ICTT
/// remote also accepts a plain send to any address, which never passes here. Closing
/// that needs a remote that only delivers to the Gateway, or a home that only sends to
/// it. That is a deployment decision and not something this contract can enforce.
contract Gateway is IGateway, RegistryAuth, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice Gas the message back to the home chain may use on arrival.
    uint256 public constant RETURN_GAS_LIMIT = 250_000;

    mapping(address => Route) internal _routes;
    mapping(uint256 => Pending) internal _pending;
    /// @inheritdoc IGateway
    uint256 public nextPendingId;
    /// @inheritdoc IGateway
    mapping(address => uint256) public quarantined;

    constructor(IRegistry registry_) RegistryAuth(registry_) {}

    // =========================================================================
    // Routes
    // =========================================================================

    /// @inheritdoc IGateway
    /// @dev One canonical path per token.
    function setRoute(address token, Route calldata route) external onlyRole(Roles.CURATOR) {
        if (token == address(0) || route.tokenRemote == address(0) || route.tokenHome == address(0)) {
            revert Errors.ZeroAddress();
        }
        if (route.homeChainId == bytes32(0)) revert Errors.InvalidParams();
        if (!registry.isListed(token)) revert Errors.AssetNotListed(token);
        _routes[token] = route;
        emit Events.RouteSet(token, route.tokenRemote, route.homeChainId, route.tokenHome, route.active);
    }

    // =========================================================================
    // Way in
    // =========================================================================

    /// @inheritdoc IERC20SendAndCallReceiver
    /// @dev Called by the remote, which has approved `amount` to this contract. The
    /// owner on this chain is the address in `payload`. Without one it is the address
    /// that sent the tokens on the home chain.
    /// A call that does not come over the token's own route is refused. ICTT then sends
    /// the tokens to the fallback recipient named by the sender.
    function receiveTokens(
        bytes32 sourceBlockchainID,
        address originTokenTransferrerAddress,
        address originSenderAddress,
        address token,
        uint256 amount,
        bytes calldata payload
    ) external nonReentrant {
        Route storage r = _routes[token];
        if (
            !r.active || msg.sender != r.tokenRemote || sourceBlockchainID != r.homeChainId
                || originTokenTransferrerAddress != r.tokenHome
        ) revert Errors.NotAuthorized();
        if (amount == 0) revert Errors.ZeroAmount();

        address owner = payload.length == 32 ? abi.decode(payload, (address)) : originSenderAddress;
        if (owner == address(0)) owner = originSenderAddress;

        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);

        try registry.consume(token, amount) {
            emit Events.Admitted(token, owner, amount);
            IERC20(token).safeTransfer(owner, amount);
        } catch {
            uint256 id = nextPendingId++;
            _pending[id] =
                Pending({token: token, owner: owner, amount: amount.toUint128(), receivedAt: uint40(block.timestamp)});
            quarantined[token] += amount;
            emit Events.Quarantined(id, token, owner, amount);
        }
    }

    /// @inheritdoc IGateway
    /// @dev Reverts with the Registry's own error while the limits still do not allow it.
    function claim(uint256 pendingId) external nonReentrant {
        Pending memory p = _take(pendingId);
        registry.consume(p.token, p.amount);
        emit Events.Admitted(p.token, p.owner, p.amount);
        IERC20(p.token).safeTransfer(p.owner, p.amount);
    }

    // =========================================================================
    // Way out
    // =========================================================================

    /// @inheritdoc IGateway
    /// @dev The tokens never counted as minted, so nothing is released.
    function bridgeBack(uint256 pendingId) external nonReentrant {
        if (msg.sender != _pending[pendingId].owner) revert Errors.NotAuthorized();
        Pending memory p = _take(pendingId);
        emit Events.BridgedBack(pendingId, p.token, p.owner, p.amount);
        _send(p.token, p.amount, p.owner);
    }

    /// @inheritdoc IGateway
    function exit(address token, uint256 amount, address recipient) external nonReentrant {
        if (amount == 0) revert Errors.ZeroAmount();
        if (recipient == address(0)) revert Errors.ZeroAddress();
        if (_routes[token].tokenRemote == address(0)) revert Errors.AssetNotListed(token);

        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        registry.release(token, amount);
        emit Events.Exited(token, msg.sender, recipient, amount);
        _send(token, amount, recipient);
    }

    /// @inheritdoc IGateway
    /// @dev Somebody who leaves through the remote directly burns tokens without telling
    /// the Registry, and the cap would slowly fill up with tokens that are gone. This
    /// only ever lowers the count, to the supply that is not in quarantine.
    function reconcile(address token) external nonReentrant returns (uint256 released) {
        if (_routes[token].tokenRemote == address(0)) revert Errors.AssetNotListed(token);
        uint256 circulating = IERC20(token).totalSupply() - quarantined[token];
        uint256 minted = registry.assets(token).minted;
        if (minted <= circulating) return 0;
        released = minted - circulating;
        registry.release(token, released);
        emit Events.Reconciled(token, released);
    }

    // =========================================================================
    // Views
    // =========================================================================

    /// @inheritdoc IGateway
    function routes(address token) external view returns (Route memory) {
        return _routes[token];
    }

    /// @inheritdoc IGateway
    function pending(uint256 pendingId) external view returns (Pending memory) {
        return _pending[pendingId];
    }

    // =========================================================================
    // Internals
    // =========================================================================

    function _take(uint256 pendingId) internal returns (Pending memory p) {
        p = _pending[pendingId];
        if (p.amount == 0) revert Errors.ZeroAmount();
        delete _pending[pendingId];
        quarantined[p.token] -= p.amount;
    }

    /// @dev Back over the token's own route, to the home it is locked in. No relayer fee
    /// is attached: the team's relayer carries every message between the two chains.
    function _send(address token, uint256 amount, address recipient) internal {
        Route storage r = _routes[token];
        IERC20(token).forceApprove(r.tokenRemote, amount);
        IERC20TokenTransferrer(r.tokenRemote)
            .send(
                SendTokensInput({
                    destinationBlockchainID: r.homeChainId,
                    destinationTokenTransferrerAddress: r.tokenHome,
                    recipient: recipient,
                    primaryFeeTokenAddress: address(0),
                    primaryFee: 0,
                    secondaryFee: 0,
                    requiredGasLimit: RETURN_GAS_LIMIT,
                    multiHopFallback: address(0)
                }),
                amount
            );
    }
}
