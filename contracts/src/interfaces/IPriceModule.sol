// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @notice Where an FX observation comes from. Market is institutional data during
/// market hours, OffHours is the exchange average used on weekends and at night.
enum FxSource {
    Market,
    OffHours
}

/// @notice Price configuration of one token.
struct Feeds {
    bytes32 navFeedId; // 0 means the fund value is 1
    bytes32 fxFeedId; // 0 means the FX rate is 1, a dollar token
    uint40 navMaxAge; // 36 hours
    uint40 fxMaxAgeMarket; // 10 minutes
    uint40 fxMaxAgeOffHours; // 60 minutes
    uint64 maxJump; // 0.05e18
}

/// @notice Latest accepted value of one feed.
struct Observation {
    uint128 value;
    uint40 timestamp;
    FxSource source;
}

/// @notice One signed value inside an update payload.
struct Update {
    bytes32 feedId;
    uint128 value;
    uint40 timestamp;
    FxSource source;
}

interface IPriceModule {
    function setFeeds(address token, Feeds calldata f) external;

    function setSigner(address signer, bool allowed) external;

    /// @notice Verifies and stores signed observations.
    /// @param payload abi.encode(Update[] updates, bytes[] signatures)
    function update(bytes calldata payload) external;

    /// @notice Dollar price of one whole token, 1e18 scaled. Reverts if any feed is stale.
    /// @return price nav x fx / 1e18
    /// @return offHours True while the FX feed is on its off-hours source.
    function getPrice(address token) external view returns (uint256 price, bool offHours);

    /// @notice Same as getPrice but never reverts. Staleness is returned as a flag and
    /// `oldest` is the timestamp of the older of the two observations.
    function peek(address token) external view returns (uint256 price, uint40 oldest, bool offHours, bool stale);

    /// @notice Digest a signer has to sign for an update on this chain and this contract.
    function digest(Update calldata u) external view returns (bytes32);

    function feeds(address token) external view returns (Feeds memory);

    function latest(bytes32 feedId) external view returns (Observation memory);

    function isSigner(address signer) external view returns (bool);

    /// @notice Largest relative move a single update of this feed may make, 1e18 scaled.
    function maxJumpOf(bytes32 feedId) external view returns (uint64);
}
