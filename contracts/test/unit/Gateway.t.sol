// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import {Gateway} from "../../src/Gateway.sol";
import {Pending, Route} from "../../src/interfaces/IGateway.sol";
import {IERC20SendAndCallReceiver, IERC20TokenTransferrer, SendTokensInput} from "../../src/interfaces/IICTT.sol";
import {Asset, IRegistry} from "../../src/interfaces/IRegistry.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {Events} from "../../src/libraries/Events.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {BaseTest} from "../helpers/BaseTest.sol";

/// Stands in for an ICTT ERC-20 remote: the token on this chain. A message from the home
/// chain mints, approves the receiver and calls it. A send burns.
contract MockRemote is ERC20, IERC20TokenTransferrer {
    SendTokensInput public lastSend;
    uint256 public lastSendAmount;
    uint256 public sends;

    constructor() ERC20("Bridged Peso Rate Token", "CETES") {}

    /// What the relayer triggers when a send-and-call arrives.
    function deliver(
        IERC20SendAndCallReceiver receiver,
        bytes32 sourceChain,
        address home,
        address sender,
        uint256 amount,
        bytes memory payload
    ) external {
        _mint(address(this), amount);
        _approve(address(this), address(receiver), amount);
        receiver.receiveTokens(sourceChain, home, sender, address(this), amount, payload);
    }

    /// A plain send to an address, which never passes the Gateway.
    function deliverPlain(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function send(SendTokensInput calldata input, uint256 amount) external {
        _spendAllowance(msg.sender, address(this), amount);
        _burn(msg.sender, amount);
        lastSend = input;
        lastSendAmount = amount;
        sends += 1;
    }

    /// Leaving through the remote directly, without the Gateway.
    function sendDirect(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

contract GatewayTest is BaseTest {
    bytes32 internal constant C_CHAIN = keccak256("fuji-c-chain");
    address internal home = makeAddr("tokenHome");
    address internal sender = makeAddr("senderOnHome");

    Gateway internal gateway;
    MockRemote internal cetes;

    function setUp() public override {
        super.setUp();
        cetes = new MockRemote();
        gateway = new Gateway(registry);

        Asset memory a = _asset("MXN", false);
        a.mintCap = 1_000_000e18;
        a.dailyInflowCap = 100_000e18;
        vm.startPrank(admin);
        registry.register(address(cetes), a);
        registry.grantRole(Roles.MINTER, address(gateway));
        gateway.setRoute(address(cetes), _route(true));
        vm.stopPrank();
    }

    function _route(bool active) internal view returns (Route memory) {
        return Route({tokenRemote: address(cetes), homeChainId: C_CHAIN, tokenHome: home, active: active});
    }

    function _arrive(address owner, uint256 amount) internal {
        cetes.deliver(gateway, C_CHAIN, home, sender, amount, abi.encode(owner));
    }

    function _minted() internal view returns (uint256) {
        return registry.assets(address(cetes)).minted;
    }

    // =========================================================================
    // routes
    // =========================================================================

    function test_setRoute() public {
        Route memory r = gateway.routes(address(cetes));
        assertEq(r.tokenRemote, address(cetes));
        assertEq(r.homeChainId, C_CHAIN);
        assertEq(r.tokenHome, home);
        assertTrue(r.active);

        vm.expectEmit(address(gateway));
        emit Events.RouteSet(address(cetes), address(cetes), C_CHAIN, home, false);
        vm.prank(admin);
        gateway.setRoute(address(cetes), _route(false));
        assertFalse(gateway.routes(address(cetes)).active);
    }

    function test_setRoute_guards() public {
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        gateway.setRoute(address(cetes), _route(true));

        vm.startPrank(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        gateway.setRoute(address(0), _route(true));

        Route memory r = _route(true);
        r.tokenRemote = address(0);
        vm.expectRevert(Errors.ZeroAddress.selector);
        gateway.setRoute(address(cetes), r);

        r = _route(true);
        r.tokenHome = address(0);
        vm.expectRevert(Errors.ZeroAddress.selector);
        gateway.setRoute(address(cetes), r);

        r = _route(true);
        r.homeChainId = bytes32(0);
        vm.expectRevert(Errors.InvalidParams.selector);
        gateway.setRoute(address(cetes), r);

        // a token has to be in the Registry before it can have a route
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, stranger));
        gateway.setRoute(stranger, _route(true));
        vm.stopPrank();

        vm.expectRevert(Errors.ZeroAddress.selector);
        new Gateway(IRegistry(address(0)));
    }

    // =========================================================================
    // way in
    // =========================================================================

    function test_arrival_underTheLimitsGoesToItsOwner() public {
        vm.expectEmit(address(gateway));
        emit Events.Admitted(address(cetes), alice, 60_000e18);
        _arrive(alice, 60_000e18);

        assertEq(cetes.balanceOf(alice), 60_000e18);
        assertEq(cetes.balanceOf(address(gateway)), 0);
        assertEq(_minted(), 60_000e18);
        assertEq(registry.assets(address(cetes)).inflowToday, 60_000e18);
        assertEq(gateway.nextPendingId(), 0);
    }

    /// Without an address in the payload the tokens go to whoever sent them on the home chain.
    function test_arrival_ownerDefaultsToTheSender() public {
        cetes.deliver(gateway, C_CHAIN, home, sender, 1000e18, "");
        assertEq(cetes.balanceOf(sender), 1000e18);

        cetes.deliver(gateway, C_CHAIN, home, sender, 1000e18, hex"1234");
        assertEq(cetes.balanceOf(sender), 2000e18);

        cetes.deliver(gateway, C_CHAIN, home, sender, 1000e18, abi.encode(address(0)));
        assertEq(cetes.balanceOf(sender), 3000e18);
    }

    /// More than the day allows: the transfer waits, and it does not count as minted.
    function test_arrival_aboveTheDailyLimitWaits() public {
        _arrive(alice, 60_000e18);

        vm.expectEmit(address(gateway));
        emit Events.Quarantined(0, address(cetes), bob, 50_000e18);
        _arrive(bob, 50_000e18);

        assertEq(cetes.balanceOf(bob), 0);
        assertEq(cetes.balanceOf(address(gateway)), 50_000e18);
        assertEq(gateway.quarantined(address(cetes)), 50_000e18);
        assertEq(_minted(), 60_000e18);

        Pending memory p = gateway.pending(0);
        assertEq(p.token, address(cetes));
        assertEq(p.owner, bob);
        assertEq(p.amount, 50_000e18);
        assertEq(p.receivedAt, block.timestamp);
        assertEq(gateway.nextPendingId(), 1);

        // smaller transfers that still fit keep flowing
        _arrive(alice, 40_000e18);
        assertEq(cetes.balanceOf(alice), 100_000e18);
    }

    /// The next day the limit is open again and anyone can hand the transfer over.
    function test_claim_whenTheLimitOpens() public {
        _arrive(alice, 60_000e18);
        _arrive(bob, 50_000e18);

        vm.expectRevert(Errors.DailyInflowExceeded.selector);
        gateway.claim(0);

        skip(1 days);
        vm.expectEmit(address(gateway));
        emit Events.Admitted(address(cetes), bob, 50_000e18);
        vm.prank(stranger);
        gateway.claim(0);

        assertEq(cetes.balanceOf(bob), 50_000e18);
        assertEq(gateway.quarantined(address(cetes)), 0);
        assertEq(_minted(), 110_000e18);
        assertEq(gateway.pending(0).amount, 0);

        vm.expectRevert(Errors.ZeroAmount.selector);
        gateway.claim(0);
        vm.expectRevert(Errors.ZeroAmount.selector);
        gateway.claim(99);
    }

    function test_arrival_aboveTheMintCapWaitsForTheCurator() public {
        vm.prank(admin);
        registry.setCaps(address(cetes), 80_000e18, 100_000e18);
        _arrive(alice, 60_000e18);
        _arrive(bob, 30_000e18);
        assertEq(gateway.quarantined(address(cetes)), 30_000e18);

        vm.expectRevert(Errors.MintCapExceeded.selector);
        gateway.claim(0);

        vm.prank(admin);
        registry.setCaps(address(cetes), 200_000e18, 100_000e18);
        gateway.claim(0);
        assertEq(cetes.balanceOf(bob), 30_000e18);
    }

    /// A paused token stops at the door. Nothing new of it circulates.
    function test_arrival_pausedTokenWaits() public {
        vm.prank(guardian);
        registry.setPaused(address(cetes), true);
        _arrive(alice, 1000e18);
        assertEq(cetes.balanceOf(alice), 0);
        assertEq(gateway.quarantined(address(cetes)), 1000e18);

        vm.prank(admin);
        registry.setPaused(address(cetes), false);
        gateway.claim(0);
        assertEq(cetes.balanceOf(alice), 1000e18);
    }

    /// Only the token's own remote, and only with a message from its own home.
    function test_arrival_onlyOverTheRoute() public {
        // somebody who is not the remote
        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        gateway.receiveTokens(C_CHAIN, home, sender, address(cetes), 1e18, "");

        // another chain, another home
        vm.expectRevert(Errors.NotAuthorized.selector);
        cetes.deliver(gateway, keccak256("other-chain"), home, sender, 1e18, "");
        vm.expectRevert(Errors.NotAuthorized.selector);
        cetes.deliver(gateway, C_CHAIN, stranger, sender, 1e18, "");

        // a token without a route
        MockRemote other = new MockRemote();
        vm.expectRevert(Errors.NotAuthorized.selector);
        other.deliver(gateway, C_CHAIN, home, sender, 1e18, "");

        // a route that was switched off
        vm.prank(admin);
        gateway.setRoute(address(cetes), _route(false));
        vm.expectRevert(Errors.NotAuthorized.selector);
        cetes.deliver(gateway, C_CHAIN, home, sender, 1e18, "");

        assertEq(cetes.totalSupply(), 0, "a refused delivery leaves nothing behind");
    }

    function test_arrival_zeroAmount() public {
        vm.expectRevert(Errors.ZeroAmount.selector);
        cetes.deliver(gateway, C_CHAIN, home, sender, 0, "");
    }

    /// A Gateway without the minter role admits nothing. Everything waits where it can be seen.
    function test_arrival_withoutTheMinterRoleEverythingWaits() public {
        vm.prank(admin);
        registry.revokeRole(Roles.MINTER, address(gateway));
        _arrive(alice, 1e18);
        assertEq(gateway.quarantined(address(cetes)), 1e18);
        assertEq(_minted(), 0);
    }

    // =========================================================================
    // way out
    // =========================================================================

    /// The owner of a waiting transfer can send it back where it came from.
    function test_bridgeBack() public {
        _arrive(alice, 60_000e18);
        _arrive(bob, 50_000e18);

        vm.prank(stranger);
        vm.expectRevert(Errors.NotAuthorized.selector);
        gateway.bridgeBack(0);

        vm.expectEmit(address(gateway));
        emit Events.BridgedBack(0, address(cetes), bob, 50_000e18);
        vm.prank(bob);
        gateway.bridgeBack(0);

        (
            bytes32 destinationChain,
            address destinationHome,
            address recipient,
            address feeToken,
            uint256 fee,,
            uint256 gasLimit,
            address multiHopFallback
        ) = cetes.lastSend();
        assertEq(destinationChain, C_CHAIN);
        assertEq(destinationHome, home);
        assertEq(recipient, bob);
        assertEq(feeToken, address(0));
        assertEq(fee, 0);
        assertEq(gasLimit, gateway.RETURN_GAS_LIMIT());
        assertEq(multiHopFallback, address(0));
        assertEq(cetes.lastSendAmount(), 50_000e18);

        assertEq(cetes.balanceOf(address(gateway)), 0);
        assertEq(gateway.quarantined(address(cetes)), 0);
        assertEq(cetes.totalSupply(), 60_000e18);
        assertEq(_minted(), 60_000e18, "it never counted as minted");

        vm.prank(bob);
        vm.expectRevert(Errors.NotAuthorized.selector);
        gateway.bridgeBack(0);
    }

    /// Leaving through the Gateway tells the Registry that the tokens are gone.
    function test_exit() public {
        _arrive(alice, 60_000e18);
        vm.startPrank(alice);
        cetes.approve(address(gateway), type(uint256).max);
        vm.expectEmit(address(gateway));
        emit Events.Exited(address(cetes), alice, bob, 25_000e18);
        gateway.exit(address(cetes), 25_000e18, bob);
        vm.stopPrank();

        assertEq(cetes.balanceOf(alice), 35_000e18);
        assertEq(cetes.totalSupply(), 35_000e18);
        assertEq(_minted(), 35_000e18);
        (,, address recipient,,,,,) = cetes.lastSend();
        assertEq(recipient, bob);
        assertEq(cetes.lastSendAmount(), 25_000e18);
    }

    function test_exit_guards() public {
        _arrive(alice, 1000e18);
        vm.startPrank(alice);
        cetes.approve(address(gateway), type(uint256).max);
        vm.expectRevert(Errors.ZeroAmount.selector);
        gateway.exit(address(cetes), 0, alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        gateway.exit(address(cetes), 1e18, address(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(lira)));
        gateway.exit(address(lira), 1e18, alice);
        vm.stopPrank();
    }

    /// Somebody leaves through the remote directly. The cap would fill up with tokens
    /// that are gone, so anyone can bring the count back to what circulates.
    function test_reconcile() public {
        _arrive(alice, 60_000e18);
        _arrive(bob, 50_000e18); // waits
        vm.prank(alice);
        cetes.sendDirect(20_000e18);
        assertEq(_minted(), 60_000e18);

        vm.expectEmit(address(gateway));
        emit Events.Reconciled(address(cetes), 20_000e18);
        vm.prank(stranger);
        uint256 released = gateway.reconcile(address(cetes));

        assertEq(released, 20_000e18);
        assertEq(_minted(), 40_000e18, "what circulates, without what is waiting");
        assertEq(gateway.reconcile(address(cetes)), 0);

        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(lira)));
        gateway.reconcile(address(lira));
    }

    /// The limit of this contract, stated as a test: a plain send to an address does not
    /// pass the Gateway, and reconcile never raises the count. The remote has to be one
    /// that only delivers here.
    function test_knownLimit_plainSendsBypassTheDoor() public {
        cetes.deliverPlain(alice, 500_000e18);
        assertEq(cetes.balanceOf(alice), 500_000e18);
        assertEq(_minted(), 0);
        assertEq(gateway.reconcile(address(cetes)), 0);
        assertEq(_minted(), 0);
    }

    /// Whatever arrives is with its owner, waiting at the door, or on its way back.
    function testFuzz_nothingIsLost(uint256[8] memory amounts, uint8 skipDays) public {
        uint256 arrived;
        for (uint256 i; i < amounts.length; ++i) {
            uint256 amount = bound(amounts[i], 1, 80_000e18);
            _arrive(alice, amount);
            arrived += amount;
            if (i == 3) skip(uint256(skipDays % 3) * 1 days);
        }
        assertEq(cetes.balanceOf(alice) + gateway.quarantined(address(cetes)), arrived);
        assertEq(cetes.balanceOf(address(gateway)), gateway.quarantined(address(cetes)));
        assertEq(_minted(), cetes.balanceOf(alice));
        assertLe(_minted(), 1_000_000e18);
        assertLe(registry.assets(address(cetes)).inflowToday, 100_000e18);
    }
}
