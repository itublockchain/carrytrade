// Every write the interface sends. Each one asks the server for a fresh price packet
// right before it is built, simulates first, and adds gas headroom: the L1 makes blocks
// on demand, so estimates run at the time of the last block and come out low.
import { carryRouterAbi, errorsAbi, marketEngineAbi, mockTokenAbi, wusdcAbi } from "@carrywall/abi";
import { maxUint256, BaseError, ContractFunctionRevertedError, decodeErrorResult, type Address, type Hex, type WalletClient } from "viem";

import { api, type Market } from "./api";
import { chain, deployment, SLIPPAGE_PER_MILLE } from "./config";
import { publicClient } from "./wagmi";

const headroom = (gas: bigint) => (gas * 3n) / 2n + 100_000n;
const deadline = () => Math.floor(Date.now() / 1000) + 900;

const MESSAGES: Record<string, string> = {
  StalePrice: "The price could not be refreshed. Try again in a few seconds.",
  Unhealthy: "This leverage is above what the market's loan-to-value allows right now.",
  Healthy: "The position is healthy and cannot be liquidated.",
  Slippage: "The price moved past the 0.5% slippage limit. Try again.",
  Expired: "The transaction waited too long and expired. Try again.",
  InsufficientLiquidity: "The pool does not have enough liquidity for this size.",
  BorrowCapExceeded: "This would go past the market's borrow cap.",
  MarketPaused: "The market is paused. Repaying and adding collateral still work.",
  PoolPaused: "The swap pool is paused.",
  NotAllowed: "This address is not on the market's access list.",
  JumpTooLarge: "The price moved more than the jump limit in one update. Wait for the next update.",
  NotAuthorized: "The router is not yet allowed to act for this address.",
  ZeroAmount: "Enter an amount.",
  AssetPaused: "This token is paused.",
  FutureUpdate: "The price packet is ahead of the chain's clock. Try again in a moment.",
};

/** A sentence a person can read, from whatever a wallet or the chain threw. */
export function explain(error: unknown): string {
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    let name = reverted?.data?.errorName;
    const raw = (reverted as unknown as { raw?: Hex } | null)?.raw;
    if (!name && raw) {
      try {
        name = decodeErrorResult({ abi: errorsAbi, data: raw }).errorName;
      } catch {
        /* unknown selector */
      }
    }
    if (name && MESSAGES[name]) return MESSAGES[name]!;
    if (name) return `The contract refused: ${name}.`;
    if (/user rejected|denied|rejected the request/i.test(error.message)) return "You rejected the request in your wallet.";
    if (/not been authorized|unauthorized|4100/i.test(error.message)) return "Your wallet is locked or no longer connected to this site. Unlock it and connect again.";
    if (/insufficient funds/i.test(error.message)) return "Not enough USDC for this amount plus gas.";
    return error.shortMessage || error.message;
  }
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

type Wallet = WalletClient & { account: { address: Address } };

interface Call {
  address: Address;
  abi: readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

async function send(wallet: Wallet, call: Call): Promise<Hex> {
  const account = wallet.account.address;
  const { request } = await publicClient.simulateContract({ ...call, account } as never);
  const gas = headroom(await publicClient.estimateContractGas({ ...call, account } as never));
  const hash = await wallet.writeContract({ ...(request as object), gas, chain, account } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: 800, timeout: 90_000 });
  if (receipt.status !== "success") throw new Error("The transaction was mined but reverted.");
  return hash;
}

export async function approveRouter(wallet: Wallet): Promise<Hex> {
  return send(wallet, {
    address: deployment.marketEngine,
    abi: marketEngineAbi,
    functionName: "setOperator",
    args: [deployment.carryRouter, true],
  });
}

export async function openPosition(wallet: Wallet, market: Market, equity: bigint, borrowAmount: bigint): Promise<{ hash: Hex; collateralOut: bigint }> {
  const packet = await api.price([market.collateral.address, market.debt.address]);
  const params = {
    marketId: market.id,
    borrowAmount,
    minCollateralOut: 0n,
    deadline: deadline(),
    priceUpdate: packet.payload,
  };
  // the router's own preview at the fresh price, then the slippage floor
  const sim = await publicClient.simulateContract({
    address: deployment.carryRouter,
    abi: carryRouterAbi,
    functionName: "open",
    args: [params],
    value: equity,
    account: wallet.account.address,
  });
  params.minCollateralOut = (sim.result * (1000n - SLIPPAGE_PER_MILLE)) / 1000n;
  const hash = await send(wallet, { address: deployment.carryRouter, abi: carryRouterAbi, functionName: "open", args: [params], value: equity });
  return { hash, collateralOut: sim.result };
}

/** Closes all of a position, or a share of it (0..1). */
export async function closePosition(wallet: Wallet, market: Market, share = 1, position?: { borrowShares: bigint; collateral: bigint }): Promise<{ hash: Hex; usdcOut: bigint }> {
  const packet = await api.price([market.collateral.address, market.debt.address]);
  const full = share >= 0.999 || !position;
  const part = BigInt(Math.round(share * 10_000));
  const params = {
    marketId: market.id,
    repayShares: full ? maxUint256 : (position!.borrowShares * part) / 10_000n,
    collateralIn: full ? maxUint256 : (position!.collateral * part) / 10_000n,
    minUsdcOut: 0n,
    deadline: deadline(),
    priceUpdate: packet.payload,
  };
  const sim = await publicClient.simulateContract({
    address: deployment.carryRouter,
    abi: carryRouterAbi,
    functionName: "close",
    args: [params],
    account: wallet.account.address,
  });
  params.minUsdcOut = (sim.result * (1000n - SLIPPAGE_PER_MILLE)) / 1000n;
  const hash = await send(wallet, { address: deployment.carryRouter, abi: carryRouterAbi, functionName: "close", args: [params] });
  return { hash, usdcOut: sim.result };
}

/** Lending: native USDC is wrapped first, then approved and supplied. Steps report progress. */
export async function supply(wallet: Wallet, market: Market, assets: bigint, onStep?: (label: string) => void): Promise<Hex> {
  const me = wallet.account.address;
  const token = market.debt.address;
  const isUsdc = token.toLowerCase() === deployment.wusdc.toLowerCase();
  if (isUsdc) {
    const wrapped = await publicClient.readContract({ address: token, abi: wusdcAbi, functionName: "balanceOf", args: [me] });
    if (wrapped < assets) {
      onStep?.("Wrapping USDC");
      await send(wallet, { address: token, abi: wusdcAbi, functionName: "deposit", args: [], value: assets - wrapped });
    }
  }
  const allowance = await publicClient.readContract({ address: token, abi: mockTokenAbi, functionName: "allowance", args: [me, deployment.marketEngine] });
  if (allowance < assets) {
    onStep?.("Approving");
    await send(wallet, { address: token, abi: mockTokenAbi, functionName: "approve", args: [deployment.marketEngine, maxUint256] });
  }
  onStep?.("Supplying");
  return send(wallet, { address: deployment.marketEngine, abi: marketEngineAbi, functionName: "supply", args: [market.id, assets, me] });
}

/** Withdraws supply shares; in the dollar market the WUSDC is unwrapped back to native USDC. */
export async function withdraw(wallet: Wallet, market: Market, shares: bigint, onStep?: (label: string) => void): Promise<Hex> {
  const me = wallet.account.address;
  const token = market.debt.address;
  const isUsdc = token.toLowerCase() === deployment.wusdc.toLowerCase();
  const before = isUsdc ? await publicClient.readContract({ address: token, abi: wusdcAbi, functionName: "balanceOf", args: [me] }) : 0n;
  onStep?.("Withdrawing");
  const hash = await send(wallet, { address: deployment.marketEngine, abi: marketEngineAbi, functionName: "withdraw", args: [market.id, shares, me, me] });
  if (isUsdc) {
    const after = await publicClient.readContract({ address: token, abi: wusdcAbi, functionName: "balanceOf", args: [me] });
    if (after > before) {
      onStep?.("Unwrapping to USDC");
      await send(wallet, { address: token, abi: wusdcAbi, functionName: "withdraw", args: [after - before] });
    }
  }
  return hash;
}

export async function tokenBalance(token: Address, owner: Address): Promise<bigint> {
  return publicClient.readContract({ address: token, abi: mockTokenAbi, functionName: "balanceOf", args: [owner] });
}
