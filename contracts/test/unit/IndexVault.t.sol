// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {IndexVault} from "../../src/IndexVault.sol";
import {Component} from "../../src/interfaces/IIndexVault.sol";
import {FxSource, IPriceModule, Update} from "../../src/interfaces/IPriceModule.sol";
import {ISwapPool} from "../../src/interfaces/ISwapPool.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {MockYieldToken} from "../../src/mocks/MockYieldToken.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

/// @notice The sample basket of the technical design: 40% lira, 35% real, 25% peso.
contract IndexVaultTest is BaseTest {
    bytes32 internal constant NAV_REAL = keccak256("nav:mBRL");
    bytes32 internal constant FX_BRL = keccak256("fx:BRL/USD");
    bytes32 internal constant NAV_PESO = keccak256("nav:mMXN");
    bytes32 internal constant FX_MXN = keccak256("fx:MXN/USD");

    MockYieldToken internal real;
    MockYieldToken internal peso;
    bytes32 internal realPool;
    bytes32 internal pesoPool;
    IndexVault internal vault;
    address internal indexFees = makeAddr("indexFees");

    uint128 internal navReal = 1e18;
    uint128 internal fxBrl = 0.18e18;
    uint128 internal navPeso = 1e18;
    uint128 internal fxMxn = 0.055e18;

    function setUp() public override {
        super.setUp();
        vm.startPrank(admin);
        real = new MockYieldToken("Mock Real Rate Token", "mBRL");
        peso = new MockYieldToken("Mock Peso Rate Token", "mMXN");
        registry.register(address(real), _asset("BRL", false));
        registry.register(address(peso), _asset("MXN", false));
        priceModule.setFeeds(address(real), _feeds(NAV_REAL, FX_BRL));
        priceModule.setFeeds(address(peso), _feeds(NAV_PESO, FX_MXN));
        realPool = pool.createPool(address(real), address(wusdc), 10, 50);
        pesoPool = pool.createPool(address(peso), address(wusdc), 10, 50);

        real.mint(admin, 50_000_000e18);
        peso.mint(admin, 100_000_000e18);
        real.approve(address(pool), type(uint256).max);
        peso.approve(address(pool), type(uint256).max);
        vm.stopPrank();
        _seedPools();
        _mintWusdc(admin, 4_000_000e18);
        vm.startPrank(admin);
        pool.addLiquidity(realPool, 50_000_000e18, 2_000_000e18);
        pool.addLiquidity(pesoPool, 100_000_000e18, 2_000_000e18);
        vm.stopPrank();
        _pushPrices();

        vault = _newVault(_tokens(), _weights(4000, 3500, 2500));
    }

    function _extraUpdates(uint40 ts) internal view override returns (Update[] memory updates) {
        updates = new Update[](4);
        updates[0] = Update({feedId: NAV_REAL, value: navReal, timestamp: ts, source: FxSource.Market});
        updates[1] = Update({feedId: FX_BRL, value: fxBrl, timestamp: ts, source: fxSource});
        updates[2] = Update({feedId: NAV_PESO, value: navPeso, timestamp: ts, source: FxSource.Market});
        updates[3] = Update({feedId: FX_MXN, value: fxMxn, timestamp: ts, source: fxSource});
    }

    function _tokens() internal view returns (address[] memory tokens) {
        tokens = new address[](3);
        tokens[0] = address(lira);
        tokens[1] = address(real);
        tokens[2] = address(peso);
    }

    function _weights(uint16 a, uint16 b, uint16 c) internal pure returns (uint16[] memory w) {
        w = new uint16[](3);
        w[0] = a;
        w[1] = b;
        w[2] = c;
    }

    function _newVault(address[] memory tokens, uint16[] memory weights) internal returns (IndexVault) {
        return new IndexVault(
            registry,
            priceModule,
            pool,
            IERC20(address(wusdc)),
            "Carrywall Carry Index",
            "CARRY",
            indexFees,
            50,
            tokens,
            weights
        );
    }

    function _deposit(address who, uint256 assets) internal returns (uint256 shares) {
        _mintWusdc(who, assets);
        vm.startPrank(who);
        wusdc.approve(address(vault), type(uint256).max);
        shares = vault.deposit(assets, who);
        vm.stopPrank();
    }

    /// ERC-4626: a preview never promises more than the call delivers. Here it can be
    /// short by a wei per component, the rounding of valuing each token on its own.
    function _assertPreview(uint256 actual, uint256 preview) internal pure {
        assertGe(actual, preview, "the preview promised too much");
        assertLe(actual - preview, 4, "the preview is too far off");
    }

    /// Dollar value of one whole share, 1e18 scaled.
    function _sharePrice() internal view returns (uint256) {
        return vault.totalAssets() * 1e18 / vault.totalSupply();
    }

    function _weightOf(address token) internal view returns (uint256) {
        (uint256 price,) = priceModule.getPrice(token);
        return IERC20(token).balanceOf(address(vault)) * price / 1e18 * 10_000 / vault.totalAssets();
    }

    // =========================================================================
    // construction
    // =========================================================================

    function test_constructor() public view {
        Component[] memory c = vault.components();
        assertEq(c.length, 3);
        assertEq(c[0].token, address(lira));
        assertEq(c[0].poolId, liraPool);
        assertEq(c[0].targetBps, 4000);
        assertEq(c[1].token, address(real));
        assertEq(c[1].targetBps, 3500);
        assertEq(c[2].token, address(peso));
        assertEq(c[2].targetBps, 2500);

        assertEq(vault.asset(), address(wusdc));
        assertEq(vault.symbol(), "CARRY");
        assertEq(vault.decimals(), 18);
        assertEq(vault.managementFeeBps(), 50);
        assertEq(vault.feeRecipient(), indexFees);
        assertEq(vault.lastRebalance(), block.timestamp);
        assertEq(vault.totalAssets(), 0);
    }

    function test_constructor_weightsAddUpToOneHundredPercent() public {
        address[] memory tokens = _tokens();
        vm.expectRevert(Errors.InvalidWeights.selector);
        _newVault(tokens, _weights(4000, 3500, 2400));
    }

    /// No single currency above 40% of the basket.
    function test_constructor_currencyCeiling() public {
        address[] memory tokens = _tokens();
        vm.expectRevert(Errors.InvalidWeights.selector);
        _newVault(tokens, _weights(4001, 3500, 2499));

        // two tokens of the same currency share one ceiling
        vm.startPrank(admin);
        MockYieldToken lira2 = new MockYieldToken("Second Lira Rate Token", "mTRY2");
        registry.register(address(lira2), _asset("TRY", false));
        priceModule.setFeeds(address(lira2), _feeds(NAV_LIRA, FX_TRY));
        pool.createPool(address(lira2), address(wusdc), 10, 50);
        vm.stopPrank();

        address[] memory four = new address[](4);
        four[0] = address(lira);
        four[1] = address(lira2);
        four[2] = address(real);
        four[3] = address(peso);
        uint16[] memory w = new uint16[](4);
        (w[0], w[1], w[2], w[3]) = (2500, 2500, 2500, 2500);
        vm.expectRevert(Errors.InvalidWeights.selector);
        _newVault(four, w);
        (w[0], w[1], w[2], w[3]) = (2000, 2000, 3500, 2500);
        _newVault(four, w);
    }

    function test_constructor_componentRules() public {
        address[] memory tokens = _tokens();
        uint16[] memory w = _weights(4000, 3500, 2500);

        tokens[2] = address(yen); // a funding unit is not a rate token
        vm.expectRevert(Errors.InvalidParams.selector);
        _newVault(tokens, w);

        tokens[2] = stranger;
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, stranger));
        _newVault(tokens, w);

        tokens[2] = address(real);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetExists.selector, address(real)));
        _newVault(tokens, w);

        // a registered rate token without a pool
        vm.startPrank(admin);
        MockYieldToken orphan = new MockYieldToken("No Pool", "NOPOOL");
        registry.register(address(orphan), _asset("COP", false));
        vm.stopPrank();
        tokens[2] = address(orphan);
        vm.expectRevert(
            abi.encodeWithSelector(Errors.PoolNotFound.selector, pool.poolId(address(orphan), address(wusdc)))
        );
        _newVault(tokens, w);
    }

    function test_constructor_guards() public {
        address[] memory tokens = _tokens();
        uint16[] memory w = _weights(4000, 3500, 2500);
        IERC20 asset = IERC20(address(wusdc));

        vm.expectRevert(Errors.ZeroAddress.selector);
        new IndexVault(registry, IPriceModule(address(0)), pool, asset, "n", "s", indexFees, 50, tokens, w);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new IndexVault(registry, priceModule, ISwapPool(address(0)), asset, "n", "s", indexFees, 50, tokens, w);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new IndexVault(registry, priceModule, pool, asset, "n", "s", address(0), 50, tokens, w);
        vm.expectRevert(Errors.InvalidParams.selector);
        new IndexVault(registry, priceModule, pool, asset, "n", "s", indexFees, 201, tokens, w);
        vm.expectRevert(Errors.InvalidParams.selector);
        new IndexVault(registry, priceModule, pool, asset, "n", "s", indexFees, 50, tokens, new uint16[](2));
    }

    // =========================================================================
    // deposit
    // =========================================================================

    /// 10,000 dollar in: 4,000 of lira, 3,500 of real, 2,500 of peso, each less the swap fee.
    function test_deposit_buysTheBasketByWeight() public {
        _mintWusdc(alice, 10_000e18);
        vm.startPrank(alice);
        wusdc.approve(address(vault), type(uint256).max);
        uint256 preview = vault.previewDeposit(10_000e18);

        vm.expectEmit(true, true, false, false, address(vault));
        emit IERC4626.Deposit(alice, alice, 10_000e18, 0);
        uint256 shares = vault.deposit(10_000e18, alice);
        vm.stopPrank();

        // one share per dollar that arrived in the basket, give or take a wei of rounding per token
        assertApproxEqAbs(shares, 9990e18, 3);
        _assertPreview(shares, preview);
        assertEq(vault.balanceOf(alice), shares);
        assertEq(vault.totalAssets(), shares);
        assertEq(wusdc.balanceOf(alice), 0);
        assertEq(wusdc.balanceOf(address(vault)), 0);

        assertEq(lira.balanceOf(address(vault)), 4000e18 * 999 / 1000 * 40);
        assertApproxEqAbs(real.balanceOf(address(vault)), uint256(3500e18) * 999 / 1000 * 100 / 18, 2);
        assertApproxEqAbs(peso.balanceOf(address(vault)), uint256(2500e18) * 999 / 1000 * 1000 / 55, 2);
        assertEq(_weightOf(address(lira)), 4000);
        assertApproxEqAbs(_weightOf(address(real)), 3500, 1);
        assertApproxEqAbs(_weightOf(address(peso)), 2500, 1);
    }

    /// Whoever enters pays the cost of entering. The holders' share price does not fall.
    function test_deposit_doesNotDiluteHolders() public {
        _deposit(alice, 10_000e18);
        uint256 priceBefore = _sharePrice();
        uint256 aliceValue = vault.convertToAssets(vault.balanceOf(alice));

        uint256 preview = vault.previewDeposit(50_000e18);
        uint256 shares = _deposit(bob, 50_000e18);

        _assertPreview(shares, preview);
        assertGe(_sharePrice(), priceBefore);
        assertGe(vault.convertToAssets(vault.balanceOf(alice)), aliceValue);
        // bob got the value he added: 50,000 less 0.10%
        assertApproxEqAbs(vault.convertToAssets(shares), 49_950e18, 1e6);
    }

    function test_deposit_guards() public {
        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.deposit(0, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        vault.deposit(1e18, address(0));
        vm.stopPrank();
    }

    /// The vault prices with PriceModule. A stale price stops it, a fresh payload starts it again.
    function test_deposit_needsAFreshPrice() public {
        _mintWusdc(alice, 10_000e18);
        vm.prank(alice);
        wusdc.approve(address(vault), type(uint256).max);
        skip(1 hours);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        vault.deposit(10_000e18, alice);

        bytes memory payload = _pricePayload();
        vm.prank(alice);
        uint256 shares = vault.depositWithUpdate(10_000e18, alice, 9989e18, payload);
        assertApproxEqAbs(shares, 9990e18, 3);
    }

    function test_depositWithUpdate_minShares() public {
        _mintWusdc(alice, 10_000e18);
        vm.startPrank(alice);
        wusdc.approve(address(vault), type(uint256).max);
        vm.expectRevert(Errors.Slippage.selector);
        vault.depositWithUpdate(10_000e18, alice, 9990e18 + 1, "");
        vault.depositWithUpdate(10_000e18, alice, 9989e18, "");
        vm.stopPrank();
    }

    /// Off-hours the pools charge 0.50%, and the preview already knows.
    function test_deposit_offHoursFee() public {
        _setFxSource(FxSource.OffHours);
        uint256 preview = vault.previewDeposit(10_000e18);
        uint256 shares = _deposit(alice, 10_000e18);
        assertApproxEqAbs(shares, 9950e18, 3);
        _assertPreview(shares, preview);
    }

    /// A deposit too small to be worth one share is refused, not swallowed.
    function test_deposit_dustThatBuysNoShare() public {
        _deposit(alice, 10_000e18);
        nav = 1.5e18; // the basket gained, a share is worth more than a dollar now
        _pushPrices();
        _mintWusdc(bob, 1);
        vm.startPrank(bob);
        wusdc.approve(address(vault), type(uint256).max);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.deposit(1, bob);
        vm.stopPrank();
    }

    function test_views_onAnEmptyVault() public view {
        assertEq(vault.previewRedeem(1e18), 0);
        assertEq(vault.convertToShares(1e18), 1e18);
        assertEq(vault.convertToAssets(1e18), 1e18);
        assertFalse(vault.rebalanceDue());
    }

    // =========================================================================
    // share price
    // =========================================================================

    /// Interest shows up as a rising share price, a weaker currency as a falling one.
    function test_sharePrice_followsFundValuesAndFx() public {
        _deposit(alice, 10_000e18);
        assertApproxEqAbs(_sharePrice(), 1e18, 1);

        // every fund value up 1%
        nav = 1.212e18;
        navReal = 1.01e18;
        navPeso = 1.01e18;
        _pushPrices();
        assertApproxEqAbs(_sharePrice(), 1.01e18, 1e6);

        // the lira loses 20%: 40% of the basket x 20%
        fxTry = fxTry * 8 / 10;
        _pushPrices();
        assertApproxEqAbs(_sharePrice(), 1.01e18 * 92 / 100, 1e6);
    }

    // =========================================================================
    // redeem
    // =========================================================================

    function test_redeem_sellsTheSameSliceOfEverything() public {
        uint256 shares = _deposit(alice, 10_000e18);
        uint256 preview = vault.previewRedeem(shares);

        vm.expectEmit(address(vault));
        emit IERC4626.Withdraw(alice, bob, alice, preview, shares);
        vm.prank(alice);
        uint256 assets = vault.redeem(shares, bob, alice);

        assertEq(assets, preview);
        // 9,990 dollar of tokens sold with a 0.10% fee
        assertApproxEqAbs(assets, 9990e18 * 999 / 1000, 1e6);
        assertEq(wusdc.balanceOf(bob), assets);
        assertEq(vault.totalSupply(), 0);
        assertEq(lira.balanceOf(address(vault)), 0);
        assertEq(real.balanceOf(address(vault)), 0);
        assertEq(peso.balanceOf(address(vault)), 0);
    }

    function test_redeem_partLeavesTheWeightsAlone() public {
        uint256 shares = _deposit(alice, 10_000e18);
        _deposit(bob, 30_000e18);
        uint256 priceBefore = _sharePrice();

        vm.prank(alice);
        vault.redeem(shares / 2, alice, alice);

        assertEq(vault.balanceOf(alice), shares - shares / 2);
        assertGe(_sharePrice(), priceBefore);
        assertApproxEqAbs(_weightOf(address(lira)), 4000, 1);
        assertApproxEqAbs(_weightOf(address(real)), 3500, 1);
    }

    function test_redeem_withAnAllowance() public {
        uint256 shares = _deposit(alice, 10_000e18);
        vm.prank(bob);
        vm.expectRevert();
        vault.redeem(shares, bob, alice);

        vm.prank(alice);
        vault.approve(bob, shares);
        vm.prank(bob);
        uint256 assets = vault.redeem(shares, bob, alice);
        assertEq(wusdc.balanceOf(bob), assets);
        assertEq(vault.allowance(alice, bob), 0);
    }

    function test_redeem_guards() public {
        uint256 shares = _deposit(alice, 10_000e18);
        vm.startPrank(alice);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.redeem(0, alice, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        vault.redeem(shares, address(0), alice);
        vm.expectRevert();
        vault.redeem(shares + 1, alice, alice);
        vm.expectRevert(Errors.Slippage.selector);
        vault.redeemWithUpdate(shares, alice, alice, 9990e18, "");
        vm.stopPrank();
    }

    function test_redeemWithUpdate_afterTheWeekend() public {
        uint256 shares = _deposit(alice, 10_000e18);
        skip(2 days);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(lira)));
        vault.redeem(shares, alice, alice);

        bytes memory payload = _pricePayload();
        vm.prank(alice);
        uint256 assets = vault.redeemWithUpdate(shares, alice, alice, 9900e18, payload);
        assertGt(assets, 9900e18);
    }

    /// A large exit can take the tokens themselves, so the vault does not load the sale onto the pools.
    function test_redeemInKind() public {
        uint256 shares = _deposit(alice, 10_000e18);
        uint256 liraHeld = lira.balanceOf(address(vault));
        uint256 realHeld = real.balanceOf(address(vault));
        uint256 pesoHeld = peso.balanceOf(address(vault));
        uint256 poolReserve = pool.pools(liraPool).reserveBase;

        vm.prank(alice);
        vault.redeemInKind(shares / 4, alice, alice);

        // a quarter of the shares, rounded down to whole wei
        assertApproxEqAbs(lira.balanceOf(alice), liraHeld / 4, 1e3);
        assertApproxEqAbs(real.balanceOf(alice), realHeld / 4, 1e3);
        assertApproxEqAbs(peso.balanceOf(alice), pesoHeld / 4, 1e3);
        assertLe(lira.balanceOf(alice), liraHeld / 4);
        assertEq(pool.pools(liraPool).reserveBase, poolReserve, "nothing was sold");
        assertEq(vault.balanceOf(alice), shares - shares / 4);
    }

    /// WUSDC that sits in the vault unspent is part of every share too.
    function test_redeemInKind_includesIdleWusdc() public {
        uint256 shares = _deposit(alice, 10_000e18);
        _mintWusdc(address(vault), 100e18);
        vm.prank(alice);
        vault.redeemInKind(shares, alice, alice);
        assertEq(wusdc.balanceOf(alice), 100e18);
        assertEq(vault.totalSupply(), 0);
    }

    /// Exact-output entry and exit are switched off, the way ERC-4626 says to do it.
    function test_mintAndWithdraw_areOff() public {
        _deposit(alice, 10_000e18);
        assertEq(vault.maxMint(alice), 0);
        assertEq(vault.maxWithdraw(alice), 0);
        assertEq(vault.maxDeposit(alice), type(uint256).max);
        assertEq(vault.maxRedeem(alice), vault.balanceOf(alice));

        vm.startPrank(alice);
        vm.expectRevert();
        vault.mint(1e18, alice);
        vm.expectRevert();
        vault.withdraw(1e18, alice, alice);
        vm.stopPrank();
    }

    // =========================================================================
    // management fee
    // =========================================================================

    /// 0.5% a year, not as a transfer but as shares minted to the fee recipient.
    function test_managementFee_oneYear() public {
        uint256 shares = _deposit(alice, 10_000e18);
        skip(365 days);
        _pushPrices();

        // the views already count the fee before anybody touches the vault
        uint256 worth = vault.convertToAssets(shares);
        assertApproxEqRel(worth, uint256(9990e18) * 1000 / 1005, 1e12);
        uint256 preview = vault.previewRedeem(shares);

        vm.expectEmit(address(vault));
        emit Events.ManagementFeeAccrued(shares * 50 / 10_000);
        vm.prank(alice);
        uint256 assets = vault.redeem(shares, alice, alice);

        assertEq(assets, preview);
        assertEq(vault.balanceOf(indexFees), shares * 50 / 10_000);
        assertEq(vault.lastFeeAccrual(), block.timestamp);
        // what the fee recipient holds is worth half a percent of what alice had
        assertApproxEqRel(vault.convertToAssets(vault.balanceOf(indexFees)), uint256(9990e18) * 5 / 1005, 1e12);
    }

    function test_managementFee_isDailyNotAStep() public {
        _deposit(alice, 10_000e18);
        uint256 day0 = _sharePrice();
        skip(1 days);
        _pushPrices();
        _deposit(bob, 1e18); // any interaction accrues
        uint256 day1 = _sharePrice();
        // one day of 0.5% a year: 0.00137%
        assertApproxEqRel(day0 - day1, day0 * 50 / 10_000 / 365, 0.01e18);
    }

    // =========================================================================
    // rebalance
    // =========================================================================

    function test_rebalance_notDueInsideTheMonth() public {
        _deposit(alice, 10_000e18);
        assertFalse(vault.rebalanceDue());
        vm.prank(admin);
        vm.expectRevert(Errors.RebalanceNotDue.selector);
        vault.rebalance(new uint256[](3));
    }

    function test_rebalance_guards() public {
        _deposit(alice, 10_000e18);
        skip(30 days);
        _pushPrices();

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.rebalance(new uint256[](3));
        vm.prank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        vault.rebalance(new uint256[](2));
    }

    /// Once a month, whatever the weights are.
    function test_rebalance_monthly() public {
        _deposit(alice, 10_000e18);
        skip(30 days);
        _pushPrices();
        assertTrue(vault.rebalanceDue());

        vm.expectEmit(false, false, false, false, address(vault));
        emit Events.Rebalanced(0);
        vm.prank(admin);
        vault.rebalance(new uint256[](3));
        assertEq(vault.lastRebalance(), block.timestamp);
        assertFalse(vault.rebalanceDue());
    }

    /// A basket that is already on target: the monthly rebalance finds nothing worth a
    /// swap, also when a stray wei of WUSDC or of a token is lying around.
    function test_rebalance_nothingToDo() public {
        // a token worth more than a dollar, so one wei of value is less than one wei of it.
        // The fund value gets there in steps the jump limit accepts.
        while (navReal < 10e18) {
            navReal = navReal * 14 / 10 > 10e18 ? 10e18 : navReal * 14 / 10;
            _pushPrices();
        }
        _deposit(alice, 10_000e18);
        _mintWusdc(address(vault), 1);
        vm.prank(admin);
        real.mint(address(vault), 3);
        skip(30 days);
        _pushPrices();

        uint256 liraBefore = lira.balanceOf(address(vault));
        vm.prank(admin);
        vault.rebalance(new uint256[](3));
        assertEq(lira.balanceOf(address(vault)), liraBefore);
        assertEq(vault.lastRebalance(), block.timestamp);
    }

    /// The lira rallies 30%: its weight goes from 40% to 46.4%, more than five points off.
    /// The curator sells lira and buys the other two back to their targets.
    function test_rebalance_onDrift() public {
        _deposit(alice, 100_000e18);
        fxTry = fxTry * 13 / 10;
        _pushPrices();
        assertApproxEqAbs(_weightOf(address(lira)), 4643, 1);
        assertTrue(vault.rebalanceDue());
        uint256 valueBefore = vault.totalAssets();

        vm.prank(admin);
        vault.rebalance(new uint256[](3));

        assertApproxEqAbs(_weightOf(address(lira)), 4000, 5);
        assertApproxEqAbs(_weightOf(address(real)), 3500, 5);
        assertApproxEqAbs(_weightOf(address(peso)), 2500, 5);
        assertLt(wusdc.balanceOf(address(vault)), 1e15, "the proceeds were spent");
        // it cost two swap fees on the part that moved, about 6.4% of the basket
        assertGt(vault.totalAssets(), valueBefore * 9998 / 10_000);
        assertLe(vault.totalAssets(), valueBefore);
        assertFalse(vault.rebalanceDue());
    }

    function test_rebalance_floorOnEverySwap() public {
        _deposit(alice, 100_000e18);
        fxTry = fxTry * 13 / 10;
        _pushPrices();

        uint256[] memory minOuts = new uint256[](3);
        minOuts[0] = 7190e18; // the surplus lira is worth 7,192.8 dollar before the fee, 7,185.6 after
        vm.prank(admin);
        vm.expectRevert(Errors.Slippage.selector);
        vault.rebalance(minOuts);

        minOuts[0] = 7185e18;
        vm.prank(admin);
        vault.rebalance(minOuts);
    }

    // =========================================================================
    // weights
    // =========================================================================

    /// The curator proposes, everybody has 48 hours to look, then anyone can apply.
    function test_setWeights_takesFortyEightHours() public {
        uint16[] memory next = _weights(3000, 4000, 3000);
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.setWeights(next);

        vm.expectEmit(address(vault));
        emit Events.WeightsProposed(next, uint40(block.timestamp + 48 hours));
        vm.prank(admin);
        vault.setWeights(next);
        (uint16[] memory pending, uint40 effectiveAt) = vault.pendingWeights();
        assertEq(pending.length, 3);
        assertEq(pending[1], 4000);
        assertEq(effectiveAt, block.timestamp + 48 hours);
        assertEq(vault.components()[0].targetBps, 4000, "nothing changes yet");

        skip(48 hours - 1);
        vm.expectRevert(Errors.WeightsNotReady.selector);
        vault.applyWeights();

        skip(1);
        vm.expectEmit(address(vault));
        emit Events.WeightsApplied(next);
        vm.prank(stranger);
        vault.applyWeights();

        Component[] memory c = vault.components();
        assertEq(c[0].targetBps, 3000);
        assertEq(c[1].targetBps, 4000);
        assertEq(c[2].targetBps, 3000);
        (pending, effectiveAt) = vault.pendingWeights();
        assertEq(pending.length, 0);
        assertEq(effectiveAt, 0);
        vm.expectRevert(Errors.WeightsNotReady.selector);
        vault.applyWeights();
    }

    function test_setWeights_rules() public {
        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidWeights.selector);
        vault.setWeights(_weights(4000, 4000, 1000 + 1));
        vm.expectRevert(Errors.InvalidWeights.selector);
        vault.setWeights(_weights(4500, 3000, 2500));
        vm.expectRevert(Errors.InvalidWeights.selector);
        vault.setWeights(new uint16[](2));
        vm.stopPrank();
    }

    function test_cancelWeights() public {
        vm.prank(admin);
        vault.setWeights(_weights(3000, 4000, 3000));
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.cancelWeights();

        vm.expectEmit(address(vault));
        emit Events.WeightsCancelled();
        vm.prank(admin);
        vault.cancelWeights();
        skip(48 hours);
        vm.expectRevert(Errors.WeightsNotReady.selector);
        vault.applyWeights();
    }

    /// New weights and a drift of more than five points: the rebalance is due at once.
    function test_newWeights_thenRebalance() public {
        _deposit(alice, 100_000e18);
        vm.prank(admin);
        vault.setWeights(_weights(2000, 4000, 4000));
        skip(48 hours);
        _pushPrices();
        vault.applyWeights();
        assertTrue(vault.rebalanceDue());

        vm.prank(admin);
        vault.rebalance(new uint256[](3));
        assertApproxEqAbs(_weightOf(address(lira)), 2000, 5);
        assertApproxEqAbs(_weightOf(address(real)), 4000, 5);
        assertApproxEqAbs(_weightOf(address(peso)), 4000, 5);
    }

    /// A fourth currency joins with a weight of zero and gets its weight through a proposal.
    function test_addComponent() public {
        vm.startPrank(admin);
        MockYieldToken rand = new MockYieldToken("Mock Rand Rate Token", "mZAR");
        registry.register(address(rand), _asset("ZAR", false));
        priceModule.setFeeds(address(rand), _feeds(NAV_REAL, FX_BRL));
        bytes32 randPool = pool.createPool(address(rand), address(wusdc), 10, 50);
        rand.mint(admin, 1_000_000e18);
        rand.approve(address(pool), type(uint256).max);
        pool.addLiquidity(randPool, 1_000_000e18, 0);
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.addComponent(address(rand));

        // a proposal made for three components does not survive a fourth
        vm.startPrank(admin);
        vault.setWeights(_weights(3000, 4000, 3000));
        vm.expectEmit(address(vault));
        emit Events.ComponentAdded(address(rand), randPool);
        vault.addComponent(address(rand));
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetExists.selector, address(rand)));
        vault.addComponent(address(rand));
        vm.stopPrank();
        skip(48 hours);
        vm.expectRevert(Errors.InvalidWeights.selector);
        vault.applyWeights();

        assertEq(vault.components().length, 4);
        assertEq(vault.components()[3].targetBps, 0);

        // a component without a weight is simply not bought, and there is none of it to sell
        _pushPrices();
        uint256 early = _deposit(bob, 1000e18);
        assertEq(rand.balanceOf(address(vault)), 0);
        vm.prank(bob);
        vault.redeem(early, bob, bob);

        uint16[] memory w = new uint16[](4);
        (w[0], w[1], w[2], w[3]) = (3000, 3000, 2000, 2000);
        vm.prank(admin);
        vault.setWeights(w);
        skip(48 hours);
        vault.applyWeights();
        _pushPrices();

        _deposit(alice, 10_000e18);
        assertApproxEqAbs(_weightOf(address(rand)), 2000, 1);
    }

    // =========================================================================
    // fuzz
    // =========================================================================

    /// In and straight out again costs the two swap fees and nothing else, and it never
    /// takes anything from a holder who stayed.
    function testFuzz_depositThenRedeem(uint256 first, uint256 second) public {
        first = bound(first, 1e18, 500_000e18);
        second = bound(second, 1e15, 500_000e18);
        uint256 aliceShares = _deposit(alice, first);
        uint256 aliceWorth = vault.previewRedeem(aliceShares);

        uint256 preview = vault.previewDeposit(second);
        uint256 shares = _deposit(bob, second);
        _assertPreview(shares, preview);

        uint256 expected = vault.previewRedeem(shares);
        vm.prank(bob);
        uint256 back = vault.redeem(shares, bob, bob);
        assertEq(back, expected);
        assertLt(back, second);
        assertGe(back, second * 9979 / 10_000, "more than two swap fees were lost");
        // Somebody else's round trip leaves a holder where she was. Each token is valued
        // and split in whole wei, so her claim can move by a wei per token either way:
        // rounding, not a transfer, and far below the fees the round trip costs.
        assertGe(vault.previewRedeem(aliceShares) + 3, aliceWorth, "a holder paid for somebody else's round trip");
    }
}
