// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {RegistryAuth} from "../base/RegistryAuth.sol";
import {IRegistry} from "../interfaces/IRegistry.sol";
import {
    ITeleporterMessenger,
    ITeleporterReceiver,
    TeleporterFeeInfo,
    TeleporterMessageInput
} from "../interfaces/ITeleporter.sol";
import {Errors} from "../libraries/Errors.sol";
import {Roles} from "../libraries/Roles.sol";
import {BridgedToken} from "./BridgedToken.sol";

/// @notice An arrival that could not be minted yet.
struct Waiting {
    address recipient;
    uint256 amount;
}

/// @title L1Portal
/// @notice The mint on the L1. A message from the hub on C-Chain says that shares were
/// locked on the source chain, and the same number of tokens is minted here. Burning
/// them sends the message back that unlocks the shares.
///
/// Minting counts against the token's limits in the registry: the mint cap, the daily
/// inflow cap and the pause. An arrival that does not fit is not refused, because the
/// shares are already locked on the other side. It waits here until it fits, or its
/// owner sends it back.
contract L1Portal is ITeleporterReceiver, RegistryAuth, ReentrancyGuard {
    /// @notice Gas the hub gets on C-Chain to pass a return on over CCIP.
    uint256 public constant HUB_GAS_LIMIT = 700_000;

    BridgedToken public immutable token;
    ITeleporterMessenger public immutable messenger;
    /// @notice Blockchain id of the chain the hub is on.
    bytes32 public immutable hubBlockchainID;

    /// @notice The hub contract. Set once.
    address public hub;
    mapping(uint256 => Waiting) internal _waiting;
    uint256 public nextWaitingId;
    /// @notice Tokens that arrived and are not minted yet.
    uint256 public totalWaiting;

    event HubSet(address hub);
    event Arrived(address indexed recipient, uint256 amount);
    event ArrivalWaiting(uint256 indexed id, address indexed recipient, uint256 amount);
    event Claimed(uint256 indexed id, address indexed recipient, uint256 amount);
    event SentBack(bytes32 indexed messageId, address indexed from, address indexed recipient, uint256 amount);

    error PeerAlreadySet();
    error UnknownPeer();
    error NothingWaiting(uint256 id);

    constructor(
        IRegistry registry_,
        ITeleporterMessenger messenger_,
        bytes32 hubBlockchainID_,
        string memory name_,
        string memory symbol_
    ) RegistryAuth(registry_) {
        if (address(messenger_) == address(0)) revert Errors.ZeroAddress();
        if (hubBlockchainID_ == bytes32(0)) revert Errors.InvalidParams();
        messenger = messenger_;
        hubBlockchainID = hubBlockchainID_;
        token = new BridgedToken(name_, symbol_);
    }

    /// @notice Names the hub. Can be done once, messages cannot be redirected later.
    function setHub(address hub_) external onlyRole(Roles.CURATOR) {
        if (hub_ == address(0)) revert Errors.ZeroAddress();
        if (hub != address(0)) revert PeerAlreadySet();
        hub = hub_;
        emit HubSet(hub_);
    }

    /// @inheritdoc ITeleporterReceiver
    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external
        nonReentrant
    {
        if (msg.sender != address(messenger)) revert Errors.NotAuthorized();
        if (sourceBlockchainID != hubBlockchainID || originSenderAddress != hub) revert UnknownPeer();

        (address recipient, uint256 amount) = abi.decode(message, (address, uint256));
        try registry.consume(address(token), amount) {
            token.mint(recipient, amount);
            emit Arrived(recipient, amount);
        } catch {
            uint256 id = nextWaitingId++;
            _waiting[id] = Waiting({recipient: recipient, amount: amount});
            totalWaiting += amount;
            emit ArrivalWaiting(id, recipient, amount);
        }
    }

    /// @notice Mints a waiting arrival once it fits the limits. Anyone can call this,
    /// the tokens go to the recipient of the arrival.
    function claim(uint256 id) external nonReentrant {
        Waiting memory w = _take(id);
        registry.consume(address(token), w.amount);
        token.mint(w.recipient, w.amount);
        emit Claimed(id, w.recipient, w.amount);
    }

    /// @notice Sends a waiting arrival back to the source chain instead of waiting.
    function returnWaiting(uint256 id, address recipientOnSource) external nonReentrant returns (bytes32 messageId) {
        if (_waiting[id].recipient != msg.sender) revert Errors.NotAuthorized();
        Waiting memory w = _take(id);
        messageId = _sendBack(w.amount, recipientOnSource);
    }

    /// @notice Burns the caller's tokens and unlocks the same number of shares for
    /// `recipientOnSource` on the source chain.
    function bridgeBack(uint256 amount, address recipientOnSource) external nonReentrant returns (bytes32 messageId) {
        if (amount == 0) revert Errors.ZeroAmount();
        token.burn(msg.sender, amount);
        registry.release(address(token), amount);
        messageId = _sendBack(amount, recipientOnSource);
    }

    function waiting(uint256 id) external view returns (Waiting memory) {
        return _waiting[id];
    }

    function _take(uint256 id) internal returns (Waiting memory w) {
        w = _waiting[id];
        if (w.amount == 0) revert NothingWaiting(id);
        delete _waiting[id];
        totalWaiting -= w.amount;
    }

    function _sendBack(uint256 amount, address recipient) internal returns (bytes32 messageId) {
        if (recipient == address(0) || hub == address(0)) revert Errors.ZeroAddress();
        messageId = messenger.sendCrossChainMessage(
            TeleporterMessageInput({
                destinationBlockchainID: hubBlockchainID,
                destinationAddress: hub,
                feeInfo: TeleporterFeeInfo({feeTokenAddress: address(0), amount: 0}),
                requiredGasLimit: HUB_GAS_LIMIT,
                allowedRelayerAddresses: new address[](0),
                message: abi.encode(recipient, amount)
            })
        );
        emit SentBack(messageId, msg.sender, recipient, amount);
    }
}
