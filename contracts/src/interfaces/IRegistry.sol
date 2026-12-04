// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

/// @notice How a token reaches the chain.
enum WrapModel {
    LockAndMint, // locked on the source chain, minted here
    NativeMint, // minted here directly by the issuer
    Synthetic // tracks NAV and FX, the underlying never moves
}

/// @notice Identity card of a token.
struct Asset {
    address issuer;
    bytes3 currency; // "TRY", "BRL", "MXN", "JPY", "USD"
    WrapModel model;
    bool isFunding; // funding unit or rate token
    bool permissioned;
    bool paused;
    uint128 mintCap;
    uint128 minted;
    uint128 dailyInflowCap;
    uint128 inflowToday;
    uint40 inflowDay;
    address accessList; // address(0) unless permissioned
}

/// @notice Token cards, mint caps, daily inflow limits and the role assignments
/// shared by MarketEngine and SwapPool.
interface IRegistry is IAccessControl {
    /// @notice Lists a token. minted, inflowToday and inflowDay of the input are ignored.
    function register(address token, Asset calldata a) external;

    function setCaps(address token, uint128 mintCap, uint128 dailyInflowCap) external;

    function setPaused(address token, bool paused) external;

    /// @notice Called by every path that mints a token on this chain, before minting.
    /// Enforces the pause, the mint cap and the daily inflow cap in one place.
    function consume(address token, uint256 amount) external;

    /// @notice Called when a token is burned. Lowers minted.
    function release(address token, uint256 amount) external;

    function isListed(address token) external view returns (bool);

    /// @notice Always true for an open token. For a permissioned one, asks its access list.
    function isAllowed(address token, address user) external view returns (bool);

    function all() external view returns (address[] memory);

    function assets(address token) external view returns (Asset memory);
}
