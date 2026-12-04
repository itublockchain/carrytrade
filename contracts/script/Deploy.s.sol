// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";

import {CarryRouter} from "../src/CarryRouter.sol";
import {MarketEngine} from "../src/MarketEngine.sol";
import {PriceModule} from "../src/PriceModule.sol";
import {RateModel} from "../src/RateModel.sol";
import {Registry} from "../src/Registry.sol";
import {SwapPool} from "../src/SwapPool.sol";
import {MarketConfig} from "../src/interfaces/IMarketEngine.sol";
import {Feeds} from "../src/interfaces/IPriceModule.sol";
import {Curve} from "../src/interfaces/IRateModel.sol";
import {Asset, WrapModel} from "../src/interfaces/IRegistry.sol";
import {IWUSDC} from "../src/interfaces/IWUSDC.sol";
import {Roles} from "../src/libraries/Roles.sol";
import {MockFundingToken} from "../src/mocks/MockFundingToken.sol";
import {MockYieldToken} from "../src/mocks/MockYieldToken.sol";
import {WUSDC} from "../src/tokens/WUSDC.sol";
import {Multicall3} from "../src/vendor/Multicall3.sol";
import {Deployments} from "./Deployments.sol";

/// @notice Deploys the demo system in the order the contracts need each other and
/// writes the addresses to packages/abi/addresses/<chainId>.json.
///
///   forge script script/Deploy.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
///
/// Every contract is created directly by the deployer, never by another contract, so
/// the deployer is the only address the chain's contract deployer allow list needs.
///
/// Environment, all optional:
///   PRICE_SIGNER            address of the server's price signing key. Default: the deployer.
///   FEE_RECIPIENT           receives the protocol's share of interest. Default: the deployer.
///   GUARDIAN                may pause. Default: the deployer.
///   WUSDC                   existing wrapped native token, for example the one from the ICTT
///                           repository. Default: deploy src/tokens/WUSDC.sol.
///   MULTICALL3              existing Multicall3. Default: deploy our copy.
///   MAX_JUMP                largest move of one price update, 1e18 scaled. Default 0.5e18:
///                           wide, because the FX rate is moved hard on stage. Production is 0.05e18.
///   LIRA_MINT_CAP           default 40,000,000 tokens, one million dollar at 0.025.
///   LIRA_DAILY_INFLOW_CAP   default 4,000,000 tokens, a hundred thousand dollar a day.
contract Deploy is Deployments {
    // Turkish lira parameters of the technical design.
    uint64 internal constant LTV = 0.65e18;
    uint64 internal constant LLTV = 0.72e18;
    uint64 internal constant LIQ_BONUS = 0.08e18;
    uint64 internal constant CLOSE_FACTOR = 0.5e18;
    uint64 internal constant WEEKEND_HAIRCUT = 0.1e18;
    uint16 internal constant PROTOCOL_FEE_BPS = 1000;
    uint16 internal constant FEE_BPS = 10;
    uint16 internal constant OFF_HOURS_FEE_BPS = 50;

    /// Half a million dollar of debt per market, in each funding unit.
    uint128 internal constant BORROW_CAP_USDC = 500_000e18;
    uint128 internal constant BORROW_CAP_YEN = 80_000_000e18;

    function run() external returns (Deployment memory d) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        uint256 startBlock = block.number;

        _tokens(d);
        _registry(d, deployer);
        _prices(d, deployer);
        _markets(d, deployer);
        _periphery(d);
        vm.stopBroadcast();

        _write(d, deployer, startBlock);
        console2.log("deployer     ", deployer);
        console2.log("MarketEngine ", d.marketEngine);
        console2.log("CarryRouter  ", d.carryRouter);
        console2.log("addresses in ", _path());
    }

    /// 1 and 2. WUSDC and the sample tokens. Minting stays with the deployer.
    function _tokens(Deployment memory d) internal {
        d.wusdc = vm.envOr("WUSDC", address(0));
        if (d.wusdc == address(0)) d.wusdc = address(new WUSDC());
        d.liraToken = address(new MockYieldToken("Mock Lira Rate Token", "mTRY"));
        d.yenToken = address(new MockFundingToken("Mock Yen", "mJPY"));
    }

    /// 3. Registry, three tokens registered.
    function _registry(Deployment memory d, address deployer) internal {
        Registry registry = new Registry(deployer);
        d.registry = address(registry);
        registry.grantRole(Roles.CURATOR, deployer);
        registry.grantRole(Roles.GUARDIAN, vm.envOr("GUARDIAN", deployer));

        registry.register(d.wusdc, _asset(deployer, "USD", true, type(uint128).max, type(uint128).max));
        registry.register(
            d.liraToken,
            _asset(
                deployer,
                "TRY",
                false,
                uint128(vm.envOr("LIRA_MINT_CAP", uint256(40_000_000e18))),
                uint128(vm.envOr("LIRA_DAILY_INFLOW_CAP", uint256(4_000_000e18)))
            )
        );
        registry.register(d.yenToken, _asset(deployer, "JPY", true, 1_000_000_000e18, 1_000_000_000e18));

        registry.grantRole(Roles.MINTER, d.liraToken);
        registry.grantRole(Roles.MINTER, d.yenToken);
        MockYieldToken(d.liraToken).setRegistry(registry);
        MockFundingToken(d.yenToken).setRegistry(registry);
    }

    /// 4. PriceModule, the feeds of the three tokens, the server's signer.
    function _prices(Deployment memory d, address deployer) internal {
        address priceSigner = vm.envOr("PRICE_SIGNER", deployer);
        uint64 maxJump = uint64(vm.envOr("MAX_JUMP", uint256(0.5e18)));

        PriceModule priceModule = new PriceModule(deployer);
        d.priceModule = address(priceModule);
        priceModule.grantRole(Roles.CURATOR, deployer);
        priceModule.setFeeds(d.wusdc, _feeds(0, 0, maxJump));
        priceModule.setFeeds(d.liraToken, _feeds(NAV_LIRA, FX_TRY, maxJump));
        priceModule.setFeeds(d.yenToken, _feeds(0, FX_JPY, maxJump));
        priceModule.setSigner(priceSigner, true);
        console2.log("price signer ", priceSigner);
    }

    /// 5 and 6. Two interest curves, the engine and two markets. The dollar curve is the
    /// table of the technical design, the yen curve starts lower.
    function _markets(Deployment memory d, address deployer) internal {
        d.rateModelUsd =
            address(new RateModel(Curve({base: 0.02e18, slope1: 0.075e18, kink: 0.8e18, slope2: 1.6e18})));
        d.rateModelJpy =
            address(new RateModel(Curve({base: 0.005e18, slope1: 0.05e18, kink: 0.8e18, slope2: 1.6e18})));

        MarketEngine engine = new MarketEngine(
            PriceModule(d.priceModule), Registry(d.registry), vm.envOr("FEE_RECIPIENT", deployer)
        );
        d.marketEngine = address(engine);
        d.marketLiraUsdc = engine.createMarket(_market(d.liraToken, d.wusdc, d.rateModelUsd, BORROW_CAP_USDC));
        d.marketLiraYen = engine.createMarket(_market(d.liraToken, d.yenToken, d.rateModelJpy, BORROW_CAP_YEN));
    }

    /// 7, 8 and 10. SwapPool with two pools, CarryRouter and Multicall3. Liquidity
    /// comes with Seed.s.sol.
    function _periphery(Deployment memory d) internal {
        SwapPool pool = new SwapPool(PriceModule(d.priceModule), Registry(d.registry));
        d.swapPool = address(pool);
        d.poolLira = pool.createPool(d.liraToken, d.wusdc, FEE_BPS, OFF_HOURS_FEE_BPS);
        d.poolYen = pool.createPool(d.yenToken, d.wusdc, FEE_BPS, OFF_HOURS_FEE_BPS);

        d.carryRouter =
            address(new CarryRouter(MarketEngine(d.marketEngine), pool, PriceModule(d.priceModule), IWUSDC(d.wusdc)));

        d.multicall3 = vm.envOr("MULTICALL3", address(0));
        if (d.multicall3 == address(0)) d.multicall3 = address(new Multicall3());
    }

    function _asset(address issuer, bytes3 currency, bool isFunding, uint128 mintCap, uint128 dailyInflowCap)
        internal
        pure
        returns (Asset memory a)
    {
        a.issuer = issuer;
        a.currency = currency;
        a.model = WrapModel.LockAndMint;
        a.isFunding = isFunding;
        a.mintCap = mintCap;
        a.dailyInflowCap = dailyInflowCap;
    }

    function _feeds(bytes32 navFeedId, bytes32 fxFeedId, uint64 maxJump) internal pure returns (Feeds memory) {
        return Feeds({
            navFeedId: navFeedId,
            fxFeedId: fxFeedId,
            navMaxAge: 36 hours,
            fxMaxAgeMarket: 10 minutes,
            fxMaxAgeOffHours: 60 minutes,
            maxJump: maxJump
        });
    }

    function _market(address collateral, address debt, address rateModel, uint128 borrowCap)
        internal
        pure
        returns (MarketConfig memory)
    {
        return MarketConfig({
            collateral: collateral,
            debt: debt,
            rateModel: rateModel,
            ltv: LTV,
            lltv: LLTV,
            liqBonus: LIQ_BONUS,
            closeFactor: CLOSE_FACTOR,
            weekendHaircut: WEEKEND_HAIRCUT,
            protocolFeeBps: PROTOCOL_FEE_BPS,
            borrowCap: borrowCap,
            permissioned: false,
            paused: false
        });
    }
}
