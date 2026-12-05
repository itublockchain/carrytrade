# web

The carrytrade.fi interface: landing page (`/`), app (`/carry`, `/markets`, `/positions`, `/lend`, `/index`, `/bridge`, `/demo`) and docs (`/docs`). Vite, React 19, TypeScript, Tailwind 4, motion, TanStack Query, wagmi and viem. All amounts are 1e18 `bigint`, all on-chain math comes from `@carrywall/math`, all addresses and ABIs from `@carrywall/abi`.

```sh
pnpm install
pnpm --filter @carrywall/web dev      # http://localhost:5190
pnpm --filter @carrywall/web build    # typecheck + production build
```

## Two editions, one codebase

The interface never hardcodes a chain. It reads three environment variables at start and takes everything else from the server's API and `packages/abi/addresses/<chainId>.json`.

| Variable | Default | What it is |
| --- | --- | --- |
| `VITE_API_URL` | `https://api.carrytrade.fi` | The server (`server/`): markets, prices, positions, signed price packets |
| `VITE_CHAIN_ID` | `818718` | Picks the deployment from `@carrywall/abi` |
| `VITE_RPC_URL` | `${VITE_API_URL}/rpc` | JSON-RPC the wallet and the reads use |
| `VITE_WALLETCONNECT_PROJECT_ID` | empty | Reown Cloud project id. Empty hides the phone wallet option |

**Testnet edition.** The defaults. It shows whatever is deployed on the Carrywall L1 and served by `api.carrytrade.fi`.

**Local edition (a fork, your own tokens, the product as it is meant to be).** Run a chain, deploy, seed and start the server, then point the interface at it:

```sh
# 1. chain: a clean anvil, or a fork of the L1
anvil --balance 1000000
#   anvil --fork-url https://api.carrytrade.fi/rpc --chain-id 31337   (a fork keeps the L1's state)

# 2. contracts (anvil's first key is the deployer)
cd contracts
K=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
PRICE_SIGNER=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key $K
SEED_LIQUIDATOR=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC forge script script/Seed.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key $K

# 3. server, with server/.env from docs/TEKNIK_NOTLAR.md ("Yerelde çalıştırma")
pnpm server

# 4. the interface against it
cd web
VITE_API_URL=http://127.0.0.1:8787 VITE_CHAIN_ID=31337 VITE_RPC_URL=http://127.0.0.1:8545 pnpm dev
```

Vite refuses a second dev server in the same project, so stop the one on the live config first, or run the local one from a `vite build` with the same variables.

### Adding a rate token or a funding currency

Nothing in the app lists markets by hand. A new market on chain appears in the carry builder, the markets table, lending and positions once the server indexes it. The builder puts the currencies the chain lists first and the plan's remaining ones after them as "planned".

What the interface does need is the currency's place on the map and its words, in `src/lib/currencies.ts`:

```ts
TRY: { code: "TRY", name: "Turkish lira", city: "Istanbul", location: [41.01, 28.98], refRate: 0.37, side: "yield", token: "wiTRY", issuer: "Brix", status: "live", ... }
```

`currency` comes from the token's identity card in `Registry` (a `bytes3`, for example `TRY`, `EUR`). A code that is not in `CURRENCIES` is skipped by the globe and the builder, so add it there first. The same code can be a yield on one market and a funding unit on another (for example an Aave EURS rate token as collateral and EURC as a loan); `side` there only decides where the landing page draws it.

For a new chain id, deploy, then `pnpm abi` from the repo root writes `packages/abi/addresses/<chainId>.json` and the generated deployments the app reads.

### What is illustration and what is data

| Where | Source |
| --- | --- |
| Rates, prices, totals, positions, history, health factors | The API and the chain, live |
| Net carry, break-even, liquidation, previews | `@carrywall/math`, checked on chain with `CarryRouter.previewOpen` |
| Landing hero pairs (`PAIRS` in `src/landing/Hero.tsx`), the arcs of the rate map (`LIVE_ARCS` in `src/landing/Sections.tsx`), the flow scene's numbers after its fifth step | Illustration. Live rates are used where a market exists, the plan's reference rates otherwise |
| Carry Index page | The plan's basket. `IndexVault` is not deployed |
| Bridge page | The path, plus every bridged token and lock from `GET /bridge` (waEURS is live) |

## How a transaction is sent (`src/lib/tx.ts`)

1. `GET /price` for a fresh signed packet, right before building the call. Never cache it.
2. `MarketEngine.setOperator(router, true)` once per address.
3. Simulate, take the result as the floor with 0.5% slippage (`minCollateralOut`, `minUsdcOut`).
4. Gas estimate × 1.5 + 100k, because the L1 makes blocks on demand.
5. Errors decode against `errorsAbi` and become one sentence in `explain()`.

Lending wraps native USDC into WUSDC first and unwraps it on the way out.

### Checking the flow without a browser wallet

With the local edition running, open http://localhost:5190 and run this in the console. It uses anvil's sixth key, a public test key:

```js
const V = "/@fs" + "<repo>/node_modules/.pnpm/viem@<version>/node_modules/viem/_esm/";
const { privateKeyToAccount } = await import(V + "accounts/index.js");
const viem = await import("/node_modules/.vite/deps/viem.js");
const { chain, RPC_URL } = await import("/src/lib/config.ts");
const tx = await import("/src/lib/tx.ts"), { api } = await import("/src/lib/api.ts"), carry = await import("/src/lib/carry.ts");
const wallet = viem.createWalletClient({ account: privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba"), chain, transport: viem.http(RPC_URL) });
const m = (await api.markets())[0];
await tx.approveRouter(wallet);
const n = carry.carryNumbers({ market: m, equity: 1000n * 10n ** 18n, leverage: 2 });
await tx.openPosition(wallet, m, 1000n * 10n ** 18n, n.borrowAmount);   // then closePosition, supply, withdraw
```

On 5 Dec 2026 this ran end to end on a local anvil: open on both markets (collateral out equal to the preview), close half, close all, supply and withdraw, and a liquidation by the server after `POST /admin/fx` moved TRY from 48 to 70.

## Map of the code

| Path | What |
| --- | --- |
| `src/lib/config.ts` | Environment, chain definition, explorer links |
| `src/lib/api.ts` | Typed API client, decimal strings become `bigint` |
| `src/lib/queries.ts` | TanStack Query hooks: markets, tokens, positions, history, pools, operator, balance |
| `src/lib/carry.ts` | Builder numbers from `@carrywall/math` |
| `src/lib/tx.ts` | Every write and the error sentences |
| `src/lib/wagmi.ts` | wagmi config (EIP-6963 wallets, WalletConnect when configured) and a batched public client |
| `src/lib/currencies.ts` | Words and map positions of every currency |
| `src/components/` | Shell (sidebar), Globe (cobe), ConnectModal, CarryBlocks, ui primitives |
| `src/landing/` | The landing page, scroll scenes in `scroll.tsx` |
| `src/app/` | App pages |
| `src/docs/` | MDX docs, `node src/docs/gen-search.mjs` after editing a page |

Design rules the team keeps: one accent blue, numbers in Geist Mono, no status dots, no pills or badges, no small uppercase labels above headings, no em or en dashes in copy, everything in English, mobile first.
