import { parseAbi, createPublicClient, http, type Hex, type PublicClient } from "viem";

import type { ChainContext } from "../chain.ts";
import type { Store } from "../db.ts";
import { Unavailable } from "../errors.ts";
import { logger } from "../log.ts";
import { Loop } from "../loop.ts";
import type { BridgedAsset } from "./config.ts";
import { TELEPORTER_MESSENGER, aggregateSignatures, unsignedMessages, warpAccessList } from "./warp.ts";

const hubAbi = parseAbi(["event ForwardedToL1(bytes32 indexed ccipMessageId, bytes32 indexed teleporterMessageId)"]);
const messengerAbi = parseAbi([
  "function receiveCrossChainMessage(uint32 messageIndex, address relayerRewardAddress)",
  "function messageReceived(bytes32 messageID) view returns (bool)",
]);

/** Public RPCs cap the block range of a log query. */
const RANGE = 100n;
const CHUNKS_PER_PASS = 20;
/** Enough for the Warp verification, the messenger and the mint. Unused gas is not paid for. */
const DELIVERY_GAS = 1_200_000n;

export interface Delivery {
  symbol: string;
  messageId: Hex;
  hubTx: Hex;
  l1Tx: Hex | null;
  at: number;
}

/**
 * Carries locks from the hub on C-Chain to the L1.
 *
 * When the hub passes a lock on, the Warp precompile of C-Chain emits a message. This
 * loop finds it, gets the primary network's aggregate signature for it and submits it
 * to the messenger on the L1, which verifies the signature and calls the mint.
 *
 * Anyone could do this. The server does it so that a lock arrives without anybody
 * having to run a relayer. The other direction, from the L1 back to C-Chain, needs the
 * signature of the L1's own validator, which the public aggregation service does not
 * reach, so returns are left to a relayer that does.
 */
export class BridgeRelayer {
  private readonly ctx: ChainContext;
  private readonly store: Store;
  private readonly assets: BridgedAsset[];
  private readonly aggregatorUrl: string;
  private readonly hubs = new Map<string, PublicClient>();
  private readonly log;
  private readonly loop: Loop;
  private busy = false;

  constructor(ctx: ChainContext, store: Store, assets: BridgedAsset[], aggregatorUrl: string, quiet = false) {
    this.ctx = ctx;
    this.store = store;
    this.assets = assets;
    this.aggregatorUrl = aggregatorUrl;
    this.log = logger("relayer", quiet);
    this.loop = new Loop(
      () => this.run(),
      (error) => this.log.error("pass failed", error),
    );
  }

  start(intervalMs: number): void {
    if (intervalMs > 0 && this.assets.length > 0 && this.ctx.wallet) this.loop.start(intervalMs);
  }

  stop(): Promise<void> {
    return this.loop.stop();
  }

  /** Deliveries made so far, newest first. */
  deliveries(): Delivery[] {
    return (JSON.parse(this.store.get("bridge-deliveries") ?? "[]") as Delivery[]).slice().reverse();
  }

  /** One pass over every hub: new locks since the last pass are carried to the L1. */
  async run(): Promise<Delivery[]> {
    if (this.busy) return [];
    this.busy = true;
    const made: Delivery[] = [];
    try {
      for (const asset of this.assets) {
        const hub = this.hubClient(asset);
        const head = await hub.getBlockNumber({ cacheTime: 0 });
        const key = `bridge-cursor:${asset.hub.toLowerCase()}`;
        let from = BigInt(this.store.get(key) ?? asset.hubDeployBlock);
        if (from === 0n) from = head;

        for (let chunk = 0; chunk < CHUNKS_PER_PASS && from <= head; chunk++) {
          const to = from + RANGE - 1n < head ? from + RANGE - 1n : head;
          const logs = await hub.getLogs({ address: asset.hub, event: hubAbi[0], fromBlock: from, toBlock: to });
          for (const log of logs) {
            const delivery = await this.deliver(asset, log.transactionHash, log.args.teleporterMessageId!);
            if (delivery) made.push(delivery);
          }
          // only moves past a range once everything in it has arrived
          from = to + 1n;
          this.store.set(key, from.toString());
        }
      }
    } finally {
      this.busy = false;
    }
    return made;
  }

  /** Carries the lock that a transaction on the hub's chain passed on. For a manual retry. */
  async deliverTransaction(hubTx: Hex): Promise<Delivery[]> {
    const made: Delivery[] = [];
    for (const asset of this.assets) {
      const receipt = await this.hubClient(asset).getTransactionReceipt({ hash: hubTx }).catch(() => null);
      if (!receipt) continue;
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== asset.hub.toLowerCase() || log.topics.length < 3) continue;
        const delivery = await this.deliver(asset, hubTx, log.topics[2] as Hex);
        if (delivery) made.push(delivery);
      }
    }
    return made;
  }

  private hubClient(asset: BridgedAsset): PublicClient {
    let client = this.hubs.get(asset.hubRpcUrl);
    if (!client) {
      client = createPublicClient({ transport: http(asset.hubRpcUrl, { retryCount: 6, retryDelay: 500 }) });
      this.hubs.set(asset.hubRpcUrl, client);
    }
    return client;
  }

  private async deliver(asset: BridgedAsset, hubTx: Hex, messageId: Hex): Promise<Delivery | null> {
    const wallet = this.ctx.wallet;
    if (!wallet) throw new Unavailable("No LIQUIDATOR_KEY: this server cannot deliver messages.");

    const arrived = await this.ctx.publicClient.readContract({
      address: TELEPORTER_MESSENGER,
      abi: messengerAbi,
      functionName: "messageReceived",
      args: [messageId],
    });
    if (arrived) return null;

    const receipt = await this.hubClient(asset).getTransactionReceipt({ hash: hubTx });
    const [unsigned] = unsignedMessages(receipt.logs);
    if (!unsigned) throw new Error(`Transaction ${hubTx} sent no Warp message`);
    const signed = await aggregateSignatures(this.aggregatorUrl, unsigned);

    const l1Tx = await this.ctx.serialize(() =>
      wallet.writeContract({
        address: TELEPORTER_MESSENGER,
        abi: messengerAbi,
        functionName: "receiveCrossChainMessage",
        args: [0, wallet.account.address],
        accessList: warpAccessList(signed),
        gas: DELIVERY_GAS,
      }),
    );
    const mined = await this.ctx.publicClient.waitForTransactionReceipt({ hash: l1Tx });
    if (mined.status !== "success") throw new Error(`Delivery ${l1Tx} of message ${messageId} reverted on the L1`);

    const delivery: Delivery = { symbol: asset.symbol, messageId, hubTx, l1Tx, at: Math.floor(Date.now() / 1000) };
    const all = JSON.parse(this.store.get("bridge-deliveries") ?? "[]") as Delivery[];
    all.push(delivery);
    this.store.set("bridge-deliveries", JSON.stringify(all.slice(-200)));
    this.log.info("delivered", { symbol: asset.symbol, messageId, l1Tx });
    return delivery;
  }
}
