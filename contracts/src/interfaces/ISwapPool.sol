// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @notice One pool. The price comes from PriceModule, the reserves only bound how
/// much can be taken out.
struct Pool {
    address base; // rate token or funding unit
    address quote; // always WUSDC
    uint128 reserveBase;
    uint128 reserveQuote;
    uint16 feeBps; // 10
    uint16 offHoursFeeBps; // 50
    bool paused;
}

/// @notice Swaps a rate token or a funding unit against WUSDC at the oracle price.
interface ISwapPool {
    function createPool(address baseToken, address quoteToken, uint16 feeBps, uint16 offHoursFeeBps)
        external
        returns (bytes32 poolId);

    function addLiquidity(bytes32 poolId, uint256 baseIn, uint256 quoteIn) external;

    function removeLiquidity(bytes32 poolId, uint256 baseOut, uint256 quoteOut) external;

    function setPaused(bytes32 poolId, bool paused) external;

    /// @notice amountOut = amountIn x priceIn / priceOut x (10000 - fee) / 10000
    function swapExactIn(bytes32 poolId, address tokenIn, uint256 amountIn, uint256 minOut, address to)
        external
        returns (uint256 amountOut);

    function quote(bytes32 poolId, address tokenIn, uint256 amountIn) external view returns (uint256 amountOut);

    /// @notice Smallest input that returns at least amountOut of tokenOut from swapExactIn.
    function quoteExactOut(bytes32 poolId, address tokenOut, uint256 amountOut)
        external
        view
        returns (uint256 amountIn);

    function pools(bytes32 poolId) external view returns (Pool memory);

    /// @notice keccak256(abi.encode(baseToken, quoteToken))
    function poolId(address baseToken, address quoteToken) external pure returns (bytes32);

    function allPools() external view returns (bytes32[] memory);
}
