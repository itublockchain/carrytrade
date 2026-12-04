// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {console2} from "forge-std/console2.sol";

import {MarketEngine} from "../src/MarketEngine.sol";
import {SwapPool} from "../src/SwapPool.sol";
import {IWUSDC} from "../src/interfaces/IWUSDC.sol";
import {MockToken} from "../src/mocks/MockToken.sol";
import {Deployments} from "./Deployments.sol";

/// @notice Step 9 of the deployment: liquidity for the two swap pools and money for the
/// two lending pools, all from the deployer. Reads the addresses Deploy.s.sol wrote.
///
///   forge script script/Seed.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
///
/// Amounts in whole tokens, all optional. The defaults need 360,000 native USDC on the
/// deployer. With faucet money, scale everything down with the same variables.
///   SEED_POOL_LIRA   rate tokens for the lira pool     default 4,000,000 (the daily inflow cap)
///   SEED_POOL_USDC   WUSDC for each of the two pools   default 80,000
///   SEED_POOL_YEN    yen for the yen pool              default 20,000,000
///   SEED_LEND_USDC   WUSDC lent to the lira/USDC market default 200,000
///   SEED_LEND_YEN    yen lent to the lira/yen market   default 40,000,000
///   SEED_LIQUIDATOR  address that receives working capital for liquidations. Default: nobody.
///   SEED_LIQUIDATOR_USDC   native USDC for it          default 20,000
///   SEED_LIQUIDATOR_YEN    yen for it                  default 3,000,000
contract Seed is Deployments {
    function run() external {
        Deployment memory d = _read();
        uint256 poolLira = vm.envOr("SEED_POOL_LIRA", uint256(4_000_000)) * 1e18;
        uint256 poolUsdc = vm.envOr("SEED_POOL_USDC", uint256(80_000)) * 1e18;
        uint256 poolYen = vm.envOr("SEED_POOL_YEN", uint256(20_000_000)) * 1e18;
        uint256 lendUsdc = vm.envOr("SEED_LEND_USDC", uint256(200_000)) * 1e18;
        uint256 lendYen = vm.envOr("SEED_LEND_YEN", uint256(40_000_000)) * 1e18;
        address liquidator = vm.envOr("SEED_LIQUIDATOR", address(0));
        uint256 liquidatorUsdc = liquidator == address(0) ? 0 : vm.envOr("SEED_LIQUIDATOR_USDC", uint256(20_000)) * 1e18;
        uint256 liquidatorYen =
            liquidator == address(0) ? 0 : vm.envOr("SEED_LIQUIDATOR_YEN", uint256(3_000_000)) * 1e18;

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        uint256 usdcNeeded = 2 * poolUsdc + lendUsdc + liquidatorUsdc;
        require(deployer.balance > usdcNeeded, "Seed: not enough native USDC, lower the SEED_ amounts");

        MarketEngine engine = MarketEngine(d.marketEngine);
        SwapPool pool = SwapPool(d.swapPool);

        IWUSDC(d.wusdc).deposit{value: 2 * poolUsdc + lendUsdc}();
        MockToken(d.liraToken).mint(deployer, poolLira);
        MockToken(d.yenToken).mint(deployer, poolYen + lendYen + liquidatorYen);

        IERC20(d.wusdc).approve(d.swapPool, 2 * poolUsdc);
        IERC20(d.liraToken).approve(d.swapPool, poolLira);
        IERC20(d.yenToken).approve(d.swapPool, poolYen);
        pool.addLiquidity(d.poolLira, poolLira, poolUsdc);
        pool.addLiquidity(d.poolYen, poolYen, poolUsdc);

        IERC20(d.wusdc).approve(d.marketEngine, lendUsdc);
        IERC20(d.yenToken).approve(d.marketEngine, lendYen);
        engine.supply(d.marketLiraUsdc, lendUsdc, deployer);
        engine.supply(d.marketLiraYen, lendYen, deployer);

        if (liquidator != address(0)) {
            IERC20(d.yenToken).transfer(liquidator, liquidatorYen);
            (bool ok,) = liquidator.call{value: liquidatorUsdc}("");
            require(ok, "Seed: could not fund the liquidator");
        }
        vm.stopBroadcast();

        console2.log("lira pool   rate tokens / WUSDC", poolLira / 1e18, poolUsdc / 1e18);
        console2.log("yen pool    yen / WUSDC        ", poolYen / 1e18, poolUsdc / 1e18);
        console2.log("lent        WUSDC / yen        ", lendUsdc / 1e18, lendYen / 1e18);
    }
}
