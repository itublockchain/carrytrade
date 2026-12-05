// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

import {AaveWrapper} from "../../src/bridge/AaveWrapper.sol";
import {HubRelay} from "../../src/bridge/HubRelay.sol";
import {SourcePortal} from "../../src/bridge/SourcePortal.sol";
import {IAavePool} from "../../src/interfaces/IAave.sol";
import {Any2EVMMessage, EVMTokenAmount, IRouterClient} from "../../src/interfaces/ICCIP.sol";
import {ITeleporterMessenger} from "../../src/interfaces/ITeleporter.sol";

interface IAaveFaucet {
    function mint(address token, address to, uint256 amount) external returns (uint256);
}

/// The bridge contracts against the real thing: Aave V3 and the CCIP router on Ethereum
/// Sepolia, the CCIP router and TeleporterMessenger on Avalanche Fuji. Runs on a fork of
/// each chain, so nothing is sent and nothing is spent.
///
///   SOURCE_RPC_URL=... FUJI_RPC_URL=... forge test --match-contract BridgeForkTest
///
/// Without the two variables the tests are skipped, so the normal test run needs no network.
/// The source chain defaults to Ethereum Sepolia with Aave's EURS market. Another Aave
/// market or another chain is tried with SOURCE_POOL, SOURCE_ASSET, SOURCE_ATOKEN,
/// SOURCE_ROUTER and, where Aave runs a faucet for the asset, SOURCE_FAUCET.
contract BridgeForkTest is Test {
    // The source chain. Defaults: Ethereum Sepolia, Aave V3, EURS.
    address internal AAVE_POOL = vm.envOr("SOURCE_POOL", 0x6Ae43d3271ff6888e7Fc43Fd7321a503ff738951);
    address internal AAVE_FAUCET = vm.envOr("SOURCE_FAUCET", 0xC959483DBa39aa9E78757139af0e9a2EDEb3f42D);
    address internal USDC = vm.envOr("SOURCE_ASSET", 0x6d906e526a4e2Ca02097BA9d0caA3c382F52278E);
    address internal A_USDC = vm.envOr("SOURCE_ATOKEN", 0xB20691021F9AcED8631eDaa3c0Cd2949EB45662D);
    address internal ROUTER_SEPOLIA = vm.envOr("SOURCE_ROUTER", 0x0BF3dE8c5D3e8A2B34D2BEeB17ABfCeBaf363A59);
    uint64 internal constant SEL_SEPOLIA = 16_015_286_601_757_825_753;
    /// one whole unit of the asset
    uint256 internal ONE;

    // Avalanche Fuji
    address internal constant ROUTER_FUJI = 0xF694E193200268f9a4868e4Aa017A0118C9a8177;
    address internal constant MESSENGER = 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf;
    address internal constant WARP = 0x0200000000000000000000000000000000000005;
    uint64 internal constant SEL_FUJI = 14_767_482_510_784_806_043;
    bytes32 internal constant L1_CHAIN = 0x9479d5cf29cd8582aa13943d6efc5677fc94e7b9987f481dcf4c0ac9cb046a86;

    address internal alice = makeAddr("alice");
    address internal hubAddress = makeAddr("hub");
    address internal l1Portal = makeAddr("l1Portal");

    string internal sepoliaRpc = vm.envOr("SOURCE_RPC_URL", string(""));
    string internal fujiRpc = vm.envOr("FUJI_RPC_URL", string(""));

    function _onSepolia() internal returns (AaveWrapper wrapper, SourcePortal portal) {
        vm.createSelectFork(sepoliaRpc);
        ONE = 10 ** IERC20Metadata(USDC).decimals();
        wrapper = new AaveWrapper(IERC20(A_USDC), IERC20(USDC), IAavePool(AAVE_POOL), "Wrapped Aave token", "waTKN");
        portal = new SourcePortal(wrapper, IRouterClient(ROUTER_SEPOLIA), SEL_FUJI, address(this));
        portal.setHub(hubAddress);

        vm.deal(alice, 1 ether);
        if (AAVE_FAUCET == address(0)) {
            // an asset Aave does not hand out, like Circle's test USDC
            deal(USDC, alice, 10_000 * ONE);
        } else {
            vm.prank(alice);
            IAaveFaucet(AAVE_FAUCET).mint(USDC, alice, 10_000 * ONE);
        }
        emit log_named_string("asset", IERC20Metadata(USDC).symbol());
    }

    function test_fork_wrapperEarnsAavesRateOnSepolia() public {
        if (bytes(sepoliaRpc).length == 0) {
            vm.skip(true);
            return;
        }
        (AaveWrapper wrapper,) = _onSepolia();

        vm.startPrank(alice);
        IERC20(USDC).approve(address(wrapper), 10_000 * ONE);
        uint256 shares = wrapper.depositUnderlying(10_000 * ONE, alice);
        vm.stopPrank();

        assertEq(shares, 10_000e18);
        assertApproxEqRel(wrapper.rate(), 1e18, 1e12);
        assertApproxEqRel(IERC20(A_USDC).balanceOf(address(wrapper)), 10_000 * ONE, 1e12);

        // thirty days of what borrowers pay on Sepolia
        vm.warp(block.timestamp + 30 days);
        uint256 rate = wrapper.rate();
        assertGt(rate, 1.0005e18, "no interest after thirty days");
        emit log_named_decimal_uint("value of one share after 30 days", rate, 18);

        vm.prank(alice);
        uint256 out = wrapper.redeemToUnderlying(shares, alice, alice);
        assertGt(out, 10_000 * ONE);
        assertEq(IERC20(USDC).balanceOf(alice), out);
        assertApproxEqRel(out * 1e18 / ONE, shares * rate / 1e18, 1e12);
    }

    function test_fork_lockIsAcceptedByTheRealCcipRouter() public {
        if (bytes(sepoliaRpc).length == 0) {
            vm.skip(true);
            return;
        }
        (AaveWrapper wrapper, SourcePortal portal) = _onSepolia();

        uint256 fee = portal.quote();
        assertGt(fee, 0);
        emit log_named_decimal_uint("CCIP fee to Fuji, in the source chain's coin", fee, 18);

        vm.startPrank(alice);
        IERC20(USDC).approve(address(portal), 1000 * ONE);
        vm.expectRevert(abi.encodeWithSelector(SourcePortal.InsufficientFee.selector, fee));
        portal.wrapAndLock{value: fee - 1}(1000 * ONE, alice);

        uint256 balance = alice.balance;
        (bytes32 messageId, uint256 amount) = portal.wrapAndLock{value: fee + 0.01 ether}(1000 * ONE, alice);
        vm.stopPrank();

        assertTrue(messageId != bytes32(0), "the router did not take the message");
        assertEq(amount, 1000e18);
        assertEq(portal.locked(), amount);
        assertEq(wrapper.balanceOf(address(portal)), amount);
        assertEq(alice.balance, balance - fee, "only the router's fee was spent");

        // the way back, as the router delivers it
        uint256 gasBefore = gasleft();
        vm.prank(ROUTER_SEPOLIA);
        portal.ccipReceive(
            Any2EVMMessage({
                messageId: keccak256("return"),
                sourceChainSelector: SEL_FUJI,
                sender: abi.encode(hubAddress),
                data: abi.encode(alice, amount),
                destTokenAmounts: new EVMTokenAmount[](0)
            })
        );
        uint256 unlockGas = gasBefore - gasleft();
        emit log_named_uint("gas of the unlock, limit 300000", unlockGas);
        assertLt(unlockGas * 2, 300_000, "the unlock needs more than half of the gas the hub asks CCIP for");
        assertEq(wrapper.balanceOf(alice), amount);
        assertEq(portal.locked(), 0);
    }

    function test_fork_hubTalksToTheRealRouterAndMessengerOnFuji() public {
        if (bytes(fujiRpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(fujiRpc);
        // The Warp precompile is part of Avalanche's client, not of the EVM this test runs
        // in. Everything in front of it is the real messenger.
        vm.mockCall(WARP, abi.encodeWithSignature("sendWarpMessage(bytes)"), abi.encode(keccak256("warp")));

        address sourcePortal = makeAddr("sourcePortal");
        HubRelay hub = new HubRelay(
            IRouterClient(ROUTER_FUJI), SEL_SEPOLIA, ITeleporterMessenger(MESSENGER), L1_CHAIN, address(this)
        );
        hub.setPeers(sourcePortal, l1Portal);

        // a lock arrives over CCIP and leaves through the messenger
        uint256 gasBefore = gasleft();
        vm.prank(ROUTER_FUJI);
        hub.ccipReceive(
            Any2EVMMessage({
                messageId: keccak256("lock"),
                sourceChainSelector: SEL_SEPOLIA,
                sender: abi.encode(sourcePortal),
                data: abi.encode(alice, uint256(1000e18)),
                destTokenAmounts: new EVMTokenAmount[](0)
            })
        );
        // the real precompile charges about 50,000 gas on top of what is measured here
        uint256 forwardGas = gasBefore - gasleft() + 50_000;
        emit log_named_uint("gas of passing a lock on, limit 400000", forwardGas);
        assertLt(forwardGas * 3 / 2, 400_000, "passing a lock on needs too much of the gas the lock asks CCIP for");
        assertTrue(hub.processed(keccak256("lock")));

        // a return arrives through the messenger and leaves over CCIP, paid by the hub
        uint256 fee = hub.quoteReturn();
        assertGt(fee, 0);
        emit log_named_decimal_uint("CCIP fee Fuji to Sepolia, AVAX", fee, 18);

        vm.prank(MESSENGER);
        vm.expectRevert(abi.encodeWithSelector(HubRelay.InsufficientFee.selector, fee));
        hub.receiveTeleporterMessage(L1_CHAIN, l1Portal, abi.encode(alice, uint256(1000e18)));

        vm.deal(address(hub), 1 ether);
        gasBefore = gasleft();
        vm.prank(MESSENGER);
        hub.receiveTeleporterMessage(L1_CHAIN, l1Portal, abi.encode(alice, uint256(1000e18)));
        uint256 returnGas = gasBefore - gasleft();
        emit log_named_uint("gas of passing a return on, limit 700000", returnGas);
        assertLt(returnGas * 3 / 2, 700_000, "passing a return on needs too much of the gas the L1 asks for");
        assertEq(address(hub).balance, 1 ether - fee);
    }
}
