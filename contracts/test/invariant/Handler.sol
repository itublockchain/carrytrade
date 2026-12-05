// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

import {GuaranteeVault} from "../../src/GuaranteeVault.sol";
import {CloseParams, OpenParams} from "../../src/interfaces/ICarryRouter.sol";
import {MarketConfig, MarketState, Position} from "../../src/interfaces/IMarketEngine.sol";
import {FxSource} from "../../src/interfaces/IPriceModule.sol";
import {Pool} from "../../src/interfaces/ISwapPool.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {MathLib} from "../../src/libraries/MathLib.sol";
import {SharesLib} from "../../src/libraries/SharesLib.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

/// @notice Drives the system with random but sensible operations: four users on two
/// markets, a liquidator, moving prices, passing time. Rules that have to be checked at
/// the moment of an operation are checked here and recorded in `violation`. Rules about
/// the resting state are exposed as check functions for the invariant test.
contract Handler is BaseTest {
    using MathLib for uint256;
    using SharesLib for uint256;

    uint128 internal constant LIRA_MINT_CAP = 400_000_000e18;

    address internal keeper = makeAddr("keeper");
    /// Present when the handler runs with the guarantee layer connected.
    GuaranteeVault internal vault;
    address[] internal actors;
    bytes32[] internal markets;
    address[] internal holders;

    /// First rule that was broken, empty if none.
    string public violation;
    mapping(bytes4 => uint256) public calls;

    mapping(bytes32 => uint256) internal lastSharePrice;
    bool internal badDebtThisCall;

    constructor(bool withVault) {
        setUp();
        _seedLending();
        _seedPools();

        actors = [alice, bob, stranger, liquidator];
        markets = [liraUsdc, liraYen];
        holders = [alice, bob, stranger, liquidator, lender, feeRecipient, admin, keeper, address(router)];

        if (withVault) {
            vault = new GuaranteeVault(engine, registry, IERC20(address(wusdc)));
            vm.prank(admin);
            engine.setGuaranteeVault(address(vault));
            // the vault holds supply shares: its part of the interest fee
            holders.push(address(vault));
        }

        vm.prank(admin);
        registry.setCaps(address(lira), LIRA_MINT_CAP, type(uint128).max);

        for (uint256 i; i < holders.length; ++i) {
            vm.startPrank(holders[i]);
            wusdc.approve(address(engine), type(uint256).max);
            lira.approve(address(engine), type(uint256).max);
            yen.approve(address(engine), type(uint256).max);
            vm.stopPrank();
        }
        for (uint256 i; i < actors.length; ++i) {
            vm.prank(actors[i]);
            engine.setOperator(address(router), true);
        }
        _recordSharePrices();
    }

    // =========================================================================
    // plumbing
    // =========================================================================

    modifier action() {
        badDebtThisCall = false;
        calls[msg.sig]++;
        _;
        _afterAction();
    }

    function _flag(string memory what) internal {
        if (bytes(violation).length == 0) violation = what;
    }

    /// Every call into the system states which reverts it accepts. Anything else is a finding.
    function _expect(bytes memory err, bytes4[] memory allowed, string memory what) internal {
        bytes4 selector = err.length >= 4 ? bytes4(err) : bytes4(0);
        for (uint256 i; i < allowed.length; ++i) {
            if (selector == allowed[i]) return;
        }
        _flag(string.concat(what, " reverted with ", vm.toString(err)));
    }

    function _one(bytes4 a) internal pure returns (bytes4[] memory list) {
        list = new bytes4[](1);
        list[0] = a;
    }

    /// What a router call may run into: the LTV, the borrow cap, an empty lending pool
    /// or swap pool, and a position whose collateral no longer pays for its debt.
    function _routerReverts() internal pure returns (bytes4[] memory list) {
        list = new bytes4[](5);
        list[0] = Errors.Unhealthy.selector;
        list[1] = Errors.BorrowCapExceeded.selector;
        list[2] = Errors.InsufficientLiquidity.selector;
        list[3] = Errors.FlashNotRepaid.selector;
        list[4] = IERC20Errors.ERC20InsufficientBalance.selector;
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function _market(uint256 seed) internal view returns (bytes32) {
        return markets[seed % markets.length];
    }

    function _price(address token) internal view returns (uint256 price, bool offHours) {
        return priceModule.getPrice(token);
    }

    /// Value of one supply share, scaled up so that rounding does not hide a decrease.
    function _sharePrice(bytes32 id) internal view returns (uint256) {
        MarketState memory s = engine.state(id);
        return (uint256(s.totalSupplyAssets) + SharesLib.VIRTUAL_ASSETS)
        .mulDivDown(1e36, uint256(s.totalSupplyShares) + SharesLib.VIRTUAL_SHARES);
    }

    function _recordSharePrices() internal {
        for (uint256 i; i < markets.length; ++i) {
            lastSharePrice[markets[i]] = _sharePrice(markets[i]);
        }
    }

    /// Rule 5 and rule 8, after every operation.
    function _afterAction() internal {
        for (uint256 i; i < markets.length; ++i) {
            uint256 price = _sharePrice(markets[i]);
            // only a bad debt write-off may lower the value of a supply share
            if (price < lastSharePrice[markets[i]] && !badDebtThisCall) _flag("5: a supply share lost value");
            lastSharePrice[markets[i]] = price;
        }
        if (
            address(router).balance != 0 || wusdc.balanceOf(address(router)) != 0
                || lira.balanceOf(address(router)) != 0 || yen.balanceOf(address(router)) != 0
        ) _flag("8: the router is not empty");
    }

    /// Rule 4: after borrow or withdrawCollateral the position is inside the LTV.
    function _checkLtv(bytes32 id, address who) internal {
        Position memory p = engine.position(id, who);
        if (p.borrowShares == 0) return;
        MarketConfig memory c = engine.config(id);
        (uint256 priceCollateral, bool offCollateral) = _price(c.collateral);
        (uint256 priceDebt, bool offDebt) = _price(c.debt);
        uint256 ltv = offCollateral || offDebt ? c.ltv - c.weekendHaircut : c.ltv;
        uint256 collateralValue = uint256(p.collateral).mulDivDown(priceCollateral, WAD);
        uint256 debtValue = engine.borrowBalance(id, who).mulDivUp(priceDebt, WAD);
        if (collateralValue.mulDivDown(ltv, WAD) < debtValue) _flag("4: a position left the LTV");
    }

    // =========================================================================
    // lenders
    // =========================================================================

    function supply(uint256 actorSeed, uint256 marketSeed, uint256 assets) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        assets = bound(assets, 1, id == liraUsdc ? 200_000e18 : 30_000_000e18);
        _mint(engine.config(id).debt, who, assets);
        vm.prank(who);
        try engine.supply(id, assets, who) {}
        catch (bytes memory err) {
            _expect(err, new bytes4[](0), "supply");
        }
    }

    function withdraw(uint256 actorSeed, uint256 marketSeed, uint256 shares) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        uint256 owned = engine.position(id, who).supplyShares;
        if (owned == 0) return;
        vm.prank(who);
        try engine.withdraw(id, bound(shares, 1, owned), who, who) {}
        catch (bytes memory err) {
            _expect(err, _one(Errors.InsufficientLiquidity.selector), "withdraw");
        }
    }

    // =========================================================================
    // borrowers
    // =========================================================================

    function supplyCollateral(uint256 actorSeed, uint256 marketSeed, uint256 amount) external action {
        address who = _actor(actorSeed);
        amount = bound(amount, 1e18, 2_000_000e18);
        // the sample token stops minting at its cap, that is the Registry doing its job
        if (uint256(registry.assets(address(lira)).minted) + amount > LIRA_MINT_CAP) return;
        _mint(address(lira), who, amount);
        // adding collateral lowers risk: it must go through whatever state the market is in
        vm.prank(who);
        try engine.supplyCollateral(_market(marketSeed), amount, who) {}
        catch (bytes memory err) {
            _expect(err, new bytes4[](0), "supplyCollateral");
        }
    }

    function withdrawCollateral(uint256 actorSeed, uint256 marketSeed, uint256 amount) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        uint256 owned = engine.position(id, who).collateral;
        if (owned == 0) return;
        vm.prank(who);
        try engine.withdrawCollateral(id, bound(amount, 1, owned), who, who) {
            _checkLtv(id, who);
        } catch (bytes memory err) {
            _expect(err, _one(Errors.Unhealthy.selector), "withdrawCollateral");
        }
    }

    function borrow(uint256 actorSeed, uint256 marketSeed, uint256 assets) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        uint256 limit = _borrowLimit(id, who);
        if (limit == 0) return;
        // aim around the limit, sometimes a little over it
        bytes4[] memory allowed = new bytes4[](3);
        allowed[0] = Errors.Unhealthy.selector;
        allowed[1] = Errors.BorrowCapExceeded.selector;
        allowed[2] = Errors.InsufficientLiquidity.selector;
        vm.prank(who);
        try engine.borrow(id, bound(assets, 1, limit + limit / 50), who, who) {
            _checkLtv(id, who);
        } catch (bytes memory err) {
            _expect(err, allowed, "borrow");
        }
    }

    /// Debt token amount the collateral of `who` supports at the market's LTV.
    function _borrowLimit(bytes32 id, address who) internal view returns (uint256) {
        MarketConfig memory c = engine.config(id);
        (uint256 priceCollateral,) = _price(c.collateral);
        (uint256 priceDebt,) = _price(c.debt);
        uint256 collateralValue = uint256(engine.position(id, who).collateral).mulDivDown(priceCollateral, WAD);
        return collateralValue.mulDivDown(c.ltv, WAD).mulDivDown(WAD, priceDebt);
    }

    function repay(uint256 actorSeed, uint256 marketSeed, uint256 shares) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        uint256 owed = engine.position(id, who).borrowShares;
        if (owed == 0) return;
        shares = bound(shares, 1, owed);
        _mint(engine.config(id).debt, who, engine.borrowBalance(id, who) + 1e18);
        // repaying lowers risk: it must go through whatever state the market is in
        vm.prank(who);
        try engine.repay(id, shares, who) {}
        catch (bytes memory err) {
            _expect(err, new bytes4[](0), "repay");
        }
    }

    // =========================================================================
    // liquidation
    // =========================================================================

    /// Rule 6: a liquidation does not lower the health factor, as long as the collateral
    /// was still worth the debt plus the bonus. Below that every liquidation is a loss
    /// that ends in a write-off, and the rule cannot hold.
    function liquidate(uint256 actorSeed, uint256 marketSeed, uint256 repayAssets) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        uint256 debt = engine.borrowBalance(id, who);
        if (debt == 0) return;

        repayAssets = bound(repayAssets, 1, debt);
        // with a vault connected the liquidator also pays a fifth of the premium
        _mint(engine.config(id).debt, keeper, repayAssets + repayAssets / 50 + 1);

        uint256 healthBefore = engine.healthFactor(id, who);
        uint256 supplyBefore = engine.state(id).totalSupplyAssets;
        bool coversBonus = _coversBonus(id, who, debt);

        vm.prank(keeper);
        try engine.liquidate(id, who, repayAssets, "") {
            if (engine.state(id).totalSupplyAssets < supplyBefore) badDebtThisCall = true;
            if (healthBefore >= 1e18) _flag("a healthy position was liquidated");
            if (coversBonus && engine.healthFactor(id, who) < healthBefore) {
                _flag("6: a liquidation lowered the health factor");
            }
        } catch {
            // a repayment that rounds to nothing is refused, everything else must go through
            if (healthBefore < 1e18 && repayAssets > 1e9) _flag("an unhealthy position could not be liquidated");
        }
    }

    /// True while the collateral is worth at least the debt plus the liquidation bonus.
    function _coversBonus(bytes32 id, address who, uint256 debt) internal view returns (bool) {
        MarketConfig memory c = engine.config(id);
        (uint256 priceCollateral,) = _price(c.collateral);
        (uint256 priceDebt,) = _price(c.debt);
        uint256 collateralValue = uint256(engine.position(id, who).collateral).mulDivDown(priceCollateral, WAD);
        return collateralValue >= debt.mulDivUp(priceDebt, WAD).mulDivUp(WAD + c.liqBonus, WAD);
    }

    // =========================================================================
    // router
    // =========================================================================

    function routerOpen(uint256 actorSeed, uint256 marketSeed, uint256 equity, uint256 leverage) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        equity = bound(equity, 1e18, 50_000e18);
        leverage = bound(leverage, 1e18, 2.9e18);
        (uint256 priceDebt,) = _price(engine.config(id).debt);
        OpenParams memory params = _openParams(id, equity.mulDivDown(leverage - WAD, WAD).mulDivDown(WAD, priceDebt));
        vm.deal(who, who.balance + equity);
        vm.prank(who);
        try router.open{value: equity}(params) {
            // an unlevered open only adds collateral, it borrows nothing
            if (params.borrowAmount != 0) _checkLtv(id, who);
        } catch (bytes memory err) {
            _expect(err, _routerReverts(), "router.open");
        }
    }

    function routerClose(uint256 actorSeed, uint256 marketSeed, uint256 fraction) external action {
        bytes32 id = _market(marketSeed);
        address who = _actor(actorSeed);
        Position memory p = engine.position(id, who);
        if (p.collateral == 0) return;

        fraction = bound(fraction, 0.05e18, 1.2e18);
        bool everything = fraction >= WAD;
        CloseParams memory params = CloseParams({
            marketId: id,
            repayShares: everything ? type(uint256).max : uint256(p.borrowShares).mulDivUp(fraction, WAD),
            collateralIn: everything ? type(uint256).max : uint256(p.collateral).mulDivDown(fraction, WAD),
            minUsdcOut: 0,
            deadline: uint40(block.timestamp),
            priceUpdate: _pricePayload()
        });
        // dust: five percent of a few wei is nothing, and closing nothing is refused
        if (params.repayShares == 0 && params.collateralIn == 0) return;
        vm.prank(who);
        try router.close(params) {
            // the rule binds whenever collateral was taken out
            if (params.collateralIn != 0) _checkLtv(id, who);
            if (everything && engine.position(id, who).borrowShares != 0) _flag("a full close left debt behind");
        } catch (bytes memory err) {
            _expect(err, _routerReverts(), "router.close");
        }
    }

    // =========================================================================
    // the world
    // =========================================================================

    function movePrices(uint256 liraMove, uint256 yenMove) external action {
        // up to 25% either way for the lira rate token, 8% for the yen
        fxJpy = uint128(_step(fxJpy, yenMove, 0.08e18, 0.004e18, 0.012e18));
        _setLiraPriceApprox(_step(_liraPrice(), liraMove, 0.25e18, 0.004e18, 0.06e18));
    }

    /// A random move of at most `maxMove`, pulled back towards [low, high] when the
    /// value has drifted out of it. Never a jump the price module would refuse.
    function _step(uint256 current, uint256 seed, uint256 maxMove, uint256 low, uint256 high)
        internal
        pure
        returns (uint256)
    {
        if (current > high) return current.mulDivDown(WAD - maxMove, WAD);
        if (current < low) return current.mulDivDown(WAD + maxMove, WAD);
        uint256 next = current.mulDivDown(bound(seed, WAD - maxMove, WAD + maxMove), WAD);
        return next > high ? high : next < low ? low : next;
    }

    function growFundValue(uint256 growth) external action {
        nav = uint128(uint256(nav).mulDivDown(WAD + bound(growth, 0, 0.005e18), WAD));
        _pushPrices();
    }

    function toggleWeekend(bool offHours) external action {
        _setFxSource(offHours ? FxSource.OffHours : FxSource.Market);
    }

    function passTime(uint256 dt) external action {
        skip(bound(dt, 1, 3 days));
        _pushPrices();
        engine.accrue(liraUsdc);
        engine.accrue(liraYen);
    }

    /// Anyone may turn the vault's fee shares into insurance money, as far as the pool has it idle.
    function harvest(uint256 marketSeed, uint256 shares) external action {
        if (address(vault) == address(0)) return;
        bytes32 id = _market(marketSeed);
        uint256 owned = engine.position(id, address(vault)).supplyShares;
        if (owned == 0) return;
        try vault.harvest(id, bound(shares, 1, owned)) {}
        catch (bytes memory err) {
            _expect(err, _one(Errors.InsufficientLiquidity.selector), "harvest");
        }
    }

    // =========================================================================
    // resting state checks
    // =========================================================================

    /// Rule 1: in every market total debt never exceeds total supply.
    function checkBorrowWithinSupply() external view {
        for (uint256 i; i < markets.length; ++i) {
            MarketState memory s = engine.state(markets[i]);
            assertLe(s.totalBorrowAssets, s.totalSupplyAssets, "1: debt above supply");
        }
    }

    /// Rule 2: the engine holds at least the idle supply plus the collateral of every token.
    function checkEngineHoldsWhatItOwes() external view {
        MarketState memory usdc = engine.state(liraUsdc);
        MarketState memory jpy = engine.state(liraYen);
        assertGe(
            wusdc.balanceOf(address(engine)), usdc.totalSupplyAssets - usdc.totalBorrowAssets, "2: WUSDC is missing"
        );
        assertGe(yen.balanceOf(address(engine)), jpy.totalSupplyAssets - jpy.totalBorrowAssets, "2: yen is missing");
        assertGe(
            lira.balanceOf(address(engine)),
            uint256(usdc.totalCollateral) + jpy.totalCollateral,
            "2: collateral is missing"
        );
    }

    /// Rule 3: the shares of all positions add up to the market totals.
    function checkPositionsAddUp() external view {
        for (uint256 i; i < markets.length; ++i) {
            uint256 supplyShares;
            uint256 borrowShares;
            uint256 collateral;
            for (uint256 j; j < holders.length; ++j) {
                Position memory p = engine.position(markets[i], holders[j]);
                supplyShares += p.supplyShares;
                borrowShares += p.borrowShares;
                collateral += p.collateral;
            }
            MarketState memory s = engine.state(markets[i]);
            assertEq(supplyShares, s.totalSupplyShares, "3: supply shares");
            assertEq(borrowShares, s.totalBorrowShares, "3: borrow shares");
            assertEq(collateral, s.totalCollateral, "3: collateral");
        }
    }

    /// Rule 7: minted never passes the mint cap, and it is the token's supply.
    function checkMintCap() external view {
        uint256 minted = registry.assets(address(lira)).minted;
        assertLe(minted, LIRA_MINT_CAP, "7: minted above the cap");
        assertEq(minted, lira.totalSupply(), "7: minted is not the supply");
    }

    /// The vault holds at least what its insurance ledger says, for every funding unit.
    function checkVaultHoldsItsInsurance() external view {
        if (address(vault) == address(0)) return;
        assertGe(wusdc.balanceOf(address(vault)), vault.insurance(address(wusdc)), "vault: WUSDC");
        assertGe(yen.balanceOf(address(vault)), vault.insurance(address(yen)), "vault: yen");
    }

    /// The pool's books never show more than the pool holds.
    function checkPoolReserves() external view {
        Pool memory a = pool.pools(liraPool);
        Pool memory b = pool.pools(yenPool);
        assertGe(lira.balanceOf(address(pool)), a.reserveBase, "pool: rate token");
        assertGe(yen.balanceOf(address(pool)), b.reserveBase, "pool: yen");
        assertGe(wusdc.balanceOf(address(pool)), uint256(a.reserveQuote) + b.reserveQuote, "pool: WUSDC");
    }

    function selectors() external pure returns (bytes4[] memory s) {
        s = new bytes4[](14);
        s[0] = this.supply.selector;
        s[1] = this.withdraw.selector;
        s[2] = this.supplyCollateral.selector;
        s[3] = this.withdrawCollateral.selector;
        s[4] = this.borrow.selector;
        s[5] = this.repay.selector;
        s[6] = this.liquidate.selector;
        s[7] = this.routerOpen.selector;
        s[8] = this.routerClose.selector;
        s[9] = this.movePrices.selector;
        s[10] = this.growFundValue.selector;
        s[11] = this.toggleWeekend.selector;
        s[12] = this.passTime.selector;
        s[13] = this.harvest.selector;
    }

    function summary() external view returns (bytes4[] memory s, uint256[] memory counts) {
        s = this.selectors();
        counts = new uint256[](s.length);
        for (uint256 i; i < s.length; ++i) {
            counts[i] = calls[s[i]];
        }
    }
}
