// The demo scenario against a running server and a live chain, the way a wallet would
// do it: every transaction is simulated first and then sent.
//
//   SERVER_URL=http://127.0.0.1:8787 RPC_URL=... CHAIN_ID=... TESTER_KEY=0x... ADMIN_TOKEN=... \
//     node scripts/smoke.ts
//
// Open with one transaction, move the lira rate, wait for the liquidator, put the rate
// back, close. Uses a small position, so it can run next to real demo positions.
// Exits with a non-zero code at the first thing that is not as expected.
import { carryRouterAbi, carrywallChain, getDeployment, marketEngineAbi } from "@carrywall/abi";
import { WAD, borrowAmountForLeverage, formatWad, previewOpen } from "@carrywall/math";
import { createPublicClient, createWalletClient, http, maxUint256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const serverUrl = env("SERVER_URL", "http://127.0.0.1:8787");
const rpcUrl = env("RPC_URL");
const chainId = Number(env("CHAIN_ID"));
const adminToken = env("ADMIN_TOKEN");
const equity = BigInt(env("SMOKE_EQUITY", "200")) * WAD;

const d = getDeployment(chainId);
const chain = carrywallChain({ id: chainId, rpcUrl, multicall3: d.multicall3 });
const transport = http(rpcUrl, { batch: { wait: 20 }, retryCount: 8, retryDelay: 400 });
const account = privateKeyToAccount(env("TESTER_KEY") as Hex);
const publicClient = createPublicClient({ chain, transport });
const wallet = createWalletClient({ account, chain, transport });

async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${serverUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-admin-token": adminToken },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(`${path}: ${response.status} ${json.error ?? ""}`);
  return json;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const headroom = (estimate: bigint) => (estimate * 3n) / 2n + 100_000n;
const step = (text: string) => console.log(`\n== ${text}`);
const show = (label: string, value: string) => console.log(`   ${label.padEnd(22)} ${value}`);

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`CHECK FAILED: ${message}`);
  console.log(`   ok  ${message}`);
}

async function mined(hash: Hex, label = "transaction"): Promise<void> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: 3_000 });
  if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
  show(label, hash);
}

async function position(): Promise<any | undefined> {
  const positions = await api<any[]>(`/positions/${account.address}`);
  return positions.find((p) => p.marketId === d.marketLiraUsdc);
}

async function waitFor<T>(what: string, read: () => Promise<T | undefined | false>, attempts = 60): Promise<T> {
  for (let i = 0; i < attempts; i++) {
    const value = await read();
    if (value) return value;
    await sleep(2_000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function closeAll(): Promise<void> {
  const closePrice = await api("/price");
  const closeParams = {
    marketId: d.marketLiraUsdc,
    repayShares: maxUint256,
    collateralIn: maxUint256,
    minUsdcOut: 0n,
    deadline: Math.floor(Date.now() / 1000) + 900,
    priceUpdate: closePrice.payload as Hex,
  };
  const call = { address: d.carryRouter, abi: carryRouterAbi, functionName: "close", args: [closeParams], account } as const;
  const closing = await publicClient.simulateContract(call);
  show("native USDC back", formatWad(closing.result, 2));
  const gas = headroom(await publicClient.estimateContractGas(call));
  await mined(await wallet.writeContract({ ...call, gas }), "close transaction");
  await waitFor("the position to disappear", async () => (await position()) === undefined);
}

async function setRate(unitsPerUsd: string): Promise<void> {
  const result = await api("/admin/fx", { currency: "TRY", unitsPerUsd });
  show(`1 USD = ${unitsPerUsd} TRY`, result.txHash ? `pushed in ${result.txHash}` : "not pushed");
}

step("server and chain");
const health = await api("/health");
show("mode", health.mode);
show("indexed block", `${health.lastIndexedBlock} of ${health.head}`);
show("tester", account.address);
show("native USDC", formatWad(await publicClient.getBalance({ address: account.address }), 2));
check(health.chainId === chainId, "the server is on the same chain");
if ((await position()) !== undefined) {
  // a run that was interrupted left its position behind
  show("leftover position", "closing it first");
  await closeAll();
}
check((await position()) === undefined, "the tester has no open position in the lira/USDC market");

step("open: lira rate, dollar funding, 2x, one transaction");
const markets = await api<any[]>("/markets");
const market = markets.find((m) => m.id === d.marketLiraUsdc);
const price = await api(`/price?tokens=${market.collateral.address},${market.debt.address}`);
const priceDebt = BigInt(price.prices[market.debt.address].price);
const priceCollateral = BigInt(price.prices[market.collateral.address].price);
const borrowAmount = borrowAmountForLeverage(equity, 2n * WAD, priceDebt);
const preview = previewOpen({
  equity,
  borrowAmount,
  priceCollateral,
  priceDebt,
  priceQuote: WAD,
  collateralFeeBps: 10n,
  debtFeeBps: 10n,
  debtIsQuote: true,
  lltv: BigInt(market.lltv),
});

const isOperator = await publicClient.readContract({
  address: d.marketEngine,
  abi: marketEngineAbi,
  functionName: "isOperator",
  args: [account.address, d.carryRouter],
});
if (!isOperator) {
  await mined(await wallet.writeContract({ address: d.marketEngine, abi: marketEngineAbi, functionName: "setOperator", args: [d.carryRouter, true] }));
  show("operator", "router approved");
}

const openParams = {
  marketId: d.marketLiraUsdc,
  borrowAmount,
  minCollateralOut: (preview.collateralOut * 995n) / 1000n,
  deadline: Math.floor(Date.now() / 1000) + 900,
  priceUpdate: price.payload as Hex,
};
// what a wallet does before it shows the confirmation
const simulated = await publicClient.simulateContract({
  address: d.carryRouter,
  abi: carryRouterAbi,
  functionName: "open",
  args: [openParams],
  value: equity,
  account,
});
check(simulated.result === preview.collateralOut, "the simulation agrees with the preview computed in TypeScript");
// An estimate is made at the time of the latest block and can miss the interest accrual
// of the real transaction, so the limit gets headroom. An interface has to do the same.
const openGas = await publicClient.estimateContractGas({
  address: d.carryRouter,
  abi: carryRouterAbi,
  functionName: "open",
  args: [openParams],
  value: equity,
  account,
});
await mined(
  await wallet.writeContract({
    address: d.carryRouter,
    abi: carryRouterAbi,
    functionName: "open",
    args: [openParams],
    value: equity,
    gas: headroom(openGas),
  }),
  "open transaction",
);

const opened = await waitFor("the position to be indexed", position);
show("collateral", `${formatWad(BigInt(opened.collateral), 2)} ${market.collateral.symbol}`);
show("debt", `${formatWad(BigInt(opened.debt), 2)} ${market.debt.symbol}`);
show("health factor", formatWad(BigInt(opened.healthFactor), 4));
show("liquidation price", `${formatWad(BigInt(opened.liqPrice), 5)} USD`);
check(BigInt(opened.collateral) === preview.collateralOut, "the position holds the collateral the preview promised");

step("the rate moves: 48 to 60 lira per dollar");
await setRate("60");
const afterMove = await waitFor("the health factor to fall", async () => {
  const p = await position();
  return p && BigInt(p.healthFactor) < BigInt(opened.healthFactor) ? p : undefined;
});
show("health factor", formatWad(BigInt(afterMove.healthFactor), 4));
check(!afterMove.liquidatable, "still above the liquidation threshold");
const onChain = await publicClient.readContract({
  address: d.marketEngine,
  abi: marketEngineAbi,
  functionName: "healthFactor",
  args: [d.marketLiraUsdc, account.address],
});
show("health factor on chain", formatWad(onChain, 4));
check(onChain < BigInt(opened.healthFactor), "the contract's own view fell too, the price reached the chain");

step("past the threshold: 70 lira per dollar, and the liquidator on its own");
await setRate("70");
const liquidated = await waitFor("the liquidation", async () => {
  const p = await position();
  return p && BigInt(p.debt) < (BigInt(opened.debt) * 6n) / 10n ? p : undefined;
});
show("debt", `${formatWad(BigInt(liquidated.debt), 2)} ${market.debt.symbol}`);
show("health factor", formatWad(BigInt(liquidated.healthFactor), 4));
check(!liquidated.liquidatable, "the position is healthy again");
const history = await api<any[]>(`/history/${account.address}?limit=5`);
const liquidation = history.find((e) => e.name === "Liquidate");
check(liquidation !== undefined, "the liquidation is in the history");
show("liquidation transaction", liquidation.txHash);

step("the rate goes back: 58, then 48");
await setRate("58");
await setRate("48");

step("close everything");
await closeAll();
check(true, "no debt and no collateral left");

console.log("\nSmoke test passed.");
