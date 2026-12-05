import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBridgedAssets } from "../src/bridge/config.ts";
import { unsignedMessages, warpAccessList } from "../src/bridge/warp.ts";
import { toWad } from "../src/price/remote.ts";
// The parts of the server that can be checked without a chain.
import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeAbiParameters, recoverAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Loop } from "../src/loop.ts";
import { encodePayload, signPayload, updateDigest, type Update } from "../src/price/payload.ts";

// Reference values made with Foundry's cast, independent of viem:
//   cast abi-encode "f(uint256,address,(bytes32,uint128,uint40,uint8))" 31337 <module> "(<feed>,<value>,<time>,1)"
//   cast keccak, cast wallet sign --no-hash
const MODULE = "0x0DCd1Bf9A1b36cE34237eEaFef220932846BCD82";
const UPDATE: Update = {
  feedId: "0xd05be4ad325266f5e776cd919d1f2d0ae9537b8bb6380445a824861c1224de90",
  value: 20_833_333_333_333_334n,
  timestamp: 1_796_000_000,
  source: 1,
};
const DIGEST = "0x50dd01cd21ad95bfed64f8fc1b484b85a0cdc857f7da45f19abae34cac592cf7";
const SIGNATURE =
  "0x3699d2d0e735e392d5051d37b111062466b469bb8724a64708f228428161f2c623a9bf28b2a1556349ca110d18c4f2bf03cf6a85afabe776727d26f62eea71cc1c";
// anvil's second development key, public knowledge
const SIGNER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

test("price digest: chain id, contract and update, as the contract hashes them", () => {
  assert.equal(updateDigest(31337, MODULE, UPDATE), DIGEST);
  // bound to the chain and to the deployment
  assert.notEqual(updateDigest(31338, MODULE, UPDATE), DIGEST);
  assert.notEqual(updateDigest(31337, "0x0000000000000000000000000000000000000001", UPDATE), DIGEST);
  assert.notEqual(updateDigest(31337, MODULE, { ...UPDATE, value: UPDATE.value + 1n }), DIGEST);
});

test("price payload: raw digest signature, one per update", async () => {
  const payload = await signPayload(SIGNER, 31337, MODULE, [UPDATE]);
  const [updates, signatures] = decodeAbiParameters(
    [
      {
        type: "tuple[]",
        components: [
          { name: "feedId", type: "bytes32" },
          { name: "value", type: "uint128" },
          { name: "timestamp", type: "uint40" },
          { name: "source", type: "uint8" },
        ],
      },
      { type: "bytes[]" },
    ],
    payload,
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0]!.value, UPDATE.value);
  assert.equal(updates[0]!.timestamp, UPDATE.timestamp);
  assert.equal(signatures[0], SIGNATURE);
  assert.equal(await recoverAddress({ hash: DIGEST, signature: signatures[0]! }), SIGNER.address);
  assert.throws(() => encodePayload([UPDATE], []));
});

const ENV = { RPC_URL: "http://127.0.0.1:8545", CHAIN_ID: "31337", PRICE_SIGNER_KEY: "11".repeat(32) };

test("config: defaults and what each mode needs", () => {
  const config = loadConfig(ENV);
  assert.equal(config.mode, "demo");
  assert.equal(config.port, 8787);
  assert.equal(config.chainId, 31337);
  assert.equal(config.priceSignerKey, `0x${"11".repeat(32)}`);
  assert.equal(config.liquidatorKey, null);
  assert.equal(config.adminToken, null);
  assert.equal(config.pricePushIntervalMs, 60_000);
  assert.equal(config.chainTimeTtlMs, 2_000);

  assert.throws(() => loadConfig({ ...ENV, RPC_URL: "" }), /RPC_URL/);
  assert.throws(() => loadConfig({ RPC_URL: ENV.RPC_URL, PRICE_SIGNER_KEY: ENV.PRICE_SIGNER_KEY }), /CHAIN_ID/);
  assert.throws(() => loadConfig({ ...ENV, PRICE_SIGNER_KEY: "" }), /PRICE_SIGNER_KEY/);
  assert.throws(() => loadConfig({ ...ENV, PRICE_SIGNER_KEY: "0x1234" }), /private key/);
  assert.throws(() => loadConfig({ ...ENV, MODE: "prod" }), /MODE/);
  assert.throws(() => loadConfig({ ...ENV, PORT: "eighty" }), /PORT/);
  // live mode relays, it needs a provider and no signing key
  assert.throws(() => loadConfig({ ...ENV, MODE: "live" }), /PRICE_UPSTREAM_URL/);
  assert.equal(loadConfig({ RPC_URL: ENV.RPC_URL, CHAIN_ID: "1", MODE: "live", PRICE_UPSTREAM_URL: "https://prices.example" }).mode, "live");
  // the two keys are kept apart
  assert.throws(() => loadConfig({ ...ENV, LIQUIDATOR_KEY: ENV.PRICE_SIGNER_KEY }), /different/);
});

test("store: events, positions, prices and the cursor", () => {
  const store = new Store(":memory:");
  assert.equal(store.nextBlock(), null);
  store.setNextBlock(12);
  store.setNextBlock(40);
  assert.equal(store.nextBlock(), 40);

  const event = {
    block: 7,
    logIndex: 2,
    txHash: "0xaa",
    address: "0xengine",
    name: "Borrow",
    marketId: "0xmarket",
    account: "0xalice",
    args: { assets: "10000000000000000000000" },
    timestamp: 1_796_000_000,
  };
  store.insertEvent(event);
  store.insertEvent(event); // the same log twice changes nothing
  store.insertEvent({ ...event, block: 9, logIndex: 0, name: "Repay" });
  assert.equal(store.eventCount(), 2);
  assert.deepEqual(store.eventsOf("0xalice", 10).map((e) => e.name), ["Repay", "Borrow"]);
  assert.deepEqual(store.eventsOf("0xalice", 10, 9).map((e) => e.name), ["Borrow"]);
  assert.equal(store.eventsOf("0xalice", 10)[1]!.args.assets, "10000000000000000000000");
  assert.equal(store.eventsNamed("Borrow").length, 1);
  assert.equal(store.eventsNamed("Borrow", 1_796_000_001).length, 0);
  assert.equal(store.eventsOfMarket("0xmarket", "Repay", 5).length, 1);

  // amounts larger than any SQLite integer survive the round trip
  const huge = 2n ** 127n + 12_345n;
  store.upsertPosition({ marketId: "0xmarket", account: "0xalice", supplyShares: 0n, borrowShares: huge, collateral: 5n });
  store.upsertPosition({ marketId: "0xmarket", account: "0xbob", supplyShares: 9n, borrowShares: 0n, collateral: 0n });
  assert.equal(store.positionsOf("0xalice")[0]!.borrowShares, huge);
  assert.deepEqual(store.borrowers().map((p) => p.account), ["0xalice"]);
  store.upsertPosition({ marketId: "0xmarket", account: "0xalice", supplyShares: 0n, borrowShares: 0n, collateral: 5n });
  assert.equal(store.borrowers().length, 0);
  assert.equal(store.allPositions().length, 2);

  store.insertPrice({ feedId: "0xfeed", timestamp: 100, value: 5n, source: 0 });
  store.insertPrice({ feedId: "0xfeed", timestamp: 200, value: 6n, source: 1 });
  assert.equal(store.latestPrice("0xfeed")!.value, 6n);
  assert.equal(store.oldestPrice("0xfeed")!.value, 5n);
  assert.equal(store.priceAt("0xfeed", 150)!.value, 5n);
  assert.equal(store.priceAt("0xfeed", 50), null);
  assert.deepEqual(store.priceHistory("0xfeed", 0, 10).map((p) => p.timestamp), [100, 200]);
  assert.equal(store.latestPrice("0xother"), null);

  assert.equal(store.get("k"), null);
  store.set("k", "1");
  store.set("k", "2");
  assert.equal(store.get("k"), "2");

  // a failed batch leaves nothing behind
  assert.throws(() =>
    store.transaction(() => {
      store.setNextBlock(99);
      throw new Error("boom");
    }),
  );
  assert.equal(store.nextBlock(), 40);
  store.close();
});

test("loop: keeps going after a failed pass and waits for the pass in flight on stop", async () => {
  let passes = 0;
  const errors: unknown[] = [];
  let finished = false;
  const loop = new Loop(
    async () => {
      passes += 1;
      if (passes === 1) throw new Error("first pass fails");
      await new Promise((resolve) => setTimeout(resolve, 30));
      finished = true;
    },
    (error) => errors.push(error),
  );
  loop.start(5);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await loop.stop();

  assert.equal(errors.length, 1);
  assert.ok(passes >= 2);
  assert.equal(finished, true);
  const settled = passes;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(passes, settled, "the loop ran again after stop");
});

// ---- bridge

test("a Warp message is cut into 32 byte storage keys with an end marker", () => {
  // 40 bytes: one full key, then 8 bytes, the 0xff marker and zeros
  const message = `0x${"ab".repeat(40)}`;
  const [item] = warpAccessList(message);
  assert.equal(item!.address, "0x0200000000000000000000000000000000000005");
  assert.deepEqual(item!.storageKeys, [`0x${"ab".repeat(32)}`, `0x${"ab".repeat(8)}ff${"00".repeat(23)}`]);

  // the aggregation service answers without the 0x prefix
  assert.deepEqual(warpAccessList("ab".repeat(40)), warpAccessList(message));

  // a message that ends on a key boundary gets a key of its own for the marker
  const [aligned] = warpAccessList(`0x${"cd".repeat(31)}`);
  assert.deepEqual(aligned!.storageKeys, [`0x${"cd".repeat(31)}ff`]);
  const [full] = warpAccessList(`0x${"cd".repeat(32)}`);
  assert.deepEqual(full!.storageKeys, [`0x${"cd".repeat(32)}`, `0xff${"00".repeat(31)}`]);
});

test("the unsigned Warp message is read from the precompile's log", () => {
  const body = "0000000000057fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d500000003aabbcc";
  const length = (body.length / 2).toString(16).padStart(64, "0");
  const data = `0x${"20".padStart(64, "0")}${length}${body}${"00".repeat(32 - ((body.length / 2) % 32))}` as const;
  const topic = "0x56600c567728a800c0aa927500f831cb451df66a7af570eb4df4dfbf4674887d" as const;
  const logs = [
    { address: "0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf", topics: [topic], data: "0x" },
    { address: "0x0200000000000000000000000000000000000005", topics: ["0x" + "11".repeat(32)], data },
    { address: "0x0200000000000000000000000000000000000005", topics: [topic], data },
  ] as any;
  assert.deepEqual(unsignedMessages(logs), [`0x${body}`]);
  assert.deepEqual(unsignedMessages([]), []);
});

test("a Chainlink answer is scaled to 18 decimals", () => {
  assert.equal(toWad(108_430_000n, 8), 1_084_300_000_000_000_000n);
  assert.equal(toWad(5n, 18), 5n);
  assert.equal(toWad(1_234_500_000_000_000_000_000n, 21), 1_234_500_000_000_000_000n);
});

test("bridge deployments are read per chain and unfinished ones are left out", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-"));
  const done = {
    symbol: "waEURS", name: "Aave Sepolia EURS", currency: "EUR", l1ChainId: "818718", token: "0x" + "11".repeat(20),
    l1Portal: "0x" + "22".repeat(20), hub: "0x" + "33".repeat(20), hubRpcUrl: "https://hub.example", hubChainId: "43113",
    hubDeployBlock: "123", sourcePortal: "0x" + "44".repeat(20), wrapper: "0x" + "55".repeat(20), sourceAsset: "0x" + "66".repeat(20),
    sourceRpcUrl: "https://source.example", sourceChainId: "11155111", fxFeed: "0x" + "77".repeat(20),
    marketUsdc: "0x" + "88".repeat(32), marketYen: "0x" + "99".repeat(32), pool: "0x" + "aa".repeat(32),
  };
  writeFileSync(join(dir, "bridge-waEURS.json"), JSON.stringify(done));
  writeFileSync(join(dir, "bridge-other.json"), JSON.stringify({ ...done, symbol: "other", l1ChainId: "31337" }));
  writeFileSync(join(dir, "bridge-half.json"), JSON.stringify({ symbol: "half", l1ChainId: "818718", wrapper: done.wrapper }));
  writeFileSync(join(dir, "bridge-dollar.json"), JSON.stringify({ ...done, symbol: "waUSDC", currency: "USD", fxFeed: "" }));
  writeFileSync(join(dir, "818718.json"), "{}");

  const assets = loadBridgedAssets(818718, dir);
  assert.deepEqual(assets.map((a) => a.symbol), ["waUSDC", "waEURS"]);
  assert.equal(assets[1]!.hubDeployBlock, 123);
  assert.equal(assets[1]!.sourceChainId, 11155111);
  assert.equal(assets[1]!.fxFeed, done.fxFeed);
  assert.equal(assets[0]!.fxFeed, null);
  assert.deepEqual(loadBridgedAssets(1, dir), []);
  assert.deepEqual(loadBridgedAssets(818718, join(dir, "missing")), []);
});
