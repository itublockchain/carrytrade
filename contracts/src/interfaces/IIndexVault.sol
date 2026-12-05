// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

/// @notice One rate token of the basket.
struct Component {
    address token;
    bytes32 poolId; // its pool against the vault's asset
    uint16 targetBps; // the weights add up to 10000
}

/// @notice A basket of rate tokens behind one share token. ERC-4626 with WUSDC as the
/// asset. Deposits and redemptions go through deposit and redeem. mint and withdraw are
/// switched off: maxMint and maxWithdraw return 0.
interface IIndexVault is IERC4626 {
    /// @notice deposit with a fresh price and a floor on the shares received.
    function depositWithUpdate(uint256 assets, address receiver, uint256 minShares, bytes calldata priceUpdate)
        external
        returns (uint256 shares);

    /// @notice redeem with a fresh price and a floor on the WUSDC received.
    function redeemWithUpdate(
        uint256 shares,
        address receiver,
        address owner,
        uint256 minAssets,
        bytes calldata priceUpdate
    ) external returns (uint256 assets);

    /// @notice Hands over the tokens themselves instead of selling them. For a large
    /// exit, so the vault does not push the whole sale into the pools.
    function redeemInKind(uint256 shares, address receiver, address owner) external;

    /// @notice Sells what is above its target and buys what is below. One swap per
    /// component, each with its own floor. Allowed once a month, or earlier when a
    /// weight has drifted more than five points.
    function rebalance(uint256[] calldata minOuts) external;

    /// @notice Proposes new weights for the current components. They take effect 48 hours later.
    function setWeights(uint16[] calldata targetBps) external;

    function applyWeights() external;

    function cancelWeights() external;

    /// @notice Adds a rate token with a weight of zero. Its weight comes with setWeights.
    function addComponent(address token) external;

    function components() external view returns (Component[] memory);

    function pendingWeights() external view returns (uint16[] memory targetBps, uint40 effectiveAt);

    /// @notice True when rebalance may be called now.
    function rebalanceDue() external view returns (bool);
}
