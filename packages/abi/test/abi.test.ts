import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  carryRouterAbi,
  carrywallChain,
  deployments,
  errorsAbi,
  eventsAbi,
  getDeployment,
  marketEngineAbi,
} from "../src/index.ts";

const names = (abi: readonly { type: string; name?: string }[], type: string) =>
  abi.filter((x) => x.type === type).map((x) => x.name);

test("the generated ABIs match the Foundry build", (t) => {
  const out = new URL("../../../contracts/out/MarketEngine.sol/MarketEngine.json", import.meta.url);
  if (!existsSync(out)) {
    t.skip("contracts are not built");
    return;
  }
  const built = JSON.parse(readFileSync(out, "utf8")).abi;
  assert.deepEqual(JSON.parse(JSON.stringify(marketEngineAbi)), built, 'run "pnpm abi" to regenerate');
});

test("the events the indexer relies on exist", () => {
  const events = names(eventsAbi, "event");
  for (const name of [
    "MarketCreated",
    "Supply",
    "Withdraw",
    "SupplyCollateral",
    "WithdrawCollateral",
    "Borrow",
    "Repay",
    "Liquidate",
    "BadDebt",
    "Accrue",
    "RiskParamsSet",
    "OperatorSet",
    "PriceUpdated",
    "AssetRegistered",
    "CapsSet",
    "Swap",
    "PositionOpened",
    "PositionClosed",
  ]) {
    assert.ok(events.includes(name), `missing event ${name}`);
  }
});

test("the combined error ABI covers errors that surface through the router", () => {
  const all = names(errorsAbi, "error");
  const router = names(carryRouterAbi, "error");
  for (const name of ["Unhealthy", "StalePrice", "BorrowCapExceeded", "InsufficientLiquidity", "Slippage", "Expired"]) {
    assert.ok(all.includes(name), `missing error ${name}`);
  }
  // the reason the combined ABI exists
  assert.ok(!router.includes("Unhealthy"));
});

test("deployments and the chain definition", () => {
  for (const [chainId, d] of Object.entries(deployments)) {
    assert.equal(d.chainId, Number(chainId));
    for (const key of ["wusdc", "marketEngine", "carryRouter", "swapPool", "priceModule", "registry"] as const) {
      assert.match(d[key], /^0x[0-9a-fA-F]{40}$/, `${chainId}.${key}`);
    }
    assert.match(d.marketLiraUsdc, /^0x[0-9a-f]{64}$/);
    assert.equal(getDeployment(d.chainId), d);
  }
  assert.throws(() => getDeployment(1));

  const chain = carrywallChain({ id: 31337, rpcUrl: "http://127.0.0.1:8545", multicall3: "0x00000000000000000000000000000000000000aa" });
  assert.equal(chain.nativeCurrency.symbol, "USDC");
  assert.equal(chain.nativeCurrency.decimals, 18);
  assert.equal(chain.rpcUrls.default.http[0], "http://127.0.0.1:8545");
});
