// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {IAavePool} from "../../src/interfaces/IAave.sol";
import {
    Any2EVMMessage,
    EVM2AnyMessage,
    EVMTokenAmount,
    IAny2EVMMessageReceiver,
    IRouterClient
} from "../../src/interfaces/ICCIP.sol";
import {ITeleporterMessenger, ITeleporterReceiver, TeleporterMessageInput} from "../../src/interfaces/ITeleporter.sol";

/// A stablecoin with six decimals, like the one Aave lends on the source chain.
contract MockUsdc is ERC20 {
    constructor() ERC20("Mock USDC", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// An aToken the way Aave keeps it: a scaled balance times an index that grows. The
/// balance of every holder goes up when the index does, without any transfer.
contract MockAToken {
    string public constant name = "Mock aToken";
    string public constant symbol = "aUSDC";
    uint8 public constant decimals = 6;
    uint256 internal constant RAY = 1e27;

    address public immutable pool;
    uint256 public index = RAY;
    mapping(address => uint256) internal _scaled;
    uint256 internal _scaledTotal;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor() {
        pool = msg.sender;
    }

    modifier onlyPool() {
        require(msg.sender == pool, "only the pool");
        _;
    }

    function balanceOf(address account) public view returns (uint256) {
        return _scaled[account] * index / RAY;
    }

    function totalSupply() external view returns (uint256) {
        return _scaledTotal * index / RAY;
    }

    function setIndex(uint256 index_) external onlyPool {
        require(index_ >= index, "the index only grows");
        index = index_;
    }

    function mint(address to, uint256 amount) external onlyPool {
        uint256 scaled = amount * RAY / index;
        _scaled[to] += scaled;
        _scaledTotal += scaled;
        emit Transfer(address(0), to, amount);
    }

    function burn(address from, uint256 amount) external onlyPool {
        uint256 scaled = _up(amount);
        _scaled[from] -= scaled;
        _scaledTotal -= scaled;
        emit Transfer(from, address(0), amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) internal {
        uint256 scaled = _up(amount);
        _scaled[from] -= scaled;
        _scaled[to] += scaled;
        emit Transfer(from, to, amount);
    }

    function _up(uint256 amount) internal view returns (uint256) {
        return (amount * RAY + index - 1) / index;
    }
}

/// The two functions of an Aave pool the wrapper uses, for one asset.
contract MockAavePool is IAavePool {
    IERC20 public immutable asset;
    MockAToken public immutable aToken;

    constructor(IERC20 asset_) {
        asset = asset_;
        aToken = new MockAToken();
    }

    function supply(address asset_, uint256 amount, address onBehalfOf, uint16) external {
        require(asset_ == address(asset), "unknown asset");
        asset.transferFrom(msg.sender, address(this), amount);
        aToken.mint(onBehalfOf, amount);
    }

    function withdraw(address asset_, uint256 amount, address to) external returns (uint256) {
        require(asset_ == address(asset), "unknown asset");
        aToken.burn(msg.sender, amount);
        asset.transfer(to, amount);
        return amount;
    }

    /// Interest: every aToken balance grows by the same factor. The test gives the pool
    /// the underlying that borrowers would have paid.
    function accrue(uint256 newIndex) external {
        aToken.setIndex(newIndex);
    }
}

/// One side of a CCIP lane. Messages sent here are kept until the test carries them to
/// the router on the other side, which delivers them the way the real one does: only to
/// a contract that declares the receiver interface, and as the router itself.
contract MockCcipRouter is IRouterClient {
    struct Sent {
        bytes32 id;
        uint64 destination;
        address sender;
        address receiver;
        bytes data;
        bytes extraArgs;
    }

    uint256 public fee = 0.001 ether;
    Sent[] internal _sent;

    function setFee(uint256 fee_) external {
        fee = fee_;
    }

    function isChainSupported(uint64) external pure returns (bool) {
        return true;
    }

    function getFee(uint64, EVM2AnyMessage memory) external view returns (uint256) {
        return fee;
    }

    function ccipSend(uint64 destination, EVM2AnyMessage calldata message) external payable returns (bytes32 id) {
        require(msg.value == fee, "the router is paid exactly the fee");
        require(message.feeToken == address(0) && message.tokenAmounts.length == 0, "native fee, no tokens");
        id = keccak256(abi.encode(address(this), _sent.length));
        _sent.push(
            Sent({
                id: id,
                destination: destination,
                sender: msg.sender,
                receiver: abi.decode(message.receiver, (address)),
                data: message.data,
                extraArgs: message.extraArgs
            })
        );
    }

    function sentCount() external view returns (uint256) {
        return _sent.length;
    }

    function sent(uint256 i) external view returns (Sent memory) {
        return _sent[i];
    }

    function deliver(bytes32 id, uint64 sourceSelector, address sender, address receiver, bytes memory data) external {
        require(
            IERC165(receiver).supportsInterface(type(IAny2EVMMessageReceiver).interfaceId),
            "receiver does not take CCIP"
        );
        IAny2EVMMessageReceiver(receiver)
            .ccipReceive(
                Any2EVMMessage({
                    messageId: id,
                    sourceChainSelector: sourceSelector,
                    sender: abi.encode(sender),
                    data: data,
                    destTokenAmounts: new EVMTokenAmount[](0)
                })
            );
    }
}

/// TeleporterMessenger of one chain. Keeps what was sent, and delivers what the test
/// brings over from the other chain's messenger.
contract MockTeleporter is ITeleporterMessenger {
    struct Sent {
        bytes32 id;
        address sender;
        bytes32 destinationBlockchainID;
        address destinationAddress;
        uint256 requiredGasLimit;
        bytes message;
    }

    Sent[] internal _sent;

    function sendCrossChainMessage(TeleporterMessageInput calldata input) external returns (bytes32 id) {
        require(input.feeInfo.amount == 0 && input.allowedRelayerAddresses.length == 0, "no fee, any relayer");
        id = keccak256(abi.encode(address(this), _sent.length));
        _sent.push(
            Sent({
                id: id,
                sender: msg.sender,
                destinationBlockchainID: input.destinationBlockchainID,
                destinationAddress: input.destinationAddress,
                requiredGasLimit: input.requiredGasLimit,
                message: input.message
            })
        );
    }

    function sentCount() external view returns (uint256) {
        return _sent.length;
    }

    function sent(uint256 i) external view returns (Sent memory) {
        return _sent[i];
    }

    /// Delivers with exactly the gas the sender asked for, like the real messenger.
    function deliver(
        bytes32 sourceBlockchainID,
        address origin,
        address destination,
        uint256 gasLimit,
        bytes memory message
    ) external {
        ITeleporterReceiver(destination).receiveTeleporterMessage{gas: gasLimit}(sourceBlockchainID, origin, message);
    }
}
