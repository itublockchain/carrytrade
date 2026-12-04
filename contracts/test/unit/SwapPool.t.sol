// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {AccessList as IssuerAccessList} from "../../src/AccessList.sol";
import {SwapPool} from "../../src/SwapPool.sol";
import {FxSource, IPriceModule} from "../../src/interfaces/IPriceModule.sol";
import {Asset, IRegistry} from "../../src/interfaces/IRegistry.sol";
import {Pool} from "../../src/interfaces/ISwapPool.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {MockYieldToken} from "../../src/mocks/MockYieldToken.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

contract SwapPoolTest is BaseTest {
    MockYieldToken internal real;

    function setUp() public override {
        super.setUp();
        vm.startPrank(admin);
        real = new MockYieldToken("Carrywall Real Rate Token", "cBRL");
        registry.register(address(real), _asset("BRL", false));
        vm.stopPrank();
        _seedPools();
    }

    function _approvePool(address who) internal {
        vm.startPrank(who);
        wusdc.approve(address(pool), type(uint256).max);
        lira.approve(address(pool), type(uint256).max);
        yen.approve(address(pool), type(uint256).max);
        vm.stopPrank();
    }

    // ---- createPool

    function test_createPool() public {
        bytes32 expectedId = keccak256(abi.encode(address(real), address(wusdc)));
        vm.expectEmit(address(pool));
        emit Events.PoolCreated(expectedId, address(real), address(wusdc), 10, 50);
        vm.prank(admin);
        bytes32 id = pool.createPool(address(real), address(wusdc), 10, 50);

        assertEq(id, expectedId);
        assertEq(id, pool.poolId(address(real), address(wusdc)));
        Pool memory p = pool.pools(id);
        assertEq(p.base, address(real));
        assertEq(p.quote, address(wusdc));
        assertEq(p.reserveBase, 0);
        assertEq(p.reserveQuote, 0);
        assertEq(p.feeBps, 10);
        assertEq(p.offHoursFeeBps, 50);
        assertFalse(p.paused);

        bytes32[] memory all = pool.allPools();
        assertEq(all.length, 3);
        assertEq(all[0], liraPool);
        assertEq(all[1], yenPool);
        assertEq(all[2], id);
    }

    function test_createPool_guards() public {
        vm.prank(guardian);
        vm.expectRevert(Errors.NotAuthorized.selector);
        pool.createPool(address(real), address(wusdc), 10, 50);

        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.createPool(address(real), address(real), 10, 50);
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.createPool(address(real), address(wusdc), 1_001, 50);
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.createPool(address(real), address(wusdc), 10, 1_001);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, stranger));
        pool.createPool(stranger, address(wusdc), 10, 50);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, stranger));
        pool.createPool(address(real), stranger, 10, 50);
        vm.expectRevert(abi.encodeWithSelector(Errors.PoolExists.selector, liraPool));
        pool.createPool(address(lira), address(wusdc), 10, 50);
        vm.stopPrank();
    }

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new SwapPool(IPriceModule(address(0)), registry);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new SwapPool(priceModule, IRegistry(address(0)));
    }

    // ---- liquidity

    function test_addLiquidity() public {
        _mint(address(lira), admin, 1_000e18);
        _mintWusdc(admin, 25e18);
        Pool memory before = pool.pools(liraPool);

        vm.expectEmit(address(pool));
        emit Events.LiquidityAdded(liraPool, 1_000e18, 25e18);
        vm.prank(admin);
        pool.addLiquidity(liraPool, 1_000e18, 25e18);

        Pool memory p = pool.pools(liraPool);
        assertEq(p.reserveBase, before.reserveBase + 1_000e18);
        assertEq(p.reserveQuote, before.reserveQuote + 25e18);
        assertEq(lira.balanceOf(address(pool)), p.reserveBase);
    }

    function test_removeLiquidity() public {
        Pool memory before = pool.pools(liraPool);
        vm.expectEmit(address(pool));
        emit Events.LiquidityRemoved(liraPool, 1_000e18, 0);
        vm.prank(admin);
        pool.removeLiquidity(liraPool, 1_000e18, 0);

        assertEq(pool.pools(liraPool).reserveBase, before.reserveBase - 1_000e18);
        assertEq(lira.balanceOf(admin), 1_000e18);
    }

    /// In the demo the liquidity is the team's own.
    function test_liquidity_ownerOnly() public {
        _mintWusdc(stranger, 1e18);
        _approvePool(stranger);
        vm.startPrank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        pool.addLiquidity(liraPool, 0, 1e18);
        vm.expectRevert(Errors.NotAuthorized.selector);
        pool.removeLiquidity(liraPool, 0, 1e18);
        vm.stopPrank();
    }

    function test_liquidity_guards() public {
        vm.startPrank(admin);
        vm.expectRevert(Errors.ZeroAmount.selector);
        pool.addLiquidity(liraPool, 0, 0);
        vm.expectRevert(Errors.ZeroAmount.selector);
        pool.removeLiquidity(liraPool, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(Errors.PoolNotFound.selector, bytes32(0)));
        pool.addLiquidity(bytes32(0), 1, 1);
        vm.expectRevert(Errors.InsufficientLiquidity.selector);
        pool.removeLiquidity(liraPool, 100_000_000e18 + 1, 0);
        vm.expectRevert(Errors.InsufficientLiquidity.selector);
        pool.removeLiquidity(liraPool, 0, 2_000_000e18 + 1);
        vm.stopPrank();
    }

    // ---- swaps

    /// 1,000 WUSDC at 0.025 dollar per token with a 0.10% fee: 39,960 tokens.
    function test_swap_quoteToBase() public {
        _mintWusdc(alice, 1_000e18);
        _approvePool(alice);
        Pool memory before = pool.pools(liraPool);
        assertEq(pool.quote(liraPool, address(wusdc), 1_000e18), 39_960e18);

        vm.expectEmit(address(pool));
        emit Events.Swap(liraPool, address(wusdc), 1_000e18, 39_960e18, bob);
        vm.prank(alice);
        uint256 out = pool.swapExactIn(liraPool, address(wusdc), 1_000e18, 39_960e18, bob);

        assertEq(out, 39_960e18);
        assertEq(lira.balanceOf(bob), 39_960e18);
        assertEq(wusdc.balanceOf(alice), 0);
        Pool memory p = pool.pools(liraPool);
        assertEq(p.reserveQuote, before.reserveQuote + 1_000e18);
        assertEq(p.reserveBase, before.reserveBase - 39_960e18);
    }

    /// 40,000 tokens at 0.025 with a 0.10% fee: 999 WUSDC. The fee stays in the pool.
    function test_swap_baseToQuote() public {
        _mint(address(lira), alice, 40_000e18);
        _approvePool(alice);
        Pool memory before = pool.pools(liraPool);

        vm.prank(alice);
        uint256 out = pool.swapExactIn(liraPool, address(lira), 40_000e18, 0, alice);

        assertEq(out, 999e18);
        assertEq(wusdc.balanceOf(alice), 999e18);
        Pool memory p = pool.pools(liraPool);
        assertEq(p.reserveBase, before.reserveBase + 40_000e18);
        assertEq(p.reserveQuote, before.reserveQuote - 999e18);
    }

    /// The pool follows the fund value by itself: tomorrow the same tokens buy more dollars.
    function test_swap_followsTheOracle() public {
        uint256 today = pool.quote(liraPool, address(lira), 40_000e18);
        nav = 1.2012e18;
        _pushPrices();
        uint256 tomorrow = pool.quote(liraPool, address(lira), 40_000e18);
        assertEq(tomorrow, today * 1.2012e18 / 1.2e18);

        nav = NAV_LIRA_0;
        _setLiraPrice(0.02e18);
        assertEq(pool.quote(liraPool, address(lira), 40_000e18), 799.2e18);
    }

    /// Off-hours the fee is 0.50%, the price is less reliable.
    function test_swap_offHoursFee() public {
        _setFxSource(FxSource.OffHours);
        assertEq(pool.quote(liraPool, address(wusdc), 1_000e18), 39_800e18);
        assertEq(pool.quote(liraPool, address(lira), 40_000e18), 995e18);
        assertEq(pool.quote(yenPool, address(wusdc), 64e18), 9_950e18);
    }

    function test_swap_slippage() public {
        _mintWusdc(alice, 1_000e18);
        _approvePool(alice);
        vm.prank(alice);
        vm.expectRevert(Errors.Slippage.selector);
        pool.swapExactIn(liraPool, address(wusdc), 1_000e18, 39_960e18 + 1, alice);
    }

    function test_swap_insufficientLiquidity() public {
        vm.prank(admin);
        pool.removeLiquidity(liraPool, 100_000_000e18 - 39_959e18, 0);
        _mintWusdc(alice, 1_000e18);
        _approvePool(alice);
        vm.prank(alice);
        vm.expectRevert(Errors.InsufficientLiquidity.selector);
        pool.swapExactIn(liraPool, address(wusdc), 1_000e18, 0, alice);
    }

    function test_swap_guards() public {
        _mintWusdc(alice, 1_000e18);
        _approvePool(alice);
        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        pool.swapExactIn(liraPool, address(wusdc), 0, 0, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        pool.swapExactIn(liraPool, address(wusdc), 1e18, 0, address(0));
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.swapExactIn(liraPool, address(yen), 1e18, 0, alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.PoolNotFound.selector, bytes32(0)));
        pool.swapExactIn(bytes32(0), address(wusdc), 1e18, 0, alice);
        vm.stopPrank();
    }

    function test_swap_needsAFreshPrice() public {
        _mintWusdc(alice, 1_000e18);
        _approvePool(alice);
        skip(11 minutes);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        pool.swapExactIn(liraPool, address(wusdc), 1_000e18, 0, alice);
    }

    function test_pause_stopsSwapsNotWithdrawals() public {
        vm.expectEmit(address(pool));
        emit Events.PoolPausedSet(liraPool, true);
        vm.prank(guardian);
        pool.setPaused(liraPool, true);

        _mintWusdc(alice, 1_000e18);
        _approvePool(alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.PoolPaused.selector, liraPool));
        pool.swapExactIn(liraPool, address(wusdc), 1_000e18, 0, alice);

        vm.prank(admin);
        pool.removeLiquidity(liraPool, 1e18, 1e18);

        vm.prank(guardian);
        vm.expectRevert(Errors.NotAuthorized.selector);
        pool.setPaused(liraPool, false);
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        pool.setPaused(liraPool, true);

        vm.prank(admin);
        pool.setPaused(liraPool, false);
        vm.prank(alice);
        pool.swapExactIn(liraPool, address(wusdc), 1_000e18, 0, alice);
    }

    // ---- exact output

    function test_quoteExactOut_isTheInverseOfQuote() public view {
        uint256 amountIn = pool.quoteExactOut(liraPool, address(lira), 39_960e18);
        assertEq(amountIn, 1_000e18);
        assertGe(pool.quote(liraPool, address(wusdc), amountIn), 39_960e18);

        amountIn = pool.quoteExactOut(liraPool, address(wusdc), 999e18);
        assertEq(amountIn, 40_000e18);
    }

    function test_quoteExactOut_guards() public {
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.quoteExactOut(liraPool, address(yen), 1e18);
        vm.expectRevert(abi.encodeWithSelector(Errors.PoolNotFound.selector, bytes32(0)));
        pool.quoteExactOut(bytes32(0), address(lira), 1e18);
    }

    function testFuzz_quoteExactOut_neverUndershoots(uint256 amountOut, uint256 price, bool buyBase) public {
        amountOut = bound(amountOut, 1, 1_000_000e18);
        price = bound(price, 0.015e18, 0.035e18);
        _setLiraPriceApprox(price);

        address tokenOut = buyBase ? address(lira) : address(wusdc);
        address tokenIn = buyBase ? address(wusdc) : address(lira);
        uint256 amountIn = pool.quoteExactOut(liraPool, tokenOut, amountOut);
        uint256 got = pool.quote(liraPool, tokenIn, amountIn);
        assertGe(got, amountOut);
        // one unit less of input must not be enough, give or take the rounding of two divisions
        if (amountIn > 2) assertLe(pool.quote(liraPool, tokenIn, amountIn - 2), amountOut);
    }

    // ---- permissioned base token

    /// A permissioned pool only deals with addresses on the issuer's list.
    function test_permissioned_poolChecksTheList() public {
        address issuer = makeAddr("issuer");
        IssuerAccessList list = new IssuerAccessList(issuer);
        vm.startPrank(admin);
        MockYieldToken token = new MockYieldToken("Permissioned Rate Token", "pTRY");
        Asset memory a = _asset("TRY", false);
        a.issuer = issuer;
        a.permissioned = true;
        a.accessList = address(list);
        registry.register(address(token), a);
        priceModule.setFeeds(address(token), _feeds(NAV_LIRA, FX_TRY));
        bytes32 id = pool.createPool(address(token), address(wusdc), 10, 50);
        token.mint(admin, 1_000_000e18);
        token.approve(address(pool), type(uint256).max);
        pool.addLiquidity(id, 1_000_000e18, 0);
        vm.stopPrank();

        _mintWusdc(alice, 2_000e18);
        _approvePool(alice);

        // buying: the receiver has to be listed
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAllowed.selector, alice));
        pool.swapExactIn(id, address(wusdc), 1_000e18, 0, alice);

        vm.prank(issuer);
        list.setAllowed(alice, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAllowed.selector, bob));
        pool.swapExactIn(id, address(wusdc), 1_000e18, 0, bob);
        vm.prank(alice);
        uint256 out = pool.swapExactIn(id, address(wusdc), 1_000e18, 0, alice);

        // selling: the seller has to be listed, the receiver of the dollars does not
        vm.prank(alice);
        token.approve(address(pool), type(uint256).max);
        vm.prank(alice);
        pool.swapExactIn(id, address(token), out / 2, 0, stranger);
        assertGt(wusdc.balanceOf(stranger), 0);

        vm.prank(issuer);
        list.setAllowed(alice, false);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAllowed.selector, alice));
        pool.swapExactIn(id, address(token), out / 2, 0, alice);
    }
}
