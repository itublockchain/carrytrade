// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";

import {PriceModule} from "../src/PriceModule.sol";
import {Registry} from "../src/Registry.sol";
import {Roles} from "../src/libraries/Roles.sol";
import {Deployments} from "./Deployments.sol";

/// @notice Step 11 of the deployment: the owner and curator roles move to the Safe and
/// the deployer gives up its own. After this, parameters only change through the Safe.
///
///   SAFE=0x... forge script script/Handover.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
///
/// Not done here: taking the deployer off the chain's contract deployer allow list.
/// That is a call to the allow list precompile by one of its admins, see chain/README.md.
/// The sample tokens keep the deployer as their owner, minting them stays with the team.
contract Handover is Deployments {
    function run() external {
        address safe = vm.envAddress("SAFE");
        require(safe.code.length != 0, "Handover: SAFE has no code on this chain");
        Deployment memory d = _read();
        Registry registry = Registry(d.registry);
        PriceModule priceModule = PriceModule(d.priceModule);

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        require(deployer != safe, "Handover: SAFE is the deployer");

        registry.grantRole(Roles.OWNER, safe);
        registry.grantRole(Roles.CURATOR, safe);
        priceModule.grantRole(Roles.OWNER, safe);
        priceModule.grantRole(Roles.CURATOR, safe);

        registry.renounceRole(Roles.CURATOR, deployer);
        registry.renounceRole(Roles.OWNER, deployer);
        priceModule.renounceRole(Roles.CURATOR, deployer);
        priceModule.renounceRole(Roles.OWNER, deployer);
        vm.stopBroadcast();

        console2.log("owner and curator of Registry and PriceModule:", safe);
        if (registry.hasRole(Roles.GUARDIAN, deployer)) {
            console2.log("the deployer is still a guardian, it can pause and nothing else");
        }
    }
}
