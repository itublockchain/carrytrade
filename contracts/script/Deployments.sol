// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";

/// @notice Where a deployment is written and read back. One JSON file per chain in
/// packages/abi/addresses, the same file the interface and the server import.
abstract contract Deployments is Script {
    struct Deployment {
        address wusdc;
        address liraToken;
        address yenToken;
        address registry;
        address priceModule;
        address rateModelUsd;
        address rateModelJpy;
        address marketEngine;
        address swapPool;
        address carryRouter;
        address multicall3;
        bytes32 marketLiraUsdc;
        bytes32 marketLiraYen;
        bytes32 poolLira;
        bytes32 poolYen;
    }

    bytes32 internal constant NAV_LIRA = keccak256("nav:mTRY");
    bytes32 internal constant FX_TRY = keccak256("fx:TRY/USD");
    bytes32 internal constant FX_JPY = keccak256("fx:JPY/USD");

    function _path() internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/../packages/abi/addresses/", vm.toString(block.chainid), ".json");
    }

    function _write(Deployment memory d, address deployer, uint256 startBlock) internal {
        string memory root = "deployment";
        vm.serializeUint(root, "chainId", block.chainid);
        vm.serializeUint(root, "startBlock", startBlock);
        vm.serializeAddress(root, "deployer", deployer);
        vm.serializeAddress(root, "wusdc", d.wusdc);
        vm.serializeAddress(root, "liraToken", d.liraToken);
        vm.serializeAddress(root, "yenToken", d.yenToken);
        vm.serializeAddress(root, "registry", d.registry);
        vm.serializeAddress(root, "priceModule", d.priceModule);
        vm.serializeAddress(root, "rateModelUsd", d.rateModelUsd);
        vm.serializeAddress(root, "rateModelJpy", d.rateModelJpy);
        vm.serializeAddress(root, "marketEngine", d.marketEngine);
        vm.serializeAddress(root, "swapPool", d.swapPool);
        vm.serializeAddress(root, "carryRouter", d.carryRouter);
        vm.serializeAddress(root, "multicall3", d.multicall3);
        vm.serializeBytes32(root, "marketLiraUsdc", d.marketLiraUsdc);
        vm.serializeBytes32(root, "marketLiraYen", d.marketLiraYen);
        vm.serializeBytes32(root, "poolLira", d.poolLira);
        vm.serializeBytes32(root, "poolYen", d.poolYen);
        vm.serializeBytes32(root, "feedNavLira", NAV_LIRA);
        vm.serializeBytes32(root, "feedFxTry", FX_TRY);
        string memory json = vm.serializeBytes32(root, "feedFxJpy", FX_JPY);
        vm.writeJson(json, _path());
    }

    function _read() internal view returns (Deployment memory d) {
        string memory json = vm.readFile(_path());
        d.wusdc = vm.parseJsonAddress(json, ".wusdc");
        d.liraToken = vm.parseJsonAddress(json, ".liraToken");
        d.yenToken = vm.parseJsonAddress(json, ".yenToken");
        d.registry = vm.parseJsonAddress(json, ".registry");
        d.priceModule = vm.parseJsonAddress(json, ".priceModule");
        d.rateModelUsd = vm.parseJsonAddress(json, ".rateModelUsd");
        d.rateModelJpy = vm.parseJsonAddress(json, ".rateModelJpy");
        d.marketEngine = vm.parseJsonAddress(json, ".marketEngine");
        d.swapPool = vm.parseJsonAddress(json, ".swapPool");
        d.carryRouter = vm.parseJsonAddress(json, ".carryRouter");
        d.multicall3 = vm.parseJsonAddress(json, ".multicall3");
        d.marketLiraUsdc = vm.parseJsonBytes32(json, ".marketLiraUsdc");
        d.marketLiraYen = vm.parseJsonBytes32(json, ".marketLiraYen");
        d.poolLira = vm.parseJsonBytes32(json, ".poolLira");
        d.poolYen = vm.parseJsonBytes32(json, ".poolYen");
    }
}
