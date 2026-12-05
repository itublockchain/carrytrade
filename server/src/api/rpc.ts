// A JSON-RPC door in front of the chain's node.
//
// The managed node answers bursts of requests with HTTP 429, and a wallet, an interface
// and a script that checks deployments all talk in bursts. This endpoint takes their
// calls, gathers them into one batch every few milliseconds, sends one batch at a time
// and repeats a batch the node refused. Answers that can never change (a mined
// transaction, a numbered block, deployed code) are kept in memory. Reads of the
// current state are kept for a second, which is enough to absorb identical calls that
// arrive together.
//
// Nothing is signed, altered or filtered by content here. A transaction goes to the
// node as the wallet signed it.
import express, { Router } from "express";

import type { Config } from "../config.ts";
import { logger } from "../log.ts";

const log = logger("rpc");

type Reply = { result: unknown } | { error: { code: number; message: string; data?: unknown } };

interface Pending {
  method: string;
  params: unknown[];
  resolve: (reply: Reply) => void;
}

const FOREVER = Number.POSITIVE_INFINITY;
const BATCH_WAIT_MS = 15;
const BATCH_SIZE = 40;
const MAX_CALLS = 100;
const ATTEMPTS = 8;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isQuantity = (value: unknown) => typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value);

/** How long an answer may be reused, in milliseconds. 0 means never. */
function lifetime(method: string, params: unknown[]): number {
  switch (method) {
    case "eth_getTransactionReceipt":
    case "eth_getTransactionByHash":
    case "eth_getBlockByHash":
    case "eth_getCode":
      return FOREVER;
    case "eth_getBlockByNumber":
      return isQuantity(params[0]) ? FOREVER : 1_000;
    case "eth_chainId":
    case "net_version":
      // short on purpose: this is what tells a caller that the node is alive
      return 30_000;
    case "eth_blockNumber":
    case "eth_gasPrice":
    case "eth_maxPriorityFeePerGas":
    case "eth_feeHistory":
    case "eth_call":
    case "eth_getBalance":
    case "eth_getStorageAt":
    case "eth_getLogs":
      return 1_000;
    default:
      return 0;
  }
}

/** Only final answers are kept for good: a transaction not mined yet may still change. */
function isFinal(method: string, result: unknown): boolean {
  if (result === null || result === undefined) return false;
  if (method === "eth_getCode") return result !== "0x";
  if (method === "eth_getTransactionReceipt" || method === "eth_getTransactionByHash") {
    return (result as { blockNumber?: unknown }).blockNumber != null;
  }
  return true;
}

export function rpcRouter(config: Config): Router {
  const router = Router();
  const kept = new Map<string, { reply: Reply; until: number }>();
  const inFlight = new Map<string, Promise<Reply>>();
  let queue: Pending[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let line: Promise<void> = Promise.resolve();

  async function send(items: Pending[]): Promise<void> {
    const body = JSON.stringify(items.map((p, id) => ({ jsonrpc: "2.0", id, method: p.method, params: p.params })));
    let problem = "no answer";
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      try {
        const response = await fetch(config.rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 429 || response.status >= 500) {
          problem = `HTTP ${response.status}`;
        } else {
          const replies = (await response.json()) as unknown;
          const list = Array.isArray(replies) ? replies : [];
          const byId = new Map<unknown, { result?: unknown; error?: { code: number; message: string; data?: unknown } }>();
          for (const r of list) byId.set((r as { id: unknown }).id, r as never);
          if (byId.size === items.length) {
            items.forEach((p, id) => {
              const r = byId.get(id)!;
              p.resolve(r.error ? { error: r.error } : { result: r.result ?? null });
            });
            return;
          }
          problem = "an incomplete batch";
        }
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      await sleep(Math.min(250 * 2 ** attempt, 2_500));
    }
    log.error("the node did not answer a batch", new Error(problem));
    for (const p of items) p.resolve({ error: { code: -32000, message: `The chain's node did not answer (${problem})` } });
  }

  function flush(): void {
    timer = null;
    const items = queue.slice(0, BATCH_SIZE);
    queue = queue.slice(BATCH_SIZE);
    if (queue.length > 0) timer = setTimeout(flush, BATCH_WAIT_MS);
    if (items.length > 0) line = line.then(() => send(items));
  }

  function upstream(method: string, params: unknown[]): Promise<Reply> {
    return new Promise((resolve) => {
      queue.push({ method, params, resolve });
      timer ??= setTimeout(flush, BATCH_WAIT_MS);
    });
  }

  async function answer(call: unknown): Promise<object> {
    const { id = null, method, params } = (call ?? {}) as { id?: unknown; method?: unknown; params?: unknown };
    const wrap = (reply: Reply) => ({ jsonrpc: "2.0", id, ...reply });
    if (typeof method !== "string") return wrap({ error: { code: -32600, message: "Not a JSON-RPC request" } });
    if (!/^(eth|net|web3)_[A-Za-z]+$/.test(method)) return wrap({ error: { code: -32601, message: `Method ${method} is not available here` } });
    const args = Array.isArray(params) ? params : [];

    const life = lifetime(method, args);
    if (life === 0) return wrap(await upstream(method, args));

    const key = `${method}:${JSON.stringify(args)}`;
    const hit = kept.get(key);
    if (hit && hit.until > Date.now()) return wrap(hit.reply);

    let pending = inFlight.get(key);
    if (!pending) {
      pending = upstream(method, args).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    const reply = await pending;
    if ("result" in reply) {
      const until = life === FOREVER ? (isFinal(method, reply.result) ? FOREVER : 0) : Date.now() + life;
      if (until > 0) {
        if (kept.size >= 5_000) kept.delete(kept.keys().next().value!);
        kept.set(key, { reply, until });
      }
    }
    return wrap(reply);
  }

  router.get("/", (_req, res) => {
    res.json({ ok: true, chainId: config.chainId, note: "JSON-RPC endpoint of the chain. Send POST requests here." });
  });

  router.post("/", express.json({ limit: "1mb" }), async (req, res) => {
    const body = req.body as unknown;
    const calls = Array.isArray(body) ? body : [body];
    if (calls.length === 0 || calls.length > MAX_CALLS) {
      res.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Send between 1 and ${MAX_CALLS} calls in one request` } });
      return;
    }
    const replies = await Promise.all(calls.map(answer));
    res.json(Array.isArray(body) ? replies : replies[0]);
  });

  return router;
}
