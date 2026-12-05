// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {console2} from "forge-std/console2.sol";

import {Gateway} from "../src/Gateway.sol";
import {GuaranteeVault} from "../src/GuaranteeVault.sol";
import {IndexVault} from "../src/IndexVault.sol";
import {MarketEngine} from "../src/MarketEngine.sol";
import {PriceModule} from "../src/PriceModule.sol";
import {Registry} from "../src/Registry.sol";
import {SwapPool} from "../src/SwapPool.sol";
import {Roles} from "../src/libraries/Roles.sol";
import {Deployments} from "./Deployments.sol";

/// @notice Deploys the contracts that come after the demo next to the six that are
/// already running. Nothing of the demo is replaced.
///
///   forge script script/DeployNext.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
///
/// Has to run before Handover.s.sol, while the deployer still holds the owner role.
///
/// Environment, all optional:
///   CONNECT_GUARANTEE_VAULT   true connects the vault to MarketEngine right away. From then
///                             on a fifth of the interest fee and of every liquidation
///                             premium goes to the insurance fund. Default: false.
///   INDEX_TOKENS              comma separated rate tokens of the carry index. Without it
///                             no IndexVault is deployed. Each needs a pool against WUSDC,
///                             and no currency may weigh more than 40%, so at least three.
///   INDEX_WEIGHTS             their weights in basis points, adding up to 10000.
///   INDEX_FEE_RECIPIENT       receives the management fee. Default: the deployer.
///
/// Routes of the Gateway are set afterwards with Gateway.setRoute, one per bridged token,
/// once its ICTT remote exists.
contract DeployNext is Deployments {
    function run() external {
        Deployment memory d = _read();
        address[] memory tokens = vm.envOr("INDEX_TOKENS", ",", new address[](0));
        uint256[] memory weights = vm.envOr("INDEX_WEIGHTS", ",", new uint256[](0));
        require(tokens.length == weights.length, "DeployNext: INDEX_TOKENS and INDEX_WEIGHTS differ in length");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        Registry registry = Registry(d.registry);

        GuaranteeVault vault = new GuaranteeVault(MarketEngine(d.marketEngine), registry, IERC20(d.wusdc));
        if (vm.envOr("CONNECT_GUARANTEE_VAULT", false)) {
            MarketEngine(d.marketEngine).setGuaranteeVault(address(vault));
        }

        Gateway gateway = new Gateway(registry);
        registry.grantRole(Roles.MINTER, address(gateway));

        address index;
        if (tokens.length != 0) {
            uint16[] memory targetBps = new uint16[](weights.length);
            for (uint256 i; i < weights.length; ++i) {
                targetBps[i] = uint16(weights[i]);
            }
            index = address(
                new IndexVault(
                    registry,
                    PriceModule(d.priceModule),
                    SwapPool(d.swapPool),
                    IERC20(d.wusdc),
                    "Carrywall Carry Index",
                    "CARRY",
                    vm.envOr("INDEX_FEE_RECIPIENT", deployer),
                    50,
                    tokens,
                    targetBps
                )
            );
        }
        vm.stopBroadcast();

        console2.log("GuaranteeVault", address(vault));
        console2.log("  connected   ", MarketEngine(d.marketEngine).guaranteeVault() == address(vault));
        console2.log("Gateway       ", address(gateway));
        if (index != address(0)) console2.log("IndexVault    ", index);
    }
}
