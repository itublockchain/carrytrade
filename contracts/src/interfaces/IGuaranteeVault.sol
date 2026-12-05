// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @notice Stablecoin bond of one issuer.
struct Bond {
    uint128 amount;
    uint128 required; // 5% of the mint cap, at least 50 thousand dollar
    uint40 exitRequestedAt; // 0 if no exit was requested
}

enum ClaimStatus {
    Raised,
    Disputed,
    Executed,
    Cancelled
}

/// @notice A demand against an issuer's bond.
struct Claim {
    address issuer;
    address asset; // the token the shortfall is about
    uint128 amount;
    uint40 raisedAt;
    ClaimStatus status;
}

/// @notice Holds the issuers' bonds and the insurance fund.
interface IGuaranteeVault {
    // ---- bonds

    function depositBond(uint256 amount) external;

    function requestExit() external;

    function cancelExit() external;

    /// @notice Excess above the requirement at any time, everything 30 days after an exit request.
    /// Nothing while a claim against the issuer is open.
    function withdrawBond(uint256 amount, address receiver) external;

    function setRequired(address issuer, uint128 required) external;

    // ---- insurance fund

    /// @notice Adds to the insurance balance of a token. Open to anyone.
    function fund(address token, uint256 amount) external;

    /// @notice Turns the protocol fee shares the vault holds in a market into insurance.
    function harvest(bytes32 marketId, uint256 maxShares) external returns (uint256 assets);

    /// @notice Only MarketEngine. Pays bad debt from the insurance balance of the market's
    /// debt token and returns how much it could pay.
    function coverBadDebt(bytes32 marketId, uint256 amount) external returns (uint256 covered);

    /// @notice Only MarketEngine. Books a liquidation premium share it has just transferred.
    function onInsuranceReceived(address token, uint256 amount) external;

    // ---- claims

    function raiseClaim(address issuer, address asset, uint128 amount) external returns (uint256 id);

    function disputeClaim(uint256 id) external;

    function resolveDispute(uint256 id, bool uphold) external;

    function cancelClaim(uint256 id) external;

    /// @notice Open to anyone once the dispute window has passed.
    function executeClaim(uint256 id) external;

    // ---- views

    function bonds(address issuer) external view returns (Bond memory);

    function insurance(address token) external view returns (uint256);

    function claims(uint256 id) external view returns (Claim memory);

    function claimCount() external view returns (uint256);

    function openClaims(address issuer) external view returns (uint256);

    /// @notice True while the bond covers the requirement and no exit is under way.
    function isBonded(address issuer) external view returns (bool);

    /// @notice Bond an issuer needs for a mint cap worth `mintCapValue` dollars.
    function requiredFor(uint256 mintCapValue) external pure returns (uint256);
}
