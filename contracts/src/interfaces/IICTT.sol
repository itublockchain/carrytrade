// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

// The two pieces of Avalanche's Interchain Token Transfer that the Gateway talks to,
// written out here so the project does not have to pull in the whole ICTT repository.
// They mirror the ICTT contracts of ava-labs/icm-services (the archived icm-contracts
// repository moved there). Signatures and field order were compared with that source.
// They have not been run against a deployed remote yet.

/// @notice Parameters of a transfer out of this chain.
struct SendTokensInput {
    bytes32 destinationBlockchainID;
    address destinationTokenTransferrerAddress;
    address recipient;
    address primaryFeeTokenAddress;
    uint256 primaryFee;
    uint256 secondaryFee;
    uint256 requiredGasLimit;
    address multiHopFallback;
}

/// @notice The sending side of an ERC-20 token remote. On the L1 the remote is the token.
interface IERC20TokenTransferrer {
    function send(SendTokensInput calldata input, uint256 amount) external;
}

/// @notice What a contract implements to be the target of a send-and-call. The remote
/// approves `amount` to the receiver and calls this. The receiver pulls the tokens.
interface IERC20SendAndCallReceiver {
    function receiveTokens(
        bytes32 sourceBlockchainID,
        address originTokenTransferrerAddress,
        address originSenderAddress,
        address token,
        uint256 amount,
        bytes calldata payload
    ) external;
}
