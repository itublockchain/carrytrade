// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

// The part of Avalanche's TeleporterMessenger (ICM) the bridge talks to. The messenger
// lives at the same address on every Avalanche chain. The signature was checked against
// the messengers on Fuji C-Chain and on the project's L1 with a simulated send.

struct TeleporterFeeInfo {
    address feeTokenAddress;
    uint256 amount;
}

struct TeleporterMessageInput {
    bytes32 destinationBlockchainID;
    address destinationAddress;
    TeleporterFeeInfo feeInfo;
    uint256 requiredGasLimit;
    address[] allowedRelayerAddresses; // empty: any relayer may deliver
    bytes message;
}

interface ITeleporterMessenger {
    function sendCrossChainMessage(TeleporterMessageInput calldata messageInput) external returns (bytes32 messageID);
}

/// @notice What a contract implements to receive messages from the messenger.
interface ITeleporterReceiver {
    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external;
}
