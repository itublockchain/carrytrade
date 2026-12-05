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
