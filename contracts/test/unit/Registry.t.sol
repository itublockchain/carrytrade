// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import {AccessList as IssuerAccessList} from "../../src/AccessList.sol";
import {Registry} from "../../src/Registry.sol";
import {Asset, WrapModel} from "../../src/interfaces/IRegistry.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {MockYieldToken} from "../../src/mocks/MockYieldToken.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

contract SixDecimals is ERC20("Six", "SIX") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }
}

contract RegistryTest is BaseTest {
    MockYieldToken internal real; // a second rate token, not registered in setUp
    address internal minter = makeAddr("minter");

    function setUp() public override {
        super.setUp();
        vm.startPrank(admin);
        real = new MockYieldToken("Carrywall Real Rate Token", "cBRL");
        registry.grantRole(Roles.MINTER, minter);
        vm.stopPrank();
    }

    function _realAsset() internal view returns (Asset memory a) {
        a = _asset("BRL", false);
        a.mintCap = 1_000_000e18;
        a.dailyInflowCap = 100_000e18;
    }

    function _register() internal {
        vm.prank(admin);
        registry.register(address(real), _realAsset());
    }

    // ---- register

    function test_register_storesTheCard() public {
        Asset memory input = _realAsset();
        // counters of the input are ignored
        input.minted = 5;
        input.inflowToday = 6;
        input.inflowDay = 7;

        vm.expectEmit(address(registry));
        emit Events.AssetRegistered(address(real), "BRL", admin);
        vm.expectEmit(address(registry));
        emit Events.CapsSet(address(real), 1_000_000e18, 100_000e18);
        vm.prank(admin);
        registry.register(address(real), input);

        Asset memory a = registry.assets(address(real));
        assertEq(a.issuer, admin);
        assertEq(a.currency, bytes3("BRL"));
        assertEq(uint8(a.model), uint8(WrapModel.LockAndMint));
        assertFalse(a.isFunding);
        assertFalse(a.permissioned);
        assertFalse(a.paused);
        assertEq(a.mintCap, 1_000_000e18);
        assertEq(a.dailyInflowCap, 100_000e18);
        assertEq(a.minted, 0);
        assertEq(a.inflowToday, 0);
        assertEq(a.inflowDay, 0);
        assertEq(a.accessList, address(0));

        assertTrue(registry.isListed(address(real)));
        address[] memory all = registry.all();
        assertEq(all.length, 4);
        assertEq(all[3], address(real));
        assertEq(registry.assetList(3), address(real));
    }

    function test_register_onlyCurator() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.register(address(real), _realAsset());
    }

    function test_register_rejectsZeroAddresses() public {
        Asset memory a = _realAsset();
        vm.startPrank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.register(address(0), a);
        a.issuer = address(0);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.register(address(real), a);
        vm.stopPrank();
    }

    function test_register_rejectsDuplicates() public {
        _register();
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetExists.selector, address(real)));
        registry.register(address(real), _realAsset());
    }

    /// Every token on the chain has 18 decimals. Contracts never convert decimals.
    function test_register_rejectsOtherDecimals() public {
        SixDecimals six = new SixDecimals();
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidDecimals.selector, address(six)));
        registry.register(address(six), _realAsset());
    }

    function test_register_permissionedNeedsAnAccessListAndViceVersa() public {
        Asset memory a = _realAsset();
        vm.startPrank(admin);
        a.permissioned = true;
        vm.expectRevert(Errors.InvalidParams.selector);
        registry.register(address(real), a);

        a.permissioned = false;
        a.accessList = makeAddr("list");
        vm.expectRevert(Errors.InvalidParams.selector);
        registry.register(address(real), a);
        vm.stopPrank();
    }

    // ---- setCaps

    function test_setCaps() public {
        _register();
        vm.expectEmit(address(registry));
        emit Events.CapsSet(address(real), 2e18, 1e18);
        vm.prank(admin);
        registry.setCaps(address(real), 2e18, 1e18);
        assertEq(registry.assets(address(real)).mintCap, 2e18);
        assertEq(registry.assets(address(real)).dailyInflowCap, 1e18);
    }

    function test_setCaps_onlyCuratorAndOnlyListed() public {
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(real)));
        registry.setCaps(address(real), 1, 1);

        _register();
        vm.prank(guardian);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.setCaps(address(real), 1, 1);
    }

    // ---- pause

    function test_setPaused_guardianCanOnlySwitchItOn() public {
        _register();
        vm.expectEmit(address(registry));
        emit Events.AssetPausedSet(address(real), true);
        vm.prank(guardian);
        registry.setPaused(address(real), true);
        assertTrue(registry.assets(address(real)).paused);

        vm.prank(guardian);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.setPaused(address(real), false);

        vm.prank(admin);
        registry.setPaused(address(real), false);
        assertFalse(registry.assets(address(real)).paused);
    }

    function test_setPaused_strangerCannot() public {
        _register();
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.setPaused(address(real), true);
    }

    function test_setPaused_onlyListed() public {
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(real)));
        registry.setPaused(address(real), true);
    }

    // ---- consume and release

    function test_consume_countsMintedAndTodaysInflow() public {
        _register();
        vm.prank(minter);
        registry.consume(address(real), 60_000e18);

        Asset memory a = registry.assets(address(real));
        assertEq(a.minted, 60_000e18);
        assertEq(a.inflowToday, 60_000e18);
        assertEq(a.inflowDay, block.timestamp / 1 days);
    }

    function test_consume_onlyMinter() public {
        _register();
        vm.prank(admin);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.consume(address(real), 1);
    }

    function test_consume_onlyListed() public {
        vm.prank(minter);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(real)));
        registry.consume(address(real), 1);
    }

    function test_consume_stopsWhilePaused() public {
        _register();
        vm.prank(guardian);
        registry.setPaused(address(real), true);
        vm.prank(minter);
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetPaused.selector, address(real)));
        registry.consume(address(real), 1);
    }

    /// If a bridge goes wrong, what can enter the chain in one day is known in advance.
    function test_consume_dailyInflowCap() public {
        _register();
        vm.startPrank(minter);
        registry.consume(address(real), 100_000e18);
        vm.expectRevert(Errors.DailyInflowExceeded.selector);
        registry.consume(address(real), 1);

        // the counter starts again on the next day
        skip(1 days);
        registry.consume(address(real), 100_000e18);
        vm.stopPrank();
        assertEq(registry.assets(address(real)).minted, 200_000e18);
        assertEq(registry.assets(address(real)).inflowToday, 100_000e18);
    }

    function test_consume_mintCap() public {
        _register();
        vm.prank(admin);
        registry.setCaps(address(real), 150_000e18, 100_000e18);

        vm.startPrank(minter);
        registry.consume(address(real), 100_000e18);
        skip(1 days);
        vm.expectRevert(Errors.MintCapExceeded.selector);
        registry.consume(address(real), 50_000e18 + 1);
        registry.consume(address(real), 50_000e18);
        vm.stopPrank();
        assertEq(registry.assets(address(real)).minted, 150_000e18);
    }

    function test_release_lowersMintedAndNeverUnderflows() public {
        _register();
        vm.startPrank(minter);
        registry.consume(address(real), 10e18);
        registry.release(address(real), 4e18);
        assertEq(registry.assets(address(real)).minted, 6e18);
        registry.release(address(real), 100e18);
        assertEq(registry.assets(address(real)).minted, 0);
        vm.stopPrank();
    }

    function test_release_onlyMinter() public {
        _register();
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.release(address(real), 1);
    }

    // ---- the sample token mints through the registry

    function test_mockToken_mintGoesThroughTheCaps() public {
        _register();
        vm.startPrank(admin);
        registry.grantRole(Roles.MINTER, address(real));
        real.setRegistry(registry);

        real.mint(alice, 100_000e18);
        assertEq(real.balanceOf(alice), 100_000e18);
        assertEq(registry.assets(address(real)).minted, 100_000e18);

        vm.expectRevert(Errors.DailyInflowExceeded.selector);
        real.mint(alice, 1);
        vm.stopPrank();

        vm.prank(alice);
        real.burn(40_000e18);
        assertEq(registry.assets(address(real)).minted, 60_000e18);
        assertEq(real.totalSupply(), 60_000e18);
    }

    function test_mockToken_onlyOwnerMints() public {
        vm.prank(stranger);
        vm.expectRevert();
        real.mint(stranger, 1);
    }

    // ---- access list

    function test_isAllowed_openTokenIsOpenToEveryone() public view {
        assertTrue(registry.isAllowed(address(lira), stranger));
        // an unknown token is not permissioned either
        assertTrue(registry.isAllowed(address(real), stranger));
    }

    function test_isAllowed_permissionedTokenAsksItsList() public {
        address issuer = makeAddr("issuer");
        IssuerAccessList list = new IssuerAccessList(issuer);
        Asset memory a = _realAsset();
        a.issuer = issuer;
        a.permissioned = true;
        a.accessList = address(list);
        vm.prank(admin);
        registry.register(address(real), a);

        assertFalse(registry.isAllowed(address(real), alice));
        vm.prank(issuer);
        list.setAllowed(alice, true);
        assertTrue(registry.isAllowed(address(real), alice));
        assertFalse(registry.isAllowed(address(real), bob));

        vm.prank(issuer);
        list.setAllowed(alice, false);
        assertFalse(registry.isAllowed(address(real), alice));
    }

    function test_accessList_onlyIssuer() public {
        IssuerAccessList list = new IssuerAccessList(makeAddr("issuer"));
        vm.prank(admin);
        vm.expectRevert(Errors.NotAuthorized.selector);
        list.setAllowed(alice, true);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new IssuerAccessList(address(0));
    }

    // ---- roles

    function test_roles_onlyOwnerGrants() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.grantRole(Roles.CURATOR, stranger);

        // a curator cannot make more curators
        address curator = makeAddr("curator");
        vm.prank(admin);
        registry.grantRole(Roles.CURATOR, curator);
        vm.prank(curator);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.grantRole(Roles.CURATOR, stranger);
    }

    function test_roles_handoverToTheSafe() public {
        address safe = makeAddr("safe");
        vm.startPrank(admin);
        registry.grantRole(Roles.OWNER, safe);
        registry.grantRole(Roles.CURATOR, safe);
        registry.renounceRole(Roles.CURATOR, admin);
        registry.renounceRole(Roles.OWNER, admin);
        vm.stopPrank();

        assertTrue(registry.hasRole(Roles.OWNER, safe));
        assertFalse(registry.hasRole(Roles.OWNER, admin));

        vm.prank(admin);
        vm.expectRevert(Errors.NotAuthorized.selector);
        registry.register(address(real), _realAsset());
        vm.prank(safe);
        registry.register(address(real), _realAsset());
    }

    function test_constructor_rejectsZeroAdmin() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new Registry(address(0));
    }
}
