import {
  carrywallChain,
  getDeployment,
  marketEngineAbi,
  mockTokenAbi,
  priceModuleAbi,
  rateModelAbi,
  registryAbi,
  swapPoolAbi,
  type Deployment,
} from "@carrywall/abi";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  hexToString,
  http,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import type { Config } from "./config.ts";

export interface TokenInfo {
  address: Address;
  symbol: string;
  name: string;
  /** "TRY", "JPY", "USD" */
  currency: string;
  isFunding: boolean;
  /** 0x00..00 when the token has no fund value feed. */
  navFeedId: Hex;
  /** 0x00..00 when the token is a dollar token. */
  fxFeedId: Hex;
}

export interface Curve {
  base: bigint;
  slope1: bigint;
  kink: bigint;
  slope2: bigint;
}

export interface ChainContext {
  chain: Chain;
  deployment: Deployment;
  publicClient: PublicClient<Transport, Chain>;
  /** Present when LIQUIDATOR_KEY is set. Sends liquidations and price pushes. */
  wallet: WalletClient<Transport, Chain, Account> | null;
  tokens: Map<string, TokenInfo>;
  token(address: string): TokenInfo;
  curve(rateModel: Address): Promise<Curve>;
  /**
   * Number and timestamp of the latest block. A copy younger than `maxAgeMs` is reused,
   * so many readers cost one request. The indexer asks with 0 and keeps the copy warm.
   */
  latestBlock(maxAgeMs?: number): Promise<{ number: bigint; timestamp: bigint }>;
  /** Timestamp of the latest block, at most `chainTimeTtlMs` old. */
  chainTime(): Promise<bigint>;
  /** Runs transactions of the server wallet one after the other, so nonces never collide. */
  serialize<T>(task: () => Promise<T>): Promise<T>;
}

export const ZERO_FEED = `0x${"00".repeat(32)}` as Hex;

export async function connect(config: Config): Promise<ChainContext> {
  const deployment = getDeployment(config.chainId);
  const chain = defineChain(
    carrywallChain({ id: config.chainId, rpcUrl: config.rpcUrl, multicall3: deployment.multicall3 }),
  );
  // Hosted testnet RPCs answer bursts of parallel requests with 429. Calls made in the
  // same tick travel as one JSON-RPC batch, and a refused request is retried with a
  // growing pause.
  const transport = http(config.rpcUrl, { batch: { wait: 20, batchSize: 50 }, retryCount: 8, retryDelay: 400 });
  const publicClient = createPublicClient({ chain, transport });

  const remoteId = await publicClient.getChainId();
  if (remoteId !== config.chainId) {
    throw new Error(`RPC_URL answers for chain ${remoteId}, CHAIN_ID is ${config.chainId}`);
  }

  const wallet = config.liquidatorKey
    ? createWalletClient({ account: privateKeyToAccount(config.liquidatorKey), chain, transport })
    : null;

  // Every token of the Registry with its card and its feeds, read once at start.
  const addresses = await publicClient.readContract({
    address: deployment.registry,
    abi: registryAbi,
    functionName: "all",
  });
  const tokens = new Map<string, TokenInfo>();
  for (const address of addresses) {
    const [asset, feeds, symbol, name] = await Promise.all([
      publicClient.readContract({ address: deployment.registry, abi: registryAbi, functionName: "assets", args: [address] }),
      publicClient.readContract({ address: deployment.priceModule, abi: priceModuleAbi, functionName: "feeds", args: [address] }),
      publicClient.readContract({ address, abi: mockTokenAbi, functionName: "symbol" }),
      publicClient.readContract({ address, abi: mockTokenAbi, functionName: "name" }),
    ]);
    tokens.set(address.toLowerCase(), {
      address,
      symbol,
      name,
      currency: hexToString(asset.currency, { size: 3 }),
      isFunding: asset.isFunding,
      navFeedId: feeds.navFeedId,
      fxFeedId: feeds.fxFeedId,
    });
  }

  const curves = new Map<string, Curve>();
  let latest: { at: number; number: bigint; timestamp: bigint } | null = null;
  let latestRequest: Promise<{ number: bigint; timestamp: bigint }> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  async function latestBlock(maxAgeMs: number = config.chainTimeTtlMs): Promise<{ number: bigint; timestamp: bigint }> {
    if (latest && maxAgeMs > 0 && Date.now() - latest.at <= maxAgeMs) return latest;
    // readers that arrive while a request is in flight share it
    latestRequest ??= publicClient
      .getBlock({ blockTag: "latest" })
      .then((block) => {
        latest = { at: Date.now(), number: block.number, timestamp: block.timestamp };
        return latest;
      })
      .finally(() => {
        latestRequest = null;
      });
    return latestRequest;
  }

  return {
    chain,
    deployment,
    publicClient,
    wallet,
    tokens,
    token(address) {
      const info = tokens.get(address.toLowerCase());
      if (!info) throw new Error(`Token ${address} is not in the Registry`);
      return info;
    },
    async curve(rateModel) {
      const cached = curves.get(rateModel.toLowerCase());
      if (cached) return cached;
      const curve = await publicClient.readContract({ address: rateModel, abi: rateModelAbi, functionName: "curve" });
      const value = { base: curve.base, slope1: curve.slope1, kink: curve.kink, slope2: curve.slope2 };
      curves.set(rateModel.toLowerCase(), value);
      return value;
    },
    latestBlock,
    async chainTime() {
      return (await latestBlock()).timestamp;
    },
    serialize(task) {
      const next = queue.then(task, task);
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

export const abis = { marketEngineAbi, priceModuleAbi, registryAbi, swapPoolAbi, rateModelAbi, mockTokenAbi };
