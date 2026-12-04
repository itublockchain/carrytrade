// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {RegistryAuth} from "./base/RegistryAuth.sol";
import {IPriceModule} from "./interfaces/IPriceModule.sol";
import {IRegistry} from "./interfaces/IRegistry.sol";
import {ISwapPool, Pool} from "./interfaces/ISwapPool.sol";
import {Errors} from "./libraries/Errors.sol";
import {Events} from "./libraries/Events.sol";
import {MathLib} from "./libraries/MathLib.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title SwapPool
/// @notice Swaps a rate token against WUSDC and a funding unit against WUSDC. The price
/// comes from PriceModule, not from the pool's own reserve ratio.
/// @dev Why not a constant product pool: a rate token gains a little value every day.
/// A pool that prices from its reserves only learns about that when arbitrageurs take
/// tokens out cheaply, and the liquidity provider pays for it. A pool that reads the
/// oracle follows the fund value by itself.
///
/// There is no direct pool between two rate tokens or between JPYC and a rate token.
/// The path is always two swaps through WUSDC and CarryRouter makes them.
///
/// Demo scope: liquidity comes from the team, so addLiquidity and removeLiquidity are
/// owner only and there are no pool shares. The fee is flat, with a higher one while
/// the FX feed is on its off-hours source.
contract SwapPool is ISwapPool, RegistryAuth, ReentrancyGuard {
    using MathLib for uint256;
    using SafeCast for uint256;
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint16 public constant MAX_FEE_BPS = 1_000;

    IPriceModule public immutable priceModule;

    mapping(bytes32 => Pool) internal _pools;
    bytes32[] internal _poolIds;

    constructor(IPriceModule priceModule_, IRegistry registry_) RegistryAuth(registry_) {
        if (address(priceModule_) == address(0)) revert Errors.ZeroAddress();
        priceModule = priceModule_;
    }

    // ---- administration

    /// @inheritdoc ISwapPool
    function createPool(address baseToken, address quoteToken, uint16 feeBps, uint16 offHoursFeeBps)
        external
        onlyRole(Roles.CURATOR)
        returns (bytes32 id)
    {
        if (baseToken == quoteToken || feeBps > MAX_FEE_BPS || offHoursFeeBps > MAX_FEE_BPS) {
            revert Errors.InvalidParams();
        }
        if (!registry.isListed(baseToken)) revert Errors.AssetNotListed(baseToken);
        if (!registry.isListed(quoteToken)) revert Errors.AssetNotListed(quoteToken);

        id = poolId(baseToken, quoteToken);
        if (_pools[id].base != address(0)) revert Errors.PoolExists(id);

        _pools[id] = Pool({
            base: baseToken,
            quote: quoteToken,
            reserveBase: 0,
            reserveQuote: 0,
            feeBps: feeBps,
            offHoursFeeBps: offHoursFeeBps,
            paused: false
        });
        _poolIds.push(id);
        emit Events.PoolCreated(id, baseToken, quoteToken, feeBps, offHoursFeeBps);
    }

    /// @inheritdoc ISwapPool
    function addLiquidity(bytes32 id, uint256 baseIn, uint256 quoteIn) external onlyRole(Roles.OWNER) nonReentrant {
        Pool storage p = _pool(id);
        if (baseIn == 0 && quoteIn == 0) revert Errors.ZeroAmount();
        p.reserveBase += baseIn.toUint128();
        p.reserveQuote += quoteIn.toUint128();
        emit Events.LiquidityAdded(id, baseIn, quoteIn);
        if (baseIn != 0) IERC20(p.base).safeTransferFrom(msg.sender, address(this), baseIn);
        if (quoteIn != 0) IERC20(p.quote).safeTransferFrom(msg.sender, address(this), quoteIn);
    }

    /// @inheritdoc ISwapPool
    function removeLiquidity(bytes32 id, uint256 baseOut, uint256 quoteOut)
        external
        onlyRole(Roles.OWNER)
        nonReentrant
    {
        Pool storage p = _pool(id);
        if (baseOut == 0 && quoteOut == 0) revert Errors.ZeroAmount();
        if (baseOut > p.reserveBase || quoteOut > p.reserveQuote) revert Errors.InsufficientLiquidity();
        p.reserveBase -= uint128(baseOut);
        p.reserveQuote -= uint128(quoteOut);
        emit Events.LiquidityRemoved(id, baseOut, quoteOut);
        if (baseOut != 0) IERC20(p.base).safeTransfer(msg.sender, baseOut);
        if (quoteOut != 0) IERC20(p.quote).safeTransfer(msg.sender, quoteOut);
    }

    /// @inheritdoc ISwapPool
    /// @dev A guardian can pause. Only the owner can lift a pause.
    function setPaused(bytes32 id, bool paused) external {
        _checkPauser(paused);
        _pool(id).paused = paused;
        emit Events.PoolPausedSet(id, paused);
    }

    // ---- swaps

    /// @inheritdoc ISwapPool
    /// @dev For a permissioned base token the side that ends up giving or receiving
    /// the token must be on its access list.
    function swapExactIn(bytes32 id, address tokenIn, uint256 amountIn, uint256 minOut, address to)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        Pool storage p = _pool(id);
        if (p.paused) revert Errors.PoolPaused(id);
        if (amountIn == 0) revert Errors.ZeroAmount();
        if (to == address(0)) revert Errors.ZeroAddress();

        address tokenOut;
        (tokenOut, amountOut) = _quote(p, tokenIn, amountIn);

        bool baseIn = tokenIn == p.base;
        address holder = baseIn ? msg.sender : to;
        if (!registry.isAllowed(p.base, holder)) revert Errors.NotAllowed(holder);

        if (amountOut > (baseIn ? p.reserveQuote : p.reserveBase)) revert Errors.InsufficientLiquidity();
        if (amountOut < minOut) revert Errors.Slippage();

        if (baseIn) {
            p.reserveBase += amountIn.toUint128();
            p.reserveQuote -= uint128(amountOut);
        } else {
            p.reserveQuote += amountIn.toUint128();
            p.reserveBase -= uint128(amountOut);
        }

        emit Events.Swap(id, tokenIn, amountIn, amountOut, to);
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenOut).safeTransfer(to, amountOut);
    }

    /// @inheritdoc ISwapPool
    /// @dev A price quote. It does not look at the reserves.
    function quote(bytes32 id, address tokenIn, uint256 amountIn) external view returns (uint256 amountOut) {
        (, amountOut) = _quote(_pool(id), tokenIn, amountIn);
    }

    /// @inheritdoc ISwapPool
    /// @dev Inverse of the swap formula with both divisions rounded up. Can overshoot
    /// the requested output by a few wei, never undershoot.
    function quoteExactOut(bytes32 id, address tokenOut, uint256 amountOut) external view returns (uint256 amountIn) {
        Pool storage p = _pool(id);
        address tokenIn = _other(p, tokenOut);
        (uint256 priceIn, bool offIn) = priceModule.getPrice(tokenIn);
        (uint256 priceOut, bool offOut) = priceModule.getPrice(tokenOut);
        uint256 fee = offIn || offOut ? p.offHoursFeeBps : p.feeBps;
        amountIn = amountOut.mulDivUp(BPS, BPS - fee).mulDivUp(priceOut, priceIn);
    }

    // ---- views

    /// @inheritdoc ISwapPool
    function pools(bytes32 id) external view returns (Pool memory) {
        return _pools[id];
    }

    /// @inheritdoc ISwapPool
    function poolId(address baseToken, address quoteToken) public pure returns (bytes32) {
        return keccak256(abi.encode(baseToken, quoteToken));
    }

    /// @inheritdoc ISwapPool
    function allPools() external view returns (bytes32[] memory) {
        return _poolIds;
    }

    // ---- internals

    function _pool(bytes32 id) internal view returns (Pool storage p) {
        p = _pools[id];
        if (p.base == address(0)) revert Errors.PoolNotFound(id);
    }

    function _other(Pool storage p, address token) internal view returns (address) {
        if (token == p.base) return p.quote;
        if (token == p.quote) return p.base;
        revert Errors.InvalidParams();
    }

    /// @dev amountOut = amountIn x priceIn / priceOut x (10000 - fee) / 10000. The fee
    /// stays in the pool. It is higher off-hours, when the price is less reliable.
    function _quote(Pool storage p, address tokenIn, uint256 amountIn)
        internal
        view
        returns (address tokenOut, uint256 amountOut)
    {
        tokenOut = _other(p, tokenIn);
        (uint256 priceIn, bool offIn) = priceModule.getPrice(tokenIn);
        (uint256 priceOut, bool offOut) = priceModule.getPrice(tokenOut);
        uint256 fee = offIn || offOut ? p.offHoursFeeBps : p.feeBps;
        amountOut = amountIn.mulDivDown(priceIn, priceOut).mulDivDown(BPS - fee, BPS);
    }
}
