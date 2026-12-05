// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20SendAndCallReceiver} from "./IICTT.sol";

/// @notice The one canonical path of a token into the chain.
struct Route {
    address tokenRemote; // the ICTT remote on this chain, which is the token itself
    bytes32 homeChainId; // chain the token is locked on, the C-Chain
    address tokenHome; // the ICTT home on that chain
    bool active;
}

/// @notice Tokens that arrived but did not fit under the limits.
struct Pending {
    address token;
    address owner;
    uint128 amount;
    uint40 receivedAt;
}

/// @notice The door every token from outside walks through. It tries the limits of the
/// Registry: what fits goes to its owner, what does not waits in quarantine.
interface IGateway is IERC20SendAndCallReceiver {
    function setRoute(address token, Route calldata route) external;

    /// @notice Hands a waiting transfer to its owner once the limits allow it. Open to anyone.
    function claim(uint256 pendingId) external;

    /// @notice Sends a waiting transfer back to the chain it came from. Only its owner.
    function bridgeBack(uint256 pendingId) external;

    /// @notice Leaves the chain through the Gateway, so the Registry learns that the tokens are gone.
    function exit(address token, uint256 amount, address recipient) external;

    /// @notice Lowers the Registry's minted count to what really circulates. Open to anyone.
    function reconcile(address token) external returns (uint256 released);

    function routes(address token) external view returns (Route memory);

    function pending(uint256 pendingId) external view returns (Pending memory);

    function nextPendingId() external view returns (uint256);

    /// @notice Amount of a token that is waiting in quarantine.
    function quarantined(address token) external view returns (uint256);
}
