// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {
    Any2EVMMessage,
    CcipArgs,
    EVM2AnyMessage,
    EVMTokenAmount,
    IAny2EVMMessageReceiver,
    IRouterClient
} from "../interfaces/ICCIP.sol";
import {Errors} from "../libraries/Errors.sol";
import {AaveWrapper} from "./AaveWrapper.sol";

/// @title SourcePortal
/// @notice The lock on the chain the yield lives on. Shares of the wrapper are locked
/// here and a message goes to the hub on Avalanche, which passes it on to the L1 where
/// the same number of tokens is minted. A message from the hub unlocks them again.
///
/// The message is the whole bridge: (recipient, amount). No token travels with it, so
/// CCIP is used for messaging only and the token needs no registration with CCIP.
contract SourcePortal is IAny2EVMMessageReceiver, IERC165, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Gas the hub gets on Avalanche to pass the message on.
    uint256 public constant HUB_GAS_LIMIT = 400_000;

    AaveWrapper public immutable wrapper;
    IRouterClient public immutable router;
    /// @notice CCIP selector of the chain the hub is on.
    uint64 public immutable hubSelector;

    /// @notice The hub contract. Set once.
    address public hub;
    /// @notice Shares held for tokens that exist on the L1 or are on their way there.
    uint256 public locked;
    /// @notice Messages already acted on.
    mapping(bytes32 => bool) public processed;

    event HubSet(address hub);
    event Locked(bytes32 indexed messageId, address indexed from, address indexed recipient, uint256 amount);
    event Unlocked(bytes32 indexed messageId, address indexed recipient, uint256 amount);

    error PeerAlreadySet();
    error UnknownPeer();
    error AlreadyProcessed(bytes32 messageId);
    error InsufficientFee(uint256 needed);

    constructor(AaveWrapper wrapper_, IRouterClient router_, uint64 hubSelector_, address owner_) Ownable(owner_) {
        if (address(wrapper_) == address(0) || address(router_) == address(0)) revert Errors.ZeroAddress();
        wrapper = wrapper_;
        router = router_;
        hubSelector = hubSelector_;
    }

    /// @notice Names the hub. Can be done once, messages cannot be redirected later.
    function setHub(address hub_) external onlyOwner {
        if (hub_ == address(0)) revert Errors.ZeroAddress();
        if (hub != address(0)) revert PeerAlreadySet();
        hub = hub_;
        emit HubSet(hub_);
    }

    /// @notice Locks wrapper shares and sends them to `recipient` on the L1.
    /// The CCIP fee is paid with the call's value, what is left over is sent back.
    function lock(uint256 amount, address recipient) external payable nonReentrant returns (bytes32 messageId) {
        if (amount == 0) revert Errors.ZeroAmount();
        IERC20(address(wrapper)).safeTransferFrom(msg.sender, address(this), amount);
        messageId = _send(amount, recipient);
    }

    /// @notice Takes the underlying token, supplies it to Aave through the wrapper, and
    /// locks the shares for `recipient` on the L1. One transaction from a plain stablecoin
    /// to a yield position on its way to the other chain.
    function wrapAndLock(uint256 assets, address recipient)
        external
        payable
        nonReentrant
        returns (bytes32 messageId, uint256 amount)
    {
        if (assets == 0) revert Errors.ZeroAmount();
        IERC20 underlying = wrapper.underlying();
        underlying.safeTransferFrom(msg.sender, address(this), assets);
        underlying.forceApprove(address(wrapper), assets);
        amount = wrapper.depositUnderlying(assets, address(this));
        messageId = _send(amount, recipient);
    }

    /// @notice The fee a lock costs right now, in the chain's native coin.
    function quote() external view returns (uint256) {
        return router.getFee(hubSelector, _message(address(this), 1));
    }

    /// @inheritdoc IAny2EVMMessageReceiver
    /// @dev A return from the L1: hands the locked shares to the recipient.
    function ccipReceive(Any2EVMMessage calldata message) external nonReentrant {
        if (msg.sender != address(router)) revert Errors.NotAuthorized();
        if (message.sourceChainSelector != hubSelector || abi.decode(message.sender, (address)) != hub) {
            revert UnknownPeer();
        }
        if (processed[message.messageId]) revert AlreadyProcessed(message.messageId);
        processed[message.messageId] = true;

        (address recipient, uint256 amount) = abi.decode(message.data, (address, uint256));
        locked -= amount;
        IERC20(address(wrapper)).safeTransfer(recipient, amount);
        emit Unlocked(message.messageId, recipient, amount);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IAny2EVMMessageReceiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    function _send(uint256 amount, address recipient) internal returns (bytes32 messageId) {
        if (recipient == address(0) || hub == address(0)) revert Errors.ZeroAddress();
        locked += amount;

        EVM2AnyMessage memory message = _message(recipient, amount);
        uint256 fee = router.getFee(hubSelector, message);
        if (msg.value < fee) revert InsufficientFee(fee);
        messageId = router.ccipSend{value: fee}(hubSelector, message);
        emit Locked(messageId, msg.sender, recipient, amount);

        uint256 change = msg.value - fee;
        if (change != 0) {
            (bool ok,) = msg.sender.call{value: change}("");
            if (!ok) revert Errors.NativeTransferFailed();
        }
    }

    function _message(address recipient, uint256 amount) internal view returns (EVM2AnyMessage memory) {
        return EVM2AnyMessage({
            receiver: abi.encode(hub),
            data: abi.encode(recipient, amount),
            tokenAmounts: new EVMTokenAmount[](0),
            feeToken: address(0),
            extraArgs: CcipArgs.gasLimit(HUB_GAS_LIMIT)
        });
    }
}
