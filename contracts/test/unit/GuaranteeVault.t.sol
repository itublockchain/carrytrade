// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {GuaranteeVault} from "../../src/GuaranteeVault.sol";
import {Bond, Claim, ClaimStatus} from "../../src/interfaces/IGuaranteeVault.sol";
import {IMarketEngine, MarketState, Position} from "../../src/interfaces/IMarketEngine.sol";
import {IRegistry} from "../../src/interfaces/IRegistry.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

/// Stands in for a vault that is broken: every call from the engine reverts.
contract BrokenVault {
    fallback() external {
        revert("broken");
    }
}

contract GuaranteeVaultTest is BaseTest {
    GuaranteeVault internal vault;
    address internal issuer = makeAddr("issuer");
    address internal auditor = makeAddr("auditor");

    function setUp() public override {
        super.setUp();
        vault = new GuaranteeVault(engine, registry, IERC20(address(wusdc)));
        vm.startPrank(admin);
        engine.setGuaranteeVault(address(vault));
        registry.grantRole(Roles.AUDITOR, auditor);
        vm.stopPrank();
        _seedLending();

        _mintWusdc(issuer, 200_000e18);
        vm.prank(issuer);
        wusdc.approve(address(vault), type(uint256).max);
    }

    function _bond(uint256 amount, uint128 required) internal {
        vm.prank(issuer);
        vault.depositBond(amount);
        vm.prank(admin);
        vault.setRequired(issuer, required);
    }

    /// alice: 800,000 rate tokens (20,000 dollar), 10,000 WUSDC of debt.
    function _openAlice() internal {
        _supplyCollateral(liraUsdc, alice, 800_000e18);
        _borrow(liraUsdc, alice, 10_000e18);
    }

    function _fundLiquidator(uint256 amount) internal {
        _mintWusdc(liquidator, amount);
        vm.prank(liquidator);
        wusdc.approve(address(engine), type(uint256).max);
    }

    // =========================================================================
    // bonds
    // =========================================================================

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new GuaranteeVault(IMarketEngine(address(0)), registry, IERC20(address(wusdc)));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new GuaranteeVault(engine, IRegistry(address(0)), IERC20(address(wusdc)));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new GuaranteeVault(engine, registry, IERC20(address(0)));
    }

    /// 5% of the mint cap, at least 50 thousand dollar.
    function test_requiredFor() public view {
        assertEq(vault.requiredFor(1_000_000e18), 50_000e18, "a one million dollar cap needs 50 thousand");
        assertEq(vault.requiredFor(3_000_000e18), 150_000e18);
        assertEq(vault.requiredFor(100_000e18), 50_000e18, "the floor");
    }

    function test_depositBond() public {
        vm.expectEmit(address(vault));
        emit Events.BondDeposited(issuer, 50_000e18);
        vm.prank(issuer);
        vault.depositBond(50_000e18);

        assertEq(vault.bonds(issuer).amount, 50_000e18);
        assertEq(wusdc.balanceOf(address(vault)), 50_000e18);
        // a bond is not insurance money
        assertEq(vault.insurance(address(wusdc)), 0);

        vm.prank(issuer);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.depositBond(0);
    }

    function test_setRequired_andIsBonded() public {
        assertFalse(vault.isBonded(issuer));
        vm.prank(issuer);
        vault.depositBond(40_000e18);

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.setRequired(issuer, 50_000e18);
        vm.prank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        vault.setRequired(address(0), 50_000e18);

        vm.expectEmit(address(vault));
        emit Events.BondRequiredSet(issuer, 50_000e18);
        vm.prank(admin);
        vault.setRequired(issuer, 50_000e18);
        assertFalse(vault.isBonded(issuer), "40 thousand does not cover 50");

        vm.prank(issuer);
        vault.depositBond(10_000e18);
        assertTrue(vault.isBonded(issuer));

        // an issuer on its way out does not count as bonded
        vm.prank(issuer);
        vault.requestExit();
        assertFalse(vault.isBonded(issuer));
        vm.prank(issuer);
        vault.cancelExit();
        assertTrue(vault.isBonded(issuer));
    }

    /// To raise the mint cap the issuer raises the bond first. What is above the
    /// requirement can leave at any time.
    function test_withdrawBond_excessIsFree() public {
        _bond(80_000e18, 50_000e18);
        vm.startPrank(issuer);
        vm.expectRevert(Errors.BondLocked.selector);
        vault.withdrawBond(30_000e18 + 1, issuer);

        vm.expectEmit(address(vault));
        emit Events.BondWithdrawn(issuer, bob, 30_000e18);
        vault.withdrawBond(30_000e18, bob);
        vm.stopPrank();

        assertEq(wusdc.balanceOf(bob), 30_000e18);
        assertEq(vault.bonds(issuer).amount, 50_000e18);
    }

    /// A departing issuer waits 30 days. A shortfall that surfaces meanwhile is still covered.
    function test_withdrawBond_exitTakesThirtyDays() public {
        _bond(50_000e18, 50_000e18);
        vm.startPrank(issuer);
        vm.expectEmit(address(vault));
        emit Events.BondExitRequested(issuer, block.timestamp + 30 days);
        vault.requestExit();

        skip(30 days - 1);
        vm.expectRevert(Errors.BondLocked.selector);
        vault.withdrawBond(50_000e18, issuer);

        skip(1);
        vault.withdrawBond(50_000e18, issuer);
        vm.stopPrank();
        assertEq(vault.bonds(issuer).amount, 0);
        assertEq(wusdc.balanceOf(issuer), 200_000e18);
    }

    function test_withdrawBond_guards() public {
        _bond(50_000e18, 0);
        vm.startPrank(issuer);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.withdrawBond(0, issuer);
        vm.expectRevert(Errors.ZeroAddress.selector);
        vault.withdrawBond(1, address(0));
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.requestExit();
    }

    // =========================================================================
    // insurance fund and the engine
    // =========================================================================

    function test_fund_openToAnyone() public {
        _mintWusdc(bob, 1000e18);
        vm.startPrank(bob);
        wusdc.approve(address(vault), type(uint256).max);
        vm.expectEmit(address(vault));
        emit Events.InsuranceFunded(address(wusdc), bob, 1000e18);
        vault.fund(address(wusdc), 1000e18);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.fund(address(wusdc), 0);
        vm.stopPrank();
        assertEq(vault.insurance(address(wusdc)), 1000e18);
    }

    function test_engineHooks_onlyTheEngine() public {
        vm.startPrank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.coverBadDebt(liraUsdc, 1e18);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.onInsuranceReceived(address(wusdc), 1e18);
        vm.stopPrank();
    }

    function test_setGuaranteeVault_onlyOwner() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        engine.setGuaranteeVault(address(0));

        vm.expectEmit(address(engine));
        emit Events.GuaranteeVaultSet(address(0));
        vm.prank(admin);
        engine.setGuaranteeVault(address(0));
        assertEq(engine.guaranteeVault(), address(0));
    }

    /// A fifth of the protocol's interest fee goes to the insurance fund.
    function test_interestFee_aFifthGoesToTheFund() public {
        _supplyCollateral(liraUsdc, alice, 40_000_000e18);
        _borrow(liraUsdc, alice, 500_000e18);
        skip(73 days);
        engine.accrue(liraUsdc);

        uint256 toRecipient = engine.position(liraUsdc, feeRecipient).supplyShares;
        uint256 toVault = engine.position(liraUsdc, address(vault)).supplyShares;
        assertGt(toVault, 0);
        assertApproxEqAbs(toRecipient, toVault * 4, 4);
        // 5,750 of interest, 575 of fee, 115 for the fund
        assertApproxEqAbs(engine.supplyBalance(liraUsdc, address(vault)), 115e18, 1);
        assertApproxEqAbs(engine.supplyBalance(liraUsdc, feeRecipient), 460e18, 1);

        // shares become insurance money once harvested, by anyone
        vm.prank(stranger);
        uint256 assets = vault.harvest(liraUsdc, type(uint256).max);
        assertApproxEqAbs(assets, 115e18, 1);
        assertEq(vault.insurance(address(wusdc)), assets);
        assertEq(engine.position(liraUsdc, address(vault)).supplyShares, 0);

        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.harvest(liraUsdc, type(uint256).max);
    }

    function test_harvest_partial() public {
        _supplyCollateral(liraUsdc, alice, 40_000_000e18);
        _borrow(liraUsdc, alice, 500_000e18);
        skip(73 days);
        engine.accrue(liraUsdc);
        uint256 shares = engine.position(liraUsdc, address(vault)).supplyShares;

        vault.harvest(liraUsdc, shares / 4);
        assertEq(engine.position(liraUsdc, address(vault)).supplyShares, shares - shares / 4);
        assertApproxEqAbs(vault.insurance(address(wusdc)), 115e18 / 4, 1e6);
    }

    /// The example of the technical design: 400 dollar of premium, 80 to the insurance
    /// fund, 320 stay with the liquidator.
    function test_liquidationPremium_aFifthGoesToTheFund() public {
        _openAlice();
        _setLiraPrice(0.01725e18);
        _fundLiquidator(5080e18);

        vm.expectEmit(address(vault));
        emit Events.InsuranceFunded(address(wusdc), address(engine), 80e18);
        vm.prank(liquidator);
        (uint256 seized, uint256 repaid) = engine.liquidate(liraUsdc, alice, 5000e18, "");

        assertEq(repaid, 5000e18);
        assertEq(vault.insurance(address(wusdc)), 80e18);
        assertEq(wusdc.balanceOf(address(vault)), 80e18);
        assertEq(wusdc.balanceOf(liquidator), 0, "5,000 of repayment and 80 for the fund");
        // 5,400 dollar of collateral for 5,080 dollar paid
        assertApproxEqAbs(seized * _liraPrice() / WAD, 5400e18, 1e6);
        // the borrower and the market see the same liquidation as without a vault
        assertEq(engine.borrowBalance(liraUsdc, alice), 5000e18);
        assertEq(engine.healthFactor(liraUsdc, alice), 1.2096e18);
    }

    function _crash() internal {
        _supply(liraUsdc, bob, 1_000_000e18); // lender and bob own half of the pool each
        _openAlice();
        _walkLiraPrice(0.00625e18); // 5,000 dollar of collateral against 10,000 of debt
        _fundLiquidator(6000e18);
    }

    /// Loss order, step two: the insurance fund pays before any lender does.
    function test_badDebt_coveredByTheFund() public {
        _crash();
        _mintWusdc(bob, 10_000e18);
        vm.startPrank(bob);
        wusdc.approve(address(vault), type(uint256).max);
        vault.fund(address(wusdc), 10_000e18);
        vm.stopPrank();

        // 800,000 tokens x 0.00625 / 1.08 = 4,629.63 dollar buys all the collateral
        uint256 repaid = 4_629_629_629_629_629_629_630;
        uint256 badDebt = 10_000e18 - repaid;
        uint256 premiumShare = repaid * 8 / 100 / 5;

        vm.expectEmit(address(vault));
        emit Events.InsurancePaid(liraUsdc, address(wusdc), badDebt);
        vm.expectEmit(address(engine));
        emit Events.BadDebtCovered(liraUsdc, alice, badDebt);
        vm.prank(liquidator);
        engine.liquidate(liraUsdc, alice, 5000e18, "");

        MarketState memory s = engine.state(liraUsdc);
        assertEq(s.totalBorrowAssets, 0);
        assertEq(s.totalSupplyAssets, 2_000_000e18, "the lenders lost nothing");
        assertEq(engine.supplyBalance(liraUsdc, lender), 1_000_000e18);
        assertEq(engine.supplyBalance(liraUsdc, bob), 1_000_000e18);
        assertEq(engine.position(liraUsdc, alice).borrowShares, 0);
        assertEq(vault.insurance(address(wusdc)), 10_000e18 - badDebt + premiumShare);
        // the engine holds every dollar it owes
        assertEq(wusdc.balanceOf(address(engine)), 2_000_000e18);
    }

    /// Step four: only what the fund cannot pay reaches the lenders of this market.
    function test_badDebt_partlyCovered() public {
        _crash();
        _mintWusdc(bob, 2000e18);
        vm.startPrank(bob);
        wusdc.approve(address(vault), type(uint256).max);
        vault.fund(address(wusdc), 2000e18);
        vm.stopPrank();

        uint256 repaid = 4_629_629_629_629_629_629_630;
        uint256 badDebt = 10_000e18 - repaid;

        vm.expectEmit(address(engine));
        emit Events.BadDebtCovered(liraUsdc, alice, 2000e18);
        vm.expectEmit(address(engine));
        emit Events.BadDebt(liraUsdc, alice, badDebt - 2000e18);
        vm.prank(liquidator);
        engine.liquidate(liraUsdc, alice, 5000e18, "");

        assertEq(engine.state(liraUsdc).totalSupplyAssets, 2_000_000e18 - (badDebt - 2000e18));
        assertApproxEqAbs(engine.supplyBalance(liraUsdc, lender), 1_000_000e18 - (badDebt - 2000e18) / 2, 2);
        // the fund paid everything it had before the premium share of this liquidation came in
        assertEq(vault.insurance(address(wusdc)), repaid * 8 / 100 / 5);
    }

    /// An empty fund covers nothing. The loss goes where it went in the demo: to the lenders.
    function test_badDebt_emptyFund() public {
        _crash();
        uint256 repaid = 4_629_629_629_629_629_629_630;
        uint256 badDebt = 10_000e18 - repaid;

        vm.expectEmit(address(engine));
        emit Events.BadDebt(liraUsdc, alice, badDebt);
        vm.prank(liquidator);
        engine.liquidate(liraUsdc, alice, 5000e18, "");
        assertEq(engine.state(liraUsdc).totalSupplyAssets, 2_000_000e18 - badDebt);
    }

    /// A repayment so small that a fifth of its premium rounds to nothing.
    function test_liquidationPremium_dustPaysNoShare() public {
        _openAlice();
        _setLiraPrice(0.01725e18);
        _fundLiquidator(1e18);
        vm.prank(liquidator);
        (, uint256 repaid) = engine.liquidate(liraUsdc, alice, 50, "");
        assertEq(repaid, 50);
        assertEq(vault.insurance(address(wusdc)), 0);
        assertEq(wusdc.balanceOf(liquidator), 1e18 - 50);
    }

    /// A vault that fails cannot stop liquidations. Its failure means nothing was covered.
    function test_brokenVault_doesNotStopLiquidations() public {
        _crash();
        BrokenVault broken = new BrokenVault();
        vm.prank(admin);
        engine.setGuaranteeVault(address(broken));

        vm.prank(liquidator);
        (uint256 seized,) = engine.liquidate(liraUsdc, alice, 5000e18, "");
        assertEq(seized, 800_000e18);
        assertEq(engine.position(liraUsdc, alice).borrowShares, 0);
        assertLt(engine.state(liraUsdc).totalSupplyAssets, 2_000_000e18);
    }

    // =========================================================================
    // claims
    // =========================================================================

    function test_raiseClaim() public {
        _bond(50_000e18, 50_000e18);
        vm.expectEmit(address(vault));
        emit Events.ClaimRaised(0, issuer, address(lira), 20_000e18);
        vm.prank(auditor);
        uint256 id = vault.raiseClaim(issuer, address(lira), 20_000e18);

        assertEq(id, 0);
        assertEq(vault.claimCount(), 1);
        assertEq(vault.openClaims(issuer), 1);
        Claim memory c = vault.claims(0);
        assertEq(c.issuer, issuer);
        assertEq(c.asset, address(lira));
        assertEq(c.amount, 20_000e18);
        assertEq(c.raisedAt, block.timestamp);
        assertEq(uint8(c.status), uint8(ClaimStatus.Raised));

        // governance can raise one too
        vm.prank(admin);
        assertEq(vault.raiseClaim(issuer, address(lira), 1e18), 1);
    }

    function test_raiseClaim_guards() public {
        _bond(50_000e18, 50_000e18);
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.raiseClaim(issuer, address(lira), 1e18);

        vm.startPrank(auditor);
        vm.expectRevert(Errors.ZeroAmount.selector);
        vault.raiseClaim(issuer, address(lira), 0);
        vm.expectRevert(Errors.BondLocked.selector);
        vault.raiseClaim(stranger, address(lira), 1e18); // nobody without a bond
        vm.stopPrank();

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidClaimStatus.selector, 7));
        vault.claims(7);
    }

    /// Nobody objects: after seven days anyone can apply the cut.
    function test_executeClaim_afterTheDisputeWindow() public {
        _bond(50_000e18, 50_000e18);
        vm.prank(auditor);
        vault.raiseClaim(issuer, address(lira), 20_000e18);

        skip(7 days - 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.DisputeWindowOpen.selector, 0));
        vault.executeClaim(0);

        skip(1);
        vm.expectEmit(address(vault));
        emit Events.ClaimExecuted(0, issuer, 20_000e18);
        vm.prank(stranger);
        vault.executeClaim(0);

        assertEq(vault.bonds(issuer).amount, 30_000e18);
        assertEq(vault.insurance(address(wusdc)), 20_000e18);
        assertEq(uint8(vault.claims(0).status), uint8(ClaimStatus.Executed));
        assertEq(vault.openClaims(issuer), 0);
        assertFalse(vault.isBonded(issuer), "the cut bond no longer covers the requirement");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidClaimStatus.selector, 0));
        vault.executeClaim(0);
    }

    function test_executeClaim_takesNoMoreThanTheBond() public {
        _bond(50_000e18, 50_000e18);
        vm.prank(auditor);
        vault.raiseClaim(issuer, address(lira), 80_000e18);
        skip(7 days);
        vault.executeClaim(0);
        assertEq(vault.bonds(issuer).amount, 0);
        assertEq(vault.insurance(address(wusdc)), 50_000e18);
    }

    /// The issuer objects inside the window. Governance decides again.
    function test_dispute_upheld() public {
        _bond(50_000e18, 50_000e18);
        vm.prank(auditor);
        vault.raiseClaim(issuer, address(lira), 20_000e18);

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.disputeClaim(0);

        vm.expectEmit(address(vault));
        emit Events.ClaimDisputed(0);
        vm.prank(issuer);
        vault.disputeClaim(0);
        assertEq(uint8(vault.claims(0).status), uint8(ClaimStatus.Disputed));

        // one objection is enough
        vm.prank(issuer);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidClaimStatus.selector, 0));
        vault.disputeClaim(0);

        // nothing happens while the dispute is open, however long it takes
        skip(30 days);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidClaimStatus.selector, 0));
        vault.executeClaim(0);

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.resolveDispute(0, true);
        vm.expectEmit(address(vault));
        emit Events.ClaimResolved(0, true);
        vm.prank(admin);
        vault.resolveDispute(0, true);

        vault.executeClaim(0);
        assertEq(vault.bonds(issuer).amount, 30_000e18);
    }

    function test_dispute_rejected() public {
        _bond(50_000e18, 50_000e18);
        vm.prank(auditor);
        vault.raiseClaim(issuer, address(lira), 20_000e18);
        vm.prank(issuer);
        vault.disputeClaim(0);
        vm.prank(admin);
        vault.resolveDispute(0, false);

        assertEq(uint8(vault.claims(0).status), uint8(ClaimStatus.Cancelled));
        assertEq(vault.openClaims(issuer), 0);
        assertEq(vault.bonds(issuer).amount, 50_000e18);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidClaimStatus.selector, 0));
        vault.resolveDispute(0, true);
    }

    function test_dispute_onlyInsideTheWindow() public {
        _bond(50_000e18, 50_000e18);
        vm.prank(auditor);
        vault.raiseClaim(issuer, address(lira), 20_000e18);
        skip(7 days);
        vm.prank(issuer);
        vm.expectRevert(abi.encodeWithSelector(Errors.DisputeWindowClosed.selector, 0));
        vault.disputeClaim(0);
    }

    function test_cancelClaim() public {
        _bond(50_000e18, 50_000e18);
        vm.prank(auditor);
        vault.raiseClaim(issuer, address(lira), 20_000e18);

        vm.prank(auditor);
        vm.expectRevert(Errors.NotAuthorized.selector);
        vault.cancelClaim(0);
        vm.prank(admin);
        vault.cancelClaim(0);
        assertEq(uint8(vault.claims(0).status), uint8(ClaimStatus.Cancelled));
        assertEq(vault.openClaims(issuer), 0);

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidClaimStatus.selector, 0));
        vault.cancelClaim(0);
    }

    /// An open claim holds the whole bond, also for an issuer whose 30 days are over.
    function test_openClaim_blocksWithdrawal() public {
        _bond(80_000e18, 50_000e18);
        vm.prank(issuer);
        vault.requestExit();
        skip(29 days);
        vm.prank(auditor);
        vault.raiseClaim(issuer, address(lira), 20_000e18);
        skip(2 days);

        vm.prank(issuer);
        vm.expectRevert(Errors.OpenClaims.selector);
        vault.withdrawBond(1e18, issuer);

        skip(7 days);
        vault.executeClaim(0);
        vm.prank(issuer);
        vault.withdrawBond(60_000e18, issuer);
        assertEq(vault.bonds(issuer).amount, 0);
    }

    /// The whole order of losses in one story: liquidation, insurance fund, issuer bond,
    /// and the lenders are never reached.
    function test_lossOrder_endToEnd() public {
        _bond(50_000e18, 50_000e18);
        _crash();

        // the shortfall is the issuer's fault: governance claims it from the bond
        vm.prank(admin);
        vault.raiseClaim(issuer, address(lira), 6000e18);
        skip(7 days);
        vault.executeClaim(0);
        assertEq(vault.insurance(address(wusdc)), 6000e18);

        _pushPrices();
        vm.prank(liquidator);
        engine.liquidate(liraUsdc, alice, 5100e18, _pricePayload());

        assertEq(engine.position(liraUsdc, alice).borrowShares, 0);
        assertGe(engine.supplyBalance(liraUsdc, lender), 1_000_000e18, "the lenders were not touched");
        assertEq(vault.bonds(issuer).amount, 44_000e18);
    }
}
