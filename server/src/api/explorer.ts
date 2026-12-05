// A small read-only block explorer for the chain the server is connected to.
//
// A new L1 has no public explorer until an indexer picks it up. These pages read
// blocks, transactions and addresses straight from the RPC, so that an address or a
// transaction can be linked to and checked by anyone. The only thing taken from the
// server's own database is the list of protocol events, and each of them links to its
// transaction, which is read from the chain again.
import { carryRouterAbi, eventsAbi, marketEngineAbi, priceModuleAbi, registryAbi, swapPoolAbi, wusdcAbi } from "@carrywall/abi";
import { Router } from "express";
import { decodeEventLog, decodeFunctionData, erc20Abi, formatEther, getAddress, isAddress, isHash, type Abi, type Address } from "viem";

import type { ChainContext } from "../chain.ts";
import type { Config } from "../config.ts";
import type { EventRow, Store } from "../db.ts";
import { BadRequest, NotFound } from "../errors.ts";

export interface ExplorerDeps {
  ctx: ChainContext;
  config: Config;
  store: Store;
  /** Addresses of the server's own accounts, shown with a label. */
  accounts: Array<{ address: Address | null; label: string }>;
}

const LABELS: Record<string, string> = {
  wusdc: "WUSDC",
  liraToken: "mTRY rate token (MockYieldToken)",
  yenToken: "mJPY funding token (MockFundingToken)",
  registry: "Registry",
  priceModule: "PriceModule",
  rateModelUsd: "RateModel (USDC market)",
  rateModelJpy: "RateModel (yen market)",
  marketEngine: "MarketEngine",
  swapPool: "SwapPool",
  carryRouter: "CarryRouter",
  multicall3: "Multicall3",
  deployer: "Deployer",
};

const EVENT_ABI = [...eventsAbi, ...erc20Abi, ...wusdcAbi] as Abi;
const CALL_ABI = [...carryRouterAbi, ...marketEngineAbi, ...swapPoolAbi, ...priceModuleAbi, ...registryAbi, ...wusdcAbi, ...erc20Abi] as Abi;

const esc = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const json = (value: unknown) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1);
const time = (seconds: bigint | number) => new Date(Number(seconds) * 1000).toISOString().replace(".000Z", "Z");

export function explorerRouter(deps: ExplorerDeps): Router {
  const { ctx, config, store } = deps;
  const client = ctx.publicClient;
  const router = Router();

  const names = new Map<string, string>();
  for (const [key, value] of Object.entries(ctx.deployment)) {
    if (typeof value === "string" && isAddress(value) && LABELS[key]) names.set(value.toLowerCase(), LABELS[key]);
  }
  for (const account of deps.accounts) if (account.address) names.set(account.address.toLowerCase(), account.label);

  // Blocks and mined transactions do not change, so a judge who clicks around costs
  // the RPC one request per page and nothing after that.
  const kept = new Map<string, unknown>();
  async function keep<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (kept.has(key)) return kept.get(key) as T;
    const value = await load();
    if (kept.size >= 2_000) kept.delete(kept.keys().next().value!);
    kept.set(key, value);
    return value;
  }
  const blockOf = (number: bigint) => keep(`block:${number}`, () => client.getBlock({ blockNumber: number }));

  const addressLink = (a: string | null | undefined) => {
    if (!a) return "<i>none</i>";
    const label = names.get(a.toLowerCase());
    const shown = isAddress(a) ? getAddress(a) : a;
    return `<a href="/explorer/address/${esc(shown)}"><code>${esc(shown)}</code></a>${label ? ` <span class="tag">${esc(label)}</span>` : ""}`;
  };
  const txLink = (h: string, short = false) => `<a href="/explorer/tx/${esc(h)}"><code>${esc(short ? `${h.slice(0, 18)}…` : h)}</code></a>`;
  const blockLink = (n: bigint | number) => `<a href="/explorer/block/${n}">${n}</a>`;

  function page(title: string, body: string): string {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · chain ${config.chainId}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;color:#16181d;background:#f6f7f9}
header{background:#16181d;color:#fff;padding:14px 24px;display:flex;gap:20px;align-items:center;flex-wrap:wrap}
header a{color:#fff;text-decoration:none;font-weight:600}
header form{margin-left:auto;display:flex;gap:6px}
header input{width:min(420px,60vw);padding:6px 8px;border:0;border-radius:4px;font:inherit}
header button{padding:6px 12px;border:0;border-radius:4px;font:inherit;cursor:pointer}
main{max-width:1100px;margin:0 auto;padding:20px 24px 60px}
h1{font-size:20px;margin:8px 0 14px}h2{font-size:16px;margin:26px 0 8px}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #dfe2e8}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid #eceef2;vertical-align:top}
th{width:190px;font-weight:600;color:#4a5060;background:#fafbfc}
thead th{width:auto}
code,pre{font:13px ui-monospace,Menlo,monospace}pre{margin:0;white-space:pre-wrap;word-break:break-all}
a{color:#1a56c4}.tag{font-size:12px;background:#e8eefc;color:#1a3f8c;padding:1px 7px;border-radius:10px;white-space:nowrap}
.ok{color:#11754a;font-weight:600}.bad{color:#b3261e;font-weight:600}.note{color:#5b6170;font-size:13px}
.scroll{overflow-x:auto}
</style></head><body>
<header><a href="/explorer">Explorer · chain ${config.chainId}</a>
<form action="/explorer/search"><input name="q" placeholder="Transaction hash, address or block number" aria-label="Search"><button>Search</button></form></header>
<main>${body}
<p class="note">Read live from the chain's RPC by the project's server. Native token: USDC, 18 decimals.</p></main></body></html>`;
  }

  const rows = (pairs: Array<[string, string]>) => `<div class="scroll"><table>${pairs.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join("")}</table></div>`;

  function eventTable(events: EventRow[]): string {
    if (events.length === 0) return `<p class="note">No protocol events.</p>`;
    return `<div class="scroll"><table><thead><tr><th>Block</th><th>Time (UTC)</th><th>Event</th><th>Account</th><th>Transaction</th></tr></thead>${events
      .map((e) => `<tr><td>${blockLink(e.block)}</td><td>${time(e.timestamp)}</td><td>${esc(e.name)}</td><td>${e.account ? addressLink(e.account) : ""}</td><td>${txLink(e.txHash, true)}</td></tr>`)
      .join("")}</table></div>`;
  }

  router.get("/search", (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (isHash(q)) res.redirect(`/explorer/tx/${q}`);
    else if (isAddress(q)) res.redirect(`/explorer/address/${q}`);
    else if (/^\d+$/.test(q)) res.redirect(`/explorer/block/${q}`);
    else throw new BadRequest("Give a transaction hash, an address or a block number");
  });

  router.get("/", async (_req, res) => {
    const latest = await ctx.latestBlock();
    const contracts = [...names.entries()]
      .map(([a, label]) => `<tr><td>${esc(label)}</td><td><a href="/explorer/address/${getAddress(a)}"><code>${getAddress(a)}</code></a></td></tr>`)
      .join("");
    res.type("html").send(
      page(
        "Explorer",
        `<h1>Chain ${config.chainId}</h1>${rows([
          ["Latest block", `${blockLink(latest.number)} at ${time(latest.timestamp)}`],
          ["Protocol events indexed", String(store.eventCount())],
          ["RPC", `<code>${esc(config.rpcUrl)}</code>`],
        ])}
<h2>Contracts and accounts</h2><div class="scroll"><table><thead><tr><th>Name</th><th>Address</th></tr></thead>${contracts}</table></div>
<h2>Latest protocol events</h2>${eventTable(store.recentEvents(40))}`,
      ),
    );
  });

  router.get("/tx/:hash", async (req, res) => {
    const hash = req.params.hash;
    if (!isHash(hash)) throw new BadRequest("Not a transaction hash");
    const found = await keep(`tx:${hash.toLowerCase()}`, async () => {
      const [tx, receipt] = await Promise.all([client.getTransaction({ hash }).catch(() => null), client.getTransactionReceipt({ hash }).catch(() => null)]);
      if (!tx || !receipt) throw new NotFound("No such transaction on this chain");
      return { tx, receipt };
    });
    const { tx, receipt } = found;
    const block = await blockOf(receipt.blockNumber);

    let call = tx.input === "0x" ? "plain transfer" : `selector ${tx.input.slice(0, 10)}`;
    if (!tx.to) call = "contract creation";
    else if (tx.input !== "0x") {
      try {
        call = `${decodeFunctionData({ abi: CALL_ABI, data: tx.input }).functionName}()`;
      } catch {
        // not one of the project's functions, the selector stays
      }
    }

    const logs = receipt.logs
      .map((log) => {
        let name = "unknown event";
        let args: unknown = { topics: log.topics, data: log.data };
        try {
          const decoded = decodeEventLog({ abi: EVENT_ABI, topics: log.topics, data: log.data });
          name = decoded.eventName ?? name;
          args = decoded.args ?? {};
        } catch {
          // an event this project does not define, shown raw
        }
        return `<tr><td>${log.logIndex}</td><td>${esc(name)}</td><td>${addressLink(log.address)}</td><td><pre>${esc(json(args))}</pre></td></tr>`;
      })
      .join("");

    res.type("html").send(
      page(
        `Transaction ${hash.slice(0, 12)}…`,
        `<h1>Transaction</h1>${rows([
          ["Hash", `<code>${esc(tx.hash)}</code>`],
          ["Status", receipt.status === "success" ? `<span class="ok">Success</span>` : `<span class="bad">Reverted</span>`],
          ["Block", `${blockLink(receipt.blockNumber)} at ${time(block.timestamp)}`],
          ["From", addressLink(tx.from)],
          ["To", tx.to ? addressLink(tx.to) : "<i>contract creation</i>"],
          ...(receipt.contractAddress ? ([["Contract created", addressLink(receipt.contractAddress)]] as Array<[string, string]>) : []),
          ["Call", esc(call)],
          ["Value", `${esc(formatEther(tx.value))} USDC`],
          ["Gas used", `${receipt.gasUsed} of ${tx.gas}`],
          ["Fee", `${esc(formatEther(receipt.gasUsed * receipt.effectiveGasPrice))} USDC`],
          ["Nonce", String(tx.nonce)],
        ])}
<h2>Events (${receipt.logs.length})</h2>${
          logs ? `<div class="scroll"><table><thead><tr><th>#</th><th>Event</th><th>Emitted by</th><th>Arguments</th></tr></thead>${logs}</table></div>` : `<p class="note">No events.</p>`
        }`,
      ),
    );
  });

  router.get("/address/:address", async (req, res) => {
    const address = req.params.address;
    if (!isAddress(address)) throw new BadRequest("Not an address");
    const [balance, code, nonce] = await Promise.all([client.getBalance({ address }), client.getCode({ address }), client.getTransactionCount({ address })]);
    const size = code && code !== "0x" ? (code.length - 2) / 2 : 0;
    const token = ctx.tokens.get(address.toLowerCase());
    res.type("html").send(
      page(
        `Address ${address.slice(0, 10)}…`,
        `<h1>${size > 0 ? "Contract" : "Account"}</h1>${rows([
          ["Address", `<code>${esc(getAddress(address))}</code>`],
          ...(names.has(address.toLowerCase()) ? ([["Name", esc(names.get(address.toLowerCase()))]] as Array<[string, string]>) : []),
          ...(token ? ([["Token", `${esc(token.symbol)} · ${esc(token.name)}`]] as Array<[string, string]>) : []),
          ["Code", size > 0 ? `${size} bytes of contract code` : "none, an externally owned account"],
          ["Native balance", `${esc(formatEther(balance))} USDC`],
          ["Transactions sent", String(nonce)],
        ])}
<h2>Protocol events of this account</h2>${eventTable(store.eventsOf(address.toLowerCase(), 50))}`,
      ),
    );
  });

  router.get("/block/:number", async (req, res) => {
    if (!/^\d+$/.test(req.params.number)) throw new BadRequest("Not a block number");
    const number = BigInt(req.params.number);
    const block = await keep(`full:${number}`, () => client.getBlock({ blockNumber: number, includeTransactions: true })).catch(() => {
      throw new NotFound("No such block on this chain");
    });
    const txs = block.transactions
      .map((t) => `<tr><td>${txLink(t.hash, true)}</td><td>${addressLink(t.from)}</td><td>${t.to ? addressLink(t.to) : "<i>contract creation</i>"}</td></tr>`)
      .join("");
    res.type("html").send(
      page(
        `Block ${number}`,
        `<h1>Block ${number}</h1>${rows([
          ["Hash", `<code>${esc(block.hash)}</code>`],
          ["Time (UTC)", time(block.timestamp)],
          ["Parent", number > 0n ? blockLink(number - 1n) : "genesis"],
          ["Gas used", `${block.gasUsed} of ${block.gasLimit}`],
          ["Transactions", String(block.transactions.length)],
        ])}
<h2>Transactions</h2>${txs ? `<div class="scroll"><table><thead><tr><th>Hash</th><th>From</th><th>To</th></tr></thead>${txs}</table></div>` : `<p class="note">An empty block.</p>`}`,
      ),
    );
  });

  return router;
}
