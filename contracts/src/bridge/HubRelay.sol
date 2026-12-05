// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {
    Any2EVMMessage,
    CcipArgs,
    EVM2AnyMessage,
    EVMTokenAmount,
    IAny2EVMMessageReceiver,
    IRouterClient
} from "../interfaces/ICCIP.sol";
import {
    ITeleporterMessenger,
    ITeleporterReceiver,
    TeleporterFeeInfo,
    TeleporterMessageInput
} from "../interfaces/ITeleporter.sol";
import {Errors} from "../libraries/Errors.sol";

/// @title HubRelay
/// @notice The junction on Avalanche C-Chain. CCIP reaches C-Chain but not a new L1,
/// and Avalanche's own messaging (ICM) reaches the L1 from C-Chain. This contract
/// stands where the two meet and passes a message from one to the other unchanged.
///
/// It holds no tokens. It only accepts a message from the portal it was told about on
/// each side, and it can only pass it on to the other one.
///
/// The return leg costs a CCIP fee in AVAX, which is paid from this contract's balance.
/// The team keeps it funded. A return that finds it empty fails here and can be
/// executed again through the messenger once it has been topped up.
contract HubRelay is IAny2EVMMessageReceiver, ITeleporterReceiver, IERC165, Ownable {
    /// @notice Gas the L1 portal gets to mint.
    uint256 public constant L1_GAS_LIMIT = 400_000;
    /// @notice Gas the source portal gets to unlock. The unlock measures about 106,000
    /// against the real chain.
    uint256 public constant SOURCE_GAS_LIMIT = 300_000;

    IRouterClient public immutable router;
    /// @notice CCIP selector of the chain the yield lives on.
    uint64 public immutable sourceSelector;
    ITeleporterMessenger public immutable messenger;
    /// @notice Blockchain id of the L1.
    bytes32 public immutable l1BlockchainID;

    /// @notice The lock on the source chain. Set once together with `l1Portal`.
    address public sourcePortal;
    /// @notice The mint on the L1.
    address public l1Portal;
    /// @notice CCIP messages already passed on.
    mapping(bytes32 => bool) public processed;

    event PeersSet(address sourcePortal, address l1Portal);
    event ForwardedToL1(bytes32 indexed ccipMessageId, bytes32 indexed teleporterMessageId);
    event ForwardedToSource(bytes32 indexed ccipMessageId, uint256 fee);

    error PeerAlreadySet();
    error UnknownPeer();
    error AlreadyProcessed(bytes32 messageId);
    error InsufficientFee(uint256 needed);

    constructor(
        IRouterClient router_,
        uint64 sourceSelector_,
        ITeleporterMessenger messenger_,
        bytes32 l1BlockchainID_,
        address owner_
    ) Ownable(owner_) {
        if (address(router_) == address(0) || address(messenger_) == address(0)) {
            revert Errors.ZeroAddress();
        }
        if (l1BlockchainID_ == bytes32(0)) revert Errors.InvalidParams();
        router = router_;
        sourceSelector = sourceSelector_;
        messenger = messenger_;
        l1BlockchainID = l1BlockchainID_;
    }

    /// @notice Names the two portals. Can be done once.
    function setPeers(address sourcePortal_, address l1Portal_) external onlyOwner {
        if (sourcePortal_ == address(0) || l1Portal_ == address(0)) revert Errors.ZeroAddress();
        if (sourcePortal != address(0)) revert PeerAlreadySet();
        sourcePortal = sourcePortal_;
        l1Portal = l1Portal_;
        emit PeersSet(sourcePortal_, l1Portal_);
    }

    /// @inheritdoc IAny2EVMMessageReceiver
    /// @dev A lock on the source chain: passed on to the L1 over ICM.
    function ccipReceive(Any2EVMMessage calldata message) external {
        if (msg.sender != address(router)) revert Errors.NotAuthorized();
        if (message.sourceChainSelector != sourceSelector || abi.decode(message.sender, (address)) != sourcePortal) {
            revert UnknownPeer();
        }
        if (processed[message.messageId]) revert AlreadyProcessed(message.messageId);
        processed[message.messageId] = true;

        bytes32 id = messenger.sendCrossChainMessage(
            TeleporterMessageInput({
                destinationBlockchainID: l1BlockchainID,
                destinationAddress: l1Portal,
                feeInfo: TeleporterFeeInfo({feeTokenAddress: address(0), amount: 0}),
                requiredGasLimit: L1_GAS_LIMIT,
                allowedRelayerAddresses: new address[](0),
                message: message.data
            })
        );
        emit ForwardedToL1(message.messageId, id);
    }

    /// @inheritdoc ITeleporterReceiver
    /// @dev A return from the L1: passed on to the source chain over CCIP.
    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external
    {
        if (msg.sender != address(messenger)) revert Errors.NotAuthorized();
        if (sourceBlockchainID != l1BlockchainID || originSenderAddress != l1Portal) revert UnknownPeer();

        EVM2AnyMessage memory out = _toSource(message);
        uint256 fee = router.getFee(sourceSelector, out);
        if (address(this).balance < fee) revert InsufficientFee(fee);
        bytes32 id = router.ccipSend{value: fee}(sourceSelector, out);
        emit ForwardedToSource(id, fee);
    }

    /// @notice The fee a return costs right now, in AVAX.
    function quoteReturn() external view returns (uint256) {
        return router.getFee(sourceSelector, _toSource(abi.encode(address(this), uint256(1))));
    }

    /// @notice Takes AVAX out of the fee balance.
    function withdraw(address payable to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert Errors.ZeroAddress();
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert Errors.NativeTransferFailed();
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IAny2EVMMessageReceiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    /// @dev Fee balance for the return leg.
    receive() external payable {}

    function _toSource(bytes memory data) internal view returns (EVM2AnyMessage memory) {
        return EVM2AnyMessage({
            receiver: abi.encode(sourcePortal),
            data: data,
            tokenAmounts: new EVMTokenAmount[](0),
            feeToken: address(0),
            extraArgs: CcipArgs.gasLimit(SOURCE_GAS_LIMIT)
        });
    }
}
