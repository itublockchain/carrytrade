// The demo scenario of the technical design, end to end against a local chain:
// deploy, seed, open a position with one transaction, move the FX rate, watch the
// liquidator act on its own, fund the same position in yen, close.
//
// Needs anvil and forge on the PATH. Skipped when they are missing.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { fileURLToPath } from "node:url";

import { carryRouterAbi, deployments, marketEngineAbi, mockTokenAbi, priceModuleAbi } from "@carrywall/abi";
import { WAD, borrowAmountForLeverage, previewOpen } from "@carrywall/math";
import { createWalletClient, http, maxUint256, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import type { Config } from "../src/config.ts";
import { start, type Running } from "../src/server.ts";

// The well known development keys of anvil. They hold nothing anywhere else.
const KEYS = {
  deployer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  priceSigner: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  liquidator: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  alice: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  bob: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  carol: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
} as const satisfies Record<string, Hex>;

const ADMIN_TOKEN = "e2e-secret";
const contractsDir = fileURLToPath(new URL("../../contracts", import.meta.url));
const hasTools = ["anvil", "forge"].every((tool) => spawnSync(tool, ["--version"]).status === 0);

let anvil: ChildProcess;
let server: Running;
let tmp: string;
let rpcUrl: string;

function config(): Config {
  return {
    rpcUrl,
    chainId: 31337,
    mode: "demo",
    port: 0,
    dbPath: join(tmp, "e2e.db"),
    adminToken: ADMIN_TOKEN,
    priceSignerKey: KEYS.priceSigner,
    liquidatorKey: KEYS.liquidator,
    corsOrigin: "*",
    indexerIntervalMs: 250,
    liquidatorIntervalMs: 250,
    pricePushIntervalMs: 0,
    priceUpstreamUrl: null,
    demoConfigPath: fileURLToPath(new URL("../demo.json", import.meta.url)),
    timestampSkewSeconds: 2,
    liquidatorGasReserve: 5n,
    chainTimeTtlMs: 0,
    relayerIntervalMs: 0,
    remoteFeedIntervalMs: 0,
    aggregatorUrl: "http://127.0.0.1:1/unused",
  };
}

const d = () => server.ctx.deployment;
const alice = privateKeyToAccount(KEYS.alice);
const bob = privateKeyToAccount(KEYS.bob);

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const address = s.address();
      const port = typeof address === "object" && address ? address.port : 0;
      s.close(() => resolve(port));
    });
  });
}

async function waitForRpc(url: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("anvil did not start");
}

function forgeScript(script: string, key: Hex, env: Record<string, string>): void {
  execFileSync("forge", ["script", script, "--rpc-url", rpcUrl, "--broadcast", "--private-key", key], {
    cwd: contractsDir,
    env: { ...process.env, ...env },
    stdio: "pipe",
  });
}

async function api<T = any>(path: string, init?: { method?: string; body?: unknown; token?: string }): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(init?.token ? { "x-admin-token": init.token } : {}),
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

function wallet(key: Hex) {
  return createWalletClient({ account: privateKeyToAccount(key), chain: server.ctx.chain, transport: http(rpcUrl) });
}

async function mined(hash: Hex): Promise<void> {
  const receipt = await server.ctx.publicClient.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, "success", `transaction ${hash} reverted`);
}

/** What the interface does when the user presses the button. */
async function openPosition(key: Hex, marketId: Hex, equity: bigint, leverage: bigint): Promise<bigint> {
  const client = wallet(key);
  const user = client.account.address;
  const { body: markets } = await api<any[]>("/markets");
  const market = markets.find((m) => m.id === marketId);

  // 1. a fresh price packet from the backend
  const { body: price } = await api(`/price?tokens=${market.collateral.address},${market.debt.address}`);
  // 2. leverage to borrow amount, preview to minimum collateral with half a percent of slippage
  const priceDebt = BigInt(price.prices[market.debt.address].price);
  const priceCollateral = BigInt(price.prices[market.collateral.address].price);
  const borrowAmount = borrowAmountForLeverage(equity, leverage, priceDebt);
  const preview = previewOpen({
    equity,
    borrowAmount,
    priceCollateral,
    priceDebt,
    priceQuote: WAD,
    collateralFeeBps: 10n,
    debtFeeBps: 10n,
    debtIsQuote: market.debt.address.toLowerCase() === d().wusdc.toLowerCase(),
    lltv: BigInt(market.lltv),
  });
  const minCollateralOut = (preview.collateralOut * 995n) / 1000n;

  // 3. the operator permission, once
  const isOperator = await server.ctx.publicClient.readContract({
    address: d().marketEngine,
    abi: marketEngineAbi,
    functionName: "isOperator",
    args: [user, d().carryRouter],
  });
  if (!isOperator) {
    await mined(await client.writeContract({ address: d().marketEngine, abi: marketEngineAbi, functionName: "setOperator", args: [d().carryRouter, true] }));
  }

  // 4. dry run, 5. send with the equity as the value of the transaction
  const params = { marketId, borrowAmount, minCollateralOut, deadline: Math.floor(Date.now() / 1000) + 600, priceUpdate: price.payload as Hex };
  const { result } = await server.ctx.publicClient.simulateContract({
    address: d().carryRouter,
    abi: carryRouterAbi,
    functionName: "open",
    args: [params],
    value: equity,
    account: client.account,
  });
  assert.equal(result, preview.collateralOut, "the TypeScript preview and the contract disagree");
  await mined(await client.writeContract({ address: d().carryRouter, abi: carryRouterAbi, functionName: "open", args: [params], value: equity }));
  await server.indexer.sync();
  return result;
}

before(async () => {
  if (!hasTools) return;
  const port = await freePort();
  rpcUrl = `http://127.0.0.1:${port}`;
  anvil = spawn("anvil", ["--port", String(port), "--balance", "1000000", "--silent"], { stdio: "ignore" });
  await waitForRpc(rpcUrl);

  forgeScript("script/Deploy.s.sol", KEYS.deployer, { PRICE_SIGNER: privateKeyToAccount(KEYS.priceSigner).address });
  forgeScript("script/Seed.s.sol", KEYS.deployer, { SEED_LIQUIDATOR: privateKeyToAccount(KEYS.liquidator).address });

  tmp = mkdtempSync(join(tmpdir(), "carrywall-e2e-"));
  server = await start(config(), { manual: true, quiet: true });
});

after(async () => {
  await server?.stop();
  anvil?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const e2e = (name: string, fn: () => Promise<void>) => test(name, { skip: hasTools ? false : "anvil and forge are not installed" }, fn);

e2e("the deployment on the local chain is the one compiled into @carrywall/abi", async () => {
  const written = JSON.parse(readFileSync(join(contractsDir, "../packages/abi/addresses/31337.json"), "utf8"));
  assert.equal(
    written.marketEngine,
    deployments[31337]!.marketEngine,
    'The deploy script produces other addresses than packages/abi knows. Run "pnpm abi" and commit the result.',
  );
});

e2e("health, tokens and markets after start", async () => {
  const health = await api("/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.mode, "demo");
  assert.equal(health.body.priceSigner, privateKeyToAccount(KEYS.priceSigner).address);
  assert.equal(health.body.liquidator, privateKeyToAccount(KEYS.liquidator).address);
  assert.ok(Number(health.body.lastIndexedBlock) > 0);

  const tokens = (await api<any[]>("/tokens")).body;
  assert.deepEqual(tokens.map((t) => t.symbol).sort(), ["WUSDC", "mJPY", "mTRY"]);
  const lira = tokens.find((t) => t.symbol === "mTRY");
  assert.equal(lira.currency, "TRY");
  assert.equal(lira.annualYield, "370000000000000000");
  assert.equal(lira.minted, (4_000_000n * WAD).toString());
  // fund value 1.20 at 48 lira per dollar, give or take the minutes since the server started
  assert.ok(BigInt(lira.price) >= WAD / 40n && BigInt(lira.price) < (WAD / 40n) * 1001n / 1000n);
  assert.equal(tokens.find((t) => t.symbol === "WUSDC").price, WAD.toString());

  const markets = (await api<any[]>("/markets")).body;
  assert.equal(markets.length, 2);
  const usdc = markets.find((m) => m.id === d().marketLiraUsdc);
  assert.equal(usdc.collateral.symbol, "mTRY");
  assert.equal(usdc.debt.symbol, "WUSDC");
  assert.equal(usdc.ltv, "650000000000000000");
  assert.equal(usdc.totalSupplyAssets, (200_000n * WAD).toString());
  assert.equal(usdc.borrowRate, "20000000000000000"); // nothing borrowed yet: the 2% floor
  assert.equal(usdc.collateralYield, "370000000000000000");
});

e2e("a signed packet from /price is accepted by the chain", async () => {
  const { body } = await api("/price");
  assert.equal(body.updates.length, 3);
  await mined(
    await wallet(KEYS.bob).writeContract({ address: d().priceModule, abi: priceModuleAbi, functionName: "update", args: [body.payload] }),
  );
  const [price] = await server.ctx.publicClient.readContract({
    address: d().priceModule,
    abi: priceModuleAbi,
    functionName: "getPrice",
    args: [d().liraToken],
  });
  assert.equal(price.toString(), body.prices[d().liraToken].price);
});


e2e("a packet for a wallet passes a simulation at the latest block, also after the minute turns", async () => {
  // A wallet simulates at the time of the latest block. The fund value grows once a
  // minute, and until a push carries the new value to the chain the packet handed out
  // must still be one that block accepts.
  const simulate = async () => {
    const { body: price } = await api("/price");
    await server.ctx.publicClient.simulateContract({ address: d().priceModule, abi: priceModuleAbi, functionName: "update", args: [price.payload], account: alice });
    return price;
  };
  await api("/admin/push", { method: "POST", token: ADMIN_TOKEN });
  const before = await simulate();

  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    mock.timers.tick(61_000);
    const later = await simulate();
    // the same values as before: nothing new enters without a push
    assert.deepEqual(later.prices, before.prices);
  } finally {
    mock.timers.reset();
  }
});

e2e("step 2 and 3: lira rate, dollar funding, 2x, one transaction", async () => {
  const collateralOut = await openPosition(KEYS.alice, d().marketLiraUsdc, 10_000n * WAD, 2n * WAD);

  const { body: positions } = await api<any[]>(`/positions/${alice.address}`);
  assert.equal(positions.length, 1);
  const p = positions[0];
  assert.equal(p.collateral, collateralOut.toString());
  assert.equal(p.debt, (10_000n * WAD).toString());
  // 19,980 dollar of collateral against 10,000: 1.4386
  assert.ok(BigInt(p.healthFactor) > (WAD * 143n) / 100n && BigInt(p.healthFactor) < (WAD * 145n) / 100n);
  assert.equal(p.liquidatable, false);
  // about 31% under the entry price
  assert.ok(BigInt(p.liqPrice) > (WAD * 172n) / 10_000n && BigInt(p.liqPrice) < (WAD * 175n) / 10_000n);

  const onChain = await server.ctx.publicClient.readContract({
    address: d().marketEngine,
    abi: marketEngineAbi,
    functionName: "healthFactor",
    args: [d().marketLiraUsdc, alice.address],
  });
  assert.equal(onChain.toString(), p.healthFactor, "the API and the contract compute a different health factor");

  const { body: history } = await api<any[]>(`/history/${alice.address}`);
  const names = history.map((e) => e.name);
  for (const name of ["PositionOpened", "Borrow", "SupplyCollateral", "OperatorSet"]) assert.ok(names.includes(name), name);
});

e2e("step 4: the rate slider moves and the health factor follows", async () => {
  const before = (await api<any[]>(`/positions/${alice.address}`)).body[0];
  const moved = await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "TRY", unitsPerUsd: "60" } });
  assert.equal(moved.status, 200);
  assert.match(moved.body.txHash, /^0x[0-9a-f]{64}$/);

  const afterMove = (await api<any[]>(`/positions/${alice.address}`)).body[0];
  // 48 to 60 lira per dollar takes a fifth off the collateral
  assert.ok(BigInt(afterMove.healthFactor) < BigInt(before.healthFactor));
  assert.ok(BigInt(afterMove.healthFactor) > (WAD * 114n) / 100n && BigInt(afterMove.healthFactor) < (WAD * 116n) / 100n);
  assert.equal(afterMove.liquidatable, false);

  // the push wrote it to the chain: the contract's own view agrees
  const onChain = await server.ctx.publicClient.readContract({
    address: d().marketEngine,
    abi: marketEngineAbi,
    functionName: "healthFactor",
    args: [d().marketLiraUsdc, alice.address],
  });
  assert.equal(onChain.toString(), afterMove.healthFactor);

  assert.deepEqual(await server.liquidator.run(), [], "a healthy position must be left alone");
});


e2e("explorer: transactions, addresses and blocks are read from the chain", async () => {
  const page = async (path: string) => {
    const response = await fetch(`${server.url}${path}`);
    return { status: response.status, html: await response.text() };
  };
  const pushed = await api("/admin/push", { method: "POST", token: ADMIN_TOKEN });
  const hash: string = pushed.body.txHash;

  const home = await page("/explorer");
  assert.equal(home.status, 200);
  assert.ok(home.html.includes("MarketEngine") && home.html.includes("PositionOpened"));

  const tx = await page(`/explorer/tx/${hash}`);
  assert.equal(tx.status, 200);
  assert.ok(tx.html.includes("Success") && tx.html.includes("update()") && tx.html.includes("PriceModule"));
  const block = /\/explorer\/block\/(\d+)/.exec(tx.html)![1];

  const blockPage = await page(`/explorer/block/${block}`);
  assert.equal(blockPage.status, 200);
  assert.ok(blockPage.html.includes(hash.slice(0, 18)));

  const account = await page(`/explorer/address/${alice.address}`);
  assert.equal(account.status, 200);
  assert.ok(account.html.includes("externally owned account") && account.html.includes("PositionOpened"));

  const contract = await page(`/explorer/address/${d().marketEngine}`);
  assert.ok(contract.html.includes("bytes of contract code") && contract.html.includes("MarketEngine"));

  assert.equal((await page("/explorer/tx/0x1234")).status, 400);
  assert.equal((await page(`/explorer/tx/0x${"00".repeat(32)}`)).status, 404);
  assert.equal((await fetch(`${server.url}/explorer/search?q=${hash}`, { redirect: "manual" })).status, 302);
});


e2e("rpc: calls are passed on to the node, single or in a batch", async () => {
  const rpc = async (body: unknown) => {
    const response = await fetch(`${server.url}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as any };
  };

  const chain = await rpc({ jsonrpc: "2.0", id: 7, method: "eth_chainId", params: [] });
  assert.deepEqual(chain.body, { jsonrpc: "2.0", id: 7, result: "0x7a69" });

  const pushed = await api("/admin/push", { method: "POST", token: ADMIN_TOKEN });
  const batch = await rpc([
    { jsonrpc: "2.0", id: "a", method: "eth_getCode", params: [d().marketEngine, "latest"] },
    { jsonrpc: "2.0", id: "b", method: "eth_getTransactionReceipt", params: [pushed.body.txHash] },
    { jsonrpc: "2.0", id: "c", method: "eth_getBalance", params: [alice.address, "latest"] },
  ]);
  assert.equal(batch.body.length, 3);
  assert.deepEqual(batch.body.map((r: any) => r.id), ["a", "b", "c"]);
  assert.ok(batch.body[0].result.length > 1_000);
  assert.equal(batch.body[1].result.status, "0x1");
  assert.ok(BigInt(batch.body[2].result) > 0n);

  // a mined receipt is answered from memory the second time, and is the same
  const again = await rpc({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [pushed.body.txHash] });
  assert.deepEqual(again.body.result, batch.body[1].result);

  // an error of the node comes back as it is
  const reverted = await rpc({ jsonrpc: "2.0", id: 2, method: "eth_call", params: [{ to: d().marketEngine, data: "0xdeadbeef" }, "latest"] });
  assert.ok(reverted.body.error);

  // only the public namespaces are passed on
  const closed = await rpc({ jsonrpc: "2.0", id: 3, method: "anvil_setBalance", params: [alice.address, "0x0"] });
  assert.equal(closed.body.error.code, -32601);
  assert.equal((await rpc([])).body.error.code, -32600);
  assert.equal((await fetch(`${server.url}/rpc`)).status, 200);
});

e2e("bridge: nothing is bridged to the local chain, and relaying needs the secret", async () => {
  const { status, body } = await api("/bridge");
  assert.equal(status, 200);
  assert.deepEqual(body, { assets: [], deliveries: [] });
  assert.equal((await api("/admin/relay", { method: "POST", body: { hubTx: `0x${"00".repeat(32)}` } })).status, 403);
  assert.equal((await api("/admin/relay", { method: "POST", token: ADMIN_TOKEN, body: { hubTx: "nonsense" } })).status, 400);
  const none = await api("/admin/relay", { method: "POST", token: ADMIN_TOKEN, body: { hubTx: `0x${"00".repeat(32)}` } });
  assert.deepEqual(none.body, { ok: true, deliveries: [] });
});

e2e("step 5: past the liquidation level the liquidator acts on its own", async () => {
  await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "TRY", unitsPerUsd: "70" } });
  const unhealthy = (await api<any[]>(`/positions/${alice.address}`)).body[0];
  assert.equal(unhealthy.liquidatable, true);
  assert.ok(BigInt(unhealthy.healthFactor) < WAD);

  const results = await server.liquidator.run();
  assert.equal(results.length, 1);
  const [result] = results;
  assert.equal(result!.borrower, alice.address.toLowerCase());
  assert.match(result!.txHash!, /^0x[0-9a-f]{64}$/);
  // half of the debt, with interest of the few seconds that passed
  assert.ok(BigInt(result!.repaid!) >= 5_000n * WAD && BigInt(result!.repaid!) < 5_001n * WAD);

  const afterLiquidation = (await api<any[]>(`/positions/${alice.address}`)).body[0];
  assert.equal(afterLiquidation.liquidatable, false);
  assert.ok(BigInt(afterLiquidation.healthFactor) > WAD);
  assert.ok(BigInt(afterLiquidation.debt) < 5_001n * WAD);
  assert.equal((BigInt(unhealthy.collateral) - BigInt(afterLiquidation.collateral)).toString(), result!.seized);

  // the seized collateral was sold again: the liquidator holds none of it
  const held = await server.ctx.publicClient.readContract({
    address: d().liraToken,
    abi: mockTokenAbi,
    functionName: "balanceOf",
    args: [server.liquidator.address!],
  });
  assert.equal(held, 0n);

  const { body: history } = await api<any[]>(`/history/${alice.address}`);
  assert.equal(history[0].name, "Liquidate");
  assert.deepEqual(await server.liquidator.run(), []);
});

e2e("step 6: the same position funded in yen", async () => {
  await openPosition(KEYS.bob, d().marketLiraYen, 10_000n * WAD, 2n * WAD);
  const { body: positions } = await api<any[]>(`/positions/${bob.address}`);
  const p = positions[0];
  assert.equal(p.market.debt.symbol, "mJPY");
  // 10,000 dollar in yen at 0.0064
  assert.equal(p.debt, (1_562_500n * WAD).toString());
  assert.ok(BigInt(p.healthFactor) > (WAD * 143n) / 100n);

  // a stronger yen makes the debt heavier, something a dollar funded position does not have
  await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "JPY", usdPerUnit: "0.0072" } });
  const stronger = (await api<any[]>(`/positions/${bob.address}`)).body[0];
  assert.ok(BigInt(stronger.debtValue) > BigInt(p.debtValue));
  assert.ok(BigInt(stronger.healthFactor) < BigInt(p.healthFactor));
});

e2e("weekend mode is switched from the panel", async () => {
  const moved = await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "TRY", source: "offHours" } });
  assert.equal(moved.body.prices[d().liraToken].offHours, true);
  const [, offHours] = await server.ctx.publicClient.readContract({
    address: d().priceModule,
    abi: priceModuleAbi,
    functionName: "getPrice",
    args: [d().liraToken],
  });
  assert.equal(offHours, true);
  await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "TRY", source: "market" } });
});

e2e("closing a position and the league table", async () => {
  const client = wallet(KEYS.bob);
  const { body: price } = await api("/price");
  const params = {
    marketId: d().marketLiraYen,
    repayShares: maxUint256,
    collateralIn: maxUint256,
    minUsdcOut: 0n,
    deadline: Math.floor(Date.now() / 1000) + 600,
    priceUpdate: price.payload as Hex,
  };
  await mined(await client.writeContract({ address: d().carryRouter, abi: carryRouterAbi, functionName: "close", args: [params] }));
  await server.indexer.sync();

  assert.deepEqual((await api<any[]>(`/positions/${bob.address}`)).body, []);

  const { body: board } = await api<any[]>("/leaderboard");
  assert.equal(board.length, 2);
  const bobRow = board.find((r) => r.account === bob.address.toLowerCase());
  const aliceRow = board.find((r) => r.account === alice.address.toLowerCase());
  assert.equal(bobRow.opens, 1);
  assert.equal(bobRow.closes, 1);
  assert.deepEqual(bobRow.positions, []);
  // bob paid for a stronger yen, alice was liquidated: both are below zero and ranked
  assert.ok(BigInt(bobRow.profit) < 0n);
  assert.ok(BigInt(aliceRow.profit) < 0n);
  assert.equal(aliceRow.positions[0].earns, "TRY");
  assert.equal(aliceRow.positions[0].borrows, "USD");
  assert.equal(board[0].rank, 1);
  assert.ok(BigInt(board[0].profit) >= BigInt(board[1].profit));
});

e2e("history of rates and prices for the charts", async () => {
  const rates = (await api<any[]>(`/markets/${d().marketLiraUsdc}/rates`)).body;
  assert.ok(rates.length > 0);
  assert.ok(BigInt(rates[0].rate) >= (WAD * 2n) / 100n);

  const prices = (await api<any[]>(`/prices/history?feed=${d().feedFxTry}`)).body;
  assert.ok(prices.length >= 3);
  // oldest first, and the last one is 70 lira per dollar
  assert.ok(prices[0].timestamp <= prices.at(-1).timestamp);
  assert.equal(prices.at(-1).value, ((WAD * WAD + 70n * WAD - 1n) / (70n * WAD)).toString());
});

e2e("the demo panel is closed without the secret and refuses nonsense", async () => {
  assert.equal((await api("/admin/fx", { method: "POST", body: { currency: "TRY", unitsPerUsd: "50" } })).status, 403);
  assert.equal((await api("/admin/fx", { method: "POST", token: "wrong", body: { currency: "TRY", unitsPerUsd: "50" } })).status, 403);
  assert.equal((await api("/admin/liquidate", { method: "POST" })).status, 403);

  const unknown = await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "XYZ", unitsPerUsd: "50" } });
  assert.equal(unknown.status, 400);
  const nothing = await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "TRY" } });
  assert.equal(nothing.status, 400);
  // a move the price module would refuse is stopped here with an explanation
  const tooFar = await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "TRY", unitsPerUsd: "200" } });
  assert.equal(tooFar.status, 400);
  assert.match(tooFar.body.error, /steps/);

  assert.equal((await api("/positions/not-an-address")).status, 400);
  assert.equal((await api("/nothing-here")).status, 404);
});

e2e("the fund value can be moved from the panel too", async () => {
  const before = BigInt((await api("/price")).body.prices[d().liraToken].nav);
  const response = await api("/admin/nav", { method: "POST", token: ADMIN_TOKEN, body: { token: "mTRY", value: "1.25", annualYield: "0.40" } });
  assert.equal(response.status, 200);
  const afterNav = (await api("/price")).body.prices[d().liraToken].nav;
  assert.ok(before < BigInt(afterNav));
  assert.ok(BigInt(afterNav) >= (WAD * 125n) / 100n);
  const lira = (await api<any[]>("/tokens")).body.find((t) => t.symbol === "mTRY");
  assert.equal(lira.annualYield, "400000000000000000");
});

e2e("a restart continues from the cursor and keeps the demo prices", async () => {
  await server.indexer.sync();
  const events = (await api("/health")).body.events;
  const fx = (await api("/price")).body.prices[d().liraToken].fx;
  await server.stop();
  server = await start(config(), { manual: true, quiet: true });

  assert.equal((await api("/health")).body.events, events);
  assert.equal((await api("/price")).body.prices[d().liraToken].fx, fx);
  assert.equal((await api<any[]>(`/positions/${alice.address}`)).body.length, 1);
});

e2e("left alone: the rate moves and the liquidation happens by itself", async () => {
  // this time the indexer and the liquidator run on their own timers
  await server.stop();
  server = await start(config(), { quiet: true });
  const carol = privateKeyToAccount(KEYS.carol);

  await openPosition(KEYS.carol, d().marketLiraUsdc, 5_000n * WAD, 2n * WAD);
  const opened = (await api<any[]>(`/positions/${carol.address}`)).body[0];
  assert.equal(opened.liquidatable, false);

  // 70 to 105 lira per dollar: a third of the collateral value is gone
  const moved = await api("/admin/fx", { method: "POST", token: ADMIN_TOKEN, body: { currency: "TRY", unitsPerUsd: "105" } });
  assert.equal(moved.status, 200);

  let position = opened;
  for (let i = 0; i < 100; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    position = (await api<any[]>(`/positions/${carol.address}`)).body[0];
    if (BigInt(position.debt) < BigInt(opened.debt)) break;
  }
  assert.ok(BigInt(position.debt) < (BigInt(opened.debt) * 51n) / 100n, "nobody liquidated the position");
  assert.equal(position.liquidatable, false);
  const { body: history } = await api<any[]>(`/history/${carol.address}`);
  assert.equal(history[0].name, "Liquidate");
});
