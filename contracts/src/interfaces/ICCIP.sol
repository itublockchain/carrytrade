// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

// The part of Chainlink CCIP the bridge talks to, written out here so the project does
// not have to pull in the whole Chainlink repository. The struct layouts follow
// Client.sol of CCIP, the interfaces follow IRouterClient and IAny2EVMMessageReceiver.
// Message layout and the extra args tag were checked against the live routers on
// Sepolia and Fuji with getFee.

/// @notice A token that travels with a message. The bridge sends none.
struct EVMTokenAmount {
    address token;
    uint256 amount;
}

/// @notice A message as the router hands it to the receiving contract.
struct Any2EVMMessage {
    bytes32 messageId;
    uint64 sourceChainSelector;
    bytes sender; // abi.encode(address) when the source is an EVM chain
    bytes data;
    EVMTokenAmount[] destTokenAmounts;
}

/// @notice A message as a contract hands it to the router.
struct EVM2AnyMessage {
    bytes receiver; // abi.encode(address)
    bytes data;
    EVMTokenAmount[] tokenAmounts;
    address feeToken; // address(0) pays the fee in the chain's native coin
    bytes extraArgs;
}

interface IRouterClient {
    function isChainSupported(uint64 destChainSelector) external view returns (bool);

    function getFee(uint64 destinationChainSelector, EVM2AnyMessage memory message) external view returns (uint256 fee);

    function ccipSend(uint64 destinationChainSelector, EVM2AnyMessage calldata message)
        external
        payable
        returns (bytes32 messageId);
}

/// @notice What a contract implements to receive messages. The router asks for this
/// interface over ERC-165 before it delivers.
interface IAny2EVMMessageReceiver {
    function ccipReceive(Any2EVMMessage calldata message) external;
}

library CcipArgs {
    /// @dev bytes4(keccak256("CCIP EVMExtraArgsV1"))
    bytes4 internal constant EVM_EXTRA_ARGS_V1_TAG = 0x97a657c9;

    /// @notice Extra args that set the gas the receiver gets on the destination chain.
    function gasLimit(uint256 limit) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(EVM_EXTRA_ARGS_V1_TAG, limit);
    }
}
