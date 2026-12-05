# carrytrade.fi

**A carry trade exchange on its own Avalanche L1: hold a token that earns one currency's interest rate, borrow another currency against it, and open the whole leveraged position in one transaction.**

Working name in the code and on chain: Carrywall. The L1 was created under that name before the project was renamed.

---

## 1. At a glance

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Challenge / track** | Lending & Yield, Trading & Liquidity, DeFi Infrastructure & Risk |
| **Short description** | On chain, a carry trade today means one pair: lira yield against a dollar loan, looped by hand. carrytrade.fi lists rate tokens of several currencies in isolated lending markets, lets the user pick the funding currency (dollar or yen), shows net carry, break-even exchange rate and liquidation price before signing, and opens or closes the position in one transaction. It runs on its own Avalanche L1 where gas is paid in USDC. |
| **Repository** | https://github.com/itublockchain/carrytrade |
| **Live demo** | https://carrytrade.fi (the interface; its server is https://api.carrytrade.fi) |
| **Demo video** | TODO: not recorded yet |
| **Pitch deck** | N/A |
| **Network** | Own Avalanche L1 on Fuji: Carrywall, chain ID 818718 |
| **L1 bonus claimed** | Yes, see [section 3.3](#33-own-avalanche-l1) |
| **Tech stack** | Solidity 0.8.28, Foundry, OpenZeppelin, TypeScript on Node 26, viem, Express, SQLite, Docker |
| **Team** | See [Team](#14-team) |
| **Status** | Working end to end on the L1: interface, contracts, server, the full flow (open, price move, liquidation, close) and a rate token bridged in from Ethereum Sepolia. The lira and yen tokens and their prices are mocked ([section 13](#13-what-works-what-does-not)). |

## 2. Event partner technologies

**Partner(s) of this event:** Avalanche (main). DT Cloud and Boundless (supporters).

**Did you use the partner's products?** Yes: an Avalanche L1 created with Builder Console, its precompiles and its managed testnet node. DT Cloud and Boundless were not used.

**What Avalanche does in this product:** The product is its own chain. USDC is the L1's native token, so a position is funded and its gas is paid in the same unit, and the user never needs a second asset. Contract deployment is restricted at chain level with the Contract Deployer Allow List precompile.

**What you would lose on another EVM chain:**

- Gas in USDC. On a shared chain every user first has to get the chain's gas token.
- Chain-level control over who may deploy. The design admits token issuers through this list. Today only the team's deployer is on it.
- Planned, not built: issuers as validators of the chain, and USDC arriving from C-Chain over ICM without a third-party bridge.

| Partner | Product | What it does in your project | How central is it? |
|---|---|---|---|
| Avalanche | Own L1 (Subnet-EVM), created with Builder Console | The chain every contract and every demo transaction runs on | Core |
| Avalanche | Native Minter precompile | USDC is the native token. `WUSDC` wraps it for the lending markets and pools | Core |
| Avalanche | Contract Deployer Allow List precompile | Only listed addresses can deploy contracts. Checked on chain: the deployer has the admin role, other accounts have none | Supporting |
| Avalanche | Builder Console managed testnet node | Validator and RPC of the L1 | Supporting |
| Avalanche | Fuji C-Chain | Where CCIP and ICM meet: `HubRelay` is deployed and verified there | Core for the cross-chain token |
| Avalanche | ICM (Warp and TeleporterMessenger) | The way a rate token from another chain enters the L1. `HubRelay` on C-Chain hands a lock to the messenger, `L1Portal` on the L1 receives it and mints. The project's server carries the Warp message with the primary network's aggregate signature. See section 3.4 for what is live | Core for the cross-chain token |
| Chainlink | CCIP, EUR / USD data feed | CCIP carries the lock from Ethereum Sepolia to C-Chain, where ICM takes over. The euro's dollar rate is read from Chainlink's feed on Sepolia | Core for the cross-chain token |
| Aave | Aave V3 on Ethereum Sepolia | Where the bridged token's yield comes from: its EURS market, about 2.3% a year | Core for the cross-chain token |
| DT Cloud, Boundless | N/A | Not used | N/A |

**Bonus tasks attempted:** L1 bonus (details in section 3.3).

## 3. Onchain deployments

All contracts are on the project's L1, chain ID 818718. They were deployed on 5 Dec 2026 with `contracts/script/Deploy.s.sol`. The broadcast record with every transaction and receipt is in `contracts/broadcast/Deploy.s.sol/818718/run-latest.json`.

The L1 is not indexed by a public explorer. The explorer links below go to a small read-only explorer that the project's server serves. It reads blocks, transactions and addresses straight from the L1's RPC (`server/src/api/explorer.ts`). Everything can also be checked over the RPC URL in section 3.3.

### 3.1 Contracts

| Network | Contract / purpose | Address | Explorer link | Verified source |
|---|---|---|---|---|
| Carrywall L1 (818718) | WUSDC: Wraps the native USDC of the L1 into an ERC-20: funding unit of the dollar market, quote token of both pools | `0x5Ff17e4dFa558cDD5C762dCFF83B691f6D7bd08F` | [address](https://api.carrytrade.fi/explorer/address/0x5Ff17e4dFa558cDD5C762dCFF83B691f6D7bd08F) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0x342e1ebb38732539a77b3759a85360b7c5e9123c05b4fccca681765babd4e9f1) | No |
| Carrywall L1 (818718) | MockYieldToken (mTRY): Test rate token that stands in for a tokenized lira money market fund; collateral of both markets | `0x2165904d5EA328478aa833a0E0fD0646129D5d45` | [address](https://api.carrytrade.fi/explorer/address/0x2165904d5EA328478aa833a0E0fD0646129D5d45) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0x29d59ddd7c3d1e49d7e3392d065a2e78cef21085d01742f8b1ee98022d45778c) | No |
| Carrywall L1 (818718) | MockFundingToken (mJPY): Test yen stablecoin; funding unit of the yen market | `0xc4b178Da7a5E8A1312f6648d870aeFE70A4eF05f` | [address](https://api.carrytrade.fi/explorer/address/0xc4b178Da7a5E8A1312f6648d870aeFE70A4eF05f) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0x9b64d2de32c245821ecd822b57b264ff31a6dc91ec3ddf8ce8793b9d720d3d8d) | No |
| Carrywall L1 (818718) | Registry: Roles of the protocol and the identity card, mint cap and access rule of every listed token | `0x031AEe017de0b183F9dc2a41e6746793166Db17a` | [address](https://api.carrytrade.fi/explorer/address/0x031AEe017de0b183F9dc2a41e6746793166Db17a) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0x87fb6b3ba2d9cd1dc302c9a2eb54a88bed746cf0ff5cb334a625f4f2e8b91613) | No |
| Carrywall L1 (818718) | PriceModule: Verifies signed NAV and FX updates, enforces staleness and the jump limit, prices a token as NAV x FX | `0x4283a4bc39Dd18fBd8A03065094312828B8fF7B4` | [address](https://api.carrytrade.fi/explorer/address/0x4283a4bc39Dd18fBd8A03065094312828B8fF7B4) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0xebddd94372ef98b16812aa557aaf5e77cf421c817a8ebb8af3949f6026f8a978) | No |
| Carrywall L1 (818718) | RateModel (USDC market): Kinked interest rate curve of the dollar market | `0x596f568099DD78ac5Ce6f5c3260315A7D25e105e` | [address](https://api.carrytrade.fi/explorer/address/0x596f568099DD78ac5Ce6f5c3260315A7D25e105e) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0x9bf044a115d2125217fb7038e4447a8ab23bf99ed650a3d580261d13028dc579) | No |
| Carrywall L1 (818718) | RateModel (yen market): Kinked interest rate curve of the yen market | `0x6C30c995a77D74907d17017E663D257b646bFa80` | [address](https://api.carrytrade.fi/explorer/address/0x6C30c995a77D74907d17017E663D257b646bFa80) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0x3085fabdf1ec1a1bc0cbb5ad3e5984b393e67ea31ce2b1834df1ee1e819d8b24) | No |
| Carrywall L1 (818718) | MarketEngine: Isolated lending markets: supply, collateral, borrow, repay, liquidation, flash loans | `0x61B1d124D3CD912aD3b9Abb04f6319E7692484E6` | [address](https://api.carrytrade.fi/explorer/address/0x61B1d124D3CD912aD3b9Abb04f6319E7692484E6) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0xe9471d50b8ae6c4f96af403056496ff569dc43180b53f38c78309a45a1ee9910) | No |
| Carrywall L1 (818718) | SwapPool: Swaps rate tokens and funding units at the oracle price with a fee | `0xA82d68f2DbB404656E1A1d0afc743Da7d5f0ADda` | [address](https://api.carrytrade.fi/explorer/address/0xA82d68f2DbB404656E1A1d0afc743Da7d5f0ADda) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0xfda0abf7721dd618292627202f0a0af87f6e1018c22938b012f7cfb2c5a56722) | No |
| Carrywall L1 (818718) | CarryRouter: Opens and closes a leveraged carry position in one transaction | `0xf27a837b4F9487D8CBcfC96614d0342216a7AC1b` | [address](https://api.carrytrade.fi/explorer/address/0xf27a837b4F9487D8CBcfC96614d0342216a7AC1b) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0xc6d6195bb7f50a5fe728c054f92d4c99839a11f180522e101a09fe8d687e43f6) | No |
| Carrywall L1 (818718) | Multicall3: Batched reads for the interface and the server | `0x302616ee0951a5E34e52A81C8d9c8A09A67211E5` | [address](https://api.carrytrade.fi/explorer/address/0x302616ee0951a5E34e52A81C8d9c8A09A67211E5) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0xfe7e6f394a7807764c77c9f8df1d51f77ee646bad33df3dfb4605bc1e1cfbdd8) | No |

Verified source: no explorer on this L1 verifies source. The source is in `contracts/src`, the compiler settings are in `contracts/foundry.toml`.

Ids used by the interface: lira/USDC market `0xab9a5a75791d4d2e92fb8169f299f412555b42bab301d50de7d7e2ace83997ae`, lira/yen market `0x18ce910aaa7d74976784c0eeda001bfc6f4e572f1e34209def5c5d4cd244dfe0`. All addresses and ids are in `packages/abi/addresses/818718.json`.

### 3.2 Transactions the demo shows

The scripted demo scenario (`server/scripts/smoke.ts`), run on 5 Dec 2026 against the deployed server. A test account opens a 2x position, the lira rate is moved, the server's liquidator acts on its own, the account closes.

| What happens | Network | Explorer link |
|---|---|---|
| A test account opens a 2x lira/USDC carry position with 200 USDC in one transaction (CarryRouter.open) | Carrywall L1 (818718) | [0x05642c9d…512d53](https://api.carrytrade.fi/explorer/tx/0x05642c9db614be63401ef4ad6b92fffa11feccdccb23db85a1e04151a5512d53) |
| The server pushes a signed price update: the lira weakens from 48 to 60 per dollar | Carrywall L1 (818718) | [0x43ff6890…d4ba12](https://api.carrytrade.fi/explorer/tx/0x43ff68909ee1b21f90e21ece86655eb6cab92e98b1a4c89f9f6c62a2fdd4ba12) |
| Second price update to 70 lira per dollar: the position falls below the liquidation threshold | Carrywall L1 (818718) | [0x5f34af9a…28bacb](https://api.carrytrade.fi/explorer/tx/0x5f34af9af86ded12bbb6a5fcd4fd8732b32f44bd9c327bf8af778f3ce328bacb) |
| The server's liquidator repays half the debt and takes collateral with the 8% premium (MarketEngine.liquidate) | Carrywall L1 (818718) | [0x2282575b…8cdc02](https://api.carrytrade.fi/explorer/tx/0x2282575b3c483db9d52131415f7a9b27a4102adbb2b4647def6e316e648cdc02) |
| Price update back to 58 lira per dollar | Carrywall L1 (818718) | [0x23f1020e…176aeb](https://api.carrytrade.fi/explorer/tx/0x23f1020eac5f620877ea1eff349cc2c513af95f525ea723709f98543cc176aeb) |
| Price update back to 48 lira per dollar | Carrywall L1 (818718) | [0x292a93b2…c105e9](https://api.carrytrade.fi/explorer/tx/0x292a93b267d340f4adaf491ac8b0eea9832ea3772e3fe4c18ef06d4112c105e9) |
| The account closes the position in one transaction and receives native USDC (CarryRouter.close) | Carrywall L1 (818718) | [0x959ba601…d91055](https://api.carrytrade.fi/explorer/tx/0x959ba601a23a09719abcf5f8cd10eac5c4fc1d8a89e5a541c84536e89cd91055) |

### 3.3 Own Avalanche L1

| | |
|---|---|
| **Name / chain ID** | Carrywall / 818718 (Fuji). Subnet `22tGvVfYA5p18tvAdu6GENPPqeKaZBJpKG4GyEGVD3Q6s5fppX`, blockchain `28PcrBUQ38uwtavwUsreMP6B1SHeJ3uUZZG3sULFA9xju8Kp5w` |
| **RPC URL** | `https://api.carrytrade.fi/rpc`. Served by the project's server (`server/src/api/rpc.ts`): it passes calls on to the node, one batch at a time, repeats what the node refuses and keeps answers that cannot change. The node itself: `https://managed-nodes.avax.network/ext/bc/28PcrBUQ38uwtavwUsreMP6B1SHeJ3uUZZG3sULFA9xju8Kp5w/rpc`, a managed testnet node of Builder Console that runs until 12 Dec 2026 and refuses bursts of requests with HTTP 429 |
| **Explorer** | https://api.carrytrade.fi/explorer (served by the project's server, reads from the node) |
| **Gas token, validators, allowlists** | Gas token: USDC, 18 decimals, native. Validators: one managed node, Proof of Authority, validator manager contract on Fuji C-Chain at `0x7f9b258397f0b283c0b52c4da110b1d3037ab18c`. Allow lists: Contract Deployer Allow List and Native Minter are enabled with the deployer as admin. Transaction allow list is not enabled, anyone can transact |
| **Why not C-Chain** | Positions are funded in USDC and gas is paid in USDC, so the user holds one asset. On C-Chain gas is AVAX. Deployment is restricted at chain level, which the design uses to admit token issuers. On C-Chain deployment is open to everyone. The plan also makes issuers the validators of the chain, which needs a validator set of its own |

### 3.4 Cross-chain rate token

`waEURS` is a rate token that is not minted by the team. It is a share of Aave V3's EURS market on Ethereum Sepolia, locked there and minted on the L1.

```text
Ethereum Sepolia                      Fuji C-Chain             Carrywall L1
EURS -> Aave V3 -> aEURS
     -> AaveWrapper (ERC-4626 share)
     -> SourcePortal locks  -- CCIP --> HubRelay  -- ICM -->  L1Portal mints waEURS
                                                              -> collateral in two markets
```

An aToken's balance grows by itself, which a lock cannot carry over, so the wrapper holds the aTokens and hands out shares whose number stays the same. What one share is worth is read from the wrapper on Sepolia and used as the token's fund value on the L1. The euro's dollar rate is read from Chainlink's EUR / USD feed on Sepolia. Both are signed by the server's price key like every other price, the values are not chosen by the team.

| Chain | Contract | Address | Link |
|---|---|---|---|
| Ethereum Sepolia (11155111) | AaveWrapper `waEURS`: ERC-4626 shares of Aave's aEURS | `0x5Ff17e4dFa558cDD5C762dCFF83B691f6D7bd08F` | [address](https://sepolia.etherscan.io/address/0x5Ff17e4dFa558cDD5C762dCFF83B691f6D7bd08F) · [deploy tx](https://sepolia.etherscan.io/tx/0xf0c1dec5853f09106e0bf9366094fd2aeefd78982de56b0817a7bd5d5380a1a1) |
| Ethereum Sepolia (11155111) | SourcePortal: locks the shares and sends the CCIP message | `0x2165904d5EA328478aa833a0E0fD0646129D5d45` | [address](https://sepolia.etherscan.io/address/0x2165904d5EA328478aa833a0E0fD0646129D5d45) · [deploy tx](https://sepolia.etherscan.io/tx/0x48bbf80ed662629dda9f511a2f43a80db1d2315cba6aadaa5d1b6c99ac39b811) |
| Avalanche Fuji (43113) | HubRelay: receives over CCIP, passes on over ICM | `0x5Ff17e4dFa558cDD5C762dCFF83B691f6D7bd08F` | [address](https://testnet.snowtrace.io/address/0x5Ff17e4dFa558cDD5C762dCFF83B691f6D7bd08F) · [deploy tx](https://testnet.snowtrace.io/tx/0x60d13e9a62925e4f6c955f1d300aad315653f46032d202d2b3c14b3b4f816556) |
| Carrywall L1 (818718) | L1Portal: receives over ICM and mints within the registry's caps | `0x8ADabC33fD798b7dbcDB020BD7f3D6B6635a294a` | [address](https://api.carrytrade.fi/explorer/address/0x8ADabC33fD798b7dbcDB020BD7f3D6B6635a294a) · [deploy tx](https://api.carrytrade.fi/explorer/tx/0xc56f6f03f2b780a313e72f66bfa9c47dfc1c67272a6be49c1e1fb73def4ae404) |
| Carrywall L1 (818718) | BridgedToken `waEURS`, created by the L1Portal's deploy transaction | `0xC86730F9dB57e10Af2eADA18EF00d33EB0d322D3` | [address](https://api.carrytrade.fi/explorer/address/0xC86730F9dB57e10Af2eADA18EF00d33EB0d322D3) |

Markets on the L1: `waEURS` against WUSDC `0x3def72b3aed2da56f90724cdd8b6ff68151401bf679d97e1862304c3af1ccc9e` and against yen `0x03fe54ae7f0f2beaafce2bf209165aa3a56430c7d6843918774821d1d30d6f8b`, swap pool `0x3def72b3aed2da56f90724cdd8b6ff68151401bf679d97e1862304c3af1ccc9e`. Borrowing up to 80% of the collateral's value, liquidation at 86%.

The hub's source is verified on the Fuji explorer. The Sepolia contracts are not in `hackathon.json`, whose check only knows Fuji, C-Chain and the L1.

**What is live:** The wrapper and the lock are deployed on Sepolia, the mint and the token on the L1, and the token is listed there with two markets and a pool. The hub is deployed on Fuji C-Chain and the three contracts know their peers. A first lock was sent on Sepolia: [0x442578fd…dc849e](https://sepolia.etherscan.io/tx/0x442578fd655ee219d3391087344310992352fa4d06f9644a68341ccfaadc849e). CCIP delivered it to the hub, which passed it on over ICM: [0x69888623…5ac8ff](https://testnet.snowtrace.io/tx/0x698886231cdea261c173d5e4271be67aed6b29c21c821f88d80aaa6d5d5ac8ff). The server carried the Warp message to the L1, where the tokens were minted: [0x7e58b234…5fda47](https://api.carrytrade.fi/explorer/tx/0x7e58b2345edb0bf43917eeddb2838da88b674442dca2be0a2541c383105fda47). 30,000 `waEURS` exist on the L1. From lock to mint took sixteen minutes. The pool and both markets are funded, and the bridged token already backs a loan: 2,000 `waEURS` were supplied as collateral ([0xb66f3f9d…c3a452](https://api.carrytrade.fi/explorer/tx/0xb66f3f9df3ce3f3b7c4ef05080e60af45e6cf22d420bdece385bb961d7c3a452)) and 200,000 yen borrowed against them ([0xa1834bff…87a392](https://api.carrytrade.fi/explorer/tx/0xa1834bff14c59ea06eb222a18e669a45ded9108cda3a1f9bb62b89d42187a392)), earning the euro rate of about 2.3% and paying the yen rate of about 0.6%.

**The way back.** Burning `waEURS` on the L1 sends the unlock back over ICM and CCIP. The contracts and their tests cover it. It has not been run live: the return needs the signature of the L1's own validator, and the public signature aggregation service does not reach the managed node. A relayer that does, like the one of Builder Console, can carry it.

## 4. Built at the event

- **First commit of the project:** 5 Dec 2026, 01:08 Istanbul (UTC+3), "Set up the pnpm workspace". The design documents the code was written from are dated 4 and 5 Dec 2026.
- **Open-source libraries / starter kits:** [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) v5.7.0, [forge-std](https://github.com/foundry-rs/forge-std) v1.17.0 and [Foundry](https://github.com/foundry-rs/foundry), [Multicall3](https://github.com/mds1/multicall3) (vendored), [viem](https://github.com/wevm/viem), [Express](https://github.com/expressjs/express), and this hackathon template.
- **How you used AI:** Claude Code (Anthropic) wrote most of the contracts, tests, server and documentation from the team's design documents, and ran the deployment and the scenario runs, under the team's direction.

---

## 5. Problem

A carry trade earns a high interest rate in one currency and funds it with a loan in a low-rate currency. Off chain it is one of the largest trades there is. The team's research puts the stock of lira carry positions alone at 40 to 51 billion dollars (Sözcü), with the Turkish policy rate at 37% against roughly 4% for dollar funding (Pennyworks).

On chain the same trade was about 106 million dollars in August 2026, spread over three protocols and almost all of it in one currency (Pennyworks). The first user is the DeFi user who already loops a lira rate token against a dollar loan by hand, and the macro trader who wants to choose both sides of the trade. Today they have four problems:

- **One pair.** They can earn the lira rate and borrow dollars. There is no market where a rate token is collateral for a yen or euro loan.
- **Scattered tokens.** Rate tokens of different currencies live on different chains.
- **A manual loop.** Leverage means buy, deposit, borrow, swap and repeat, several transactions each round.
- **No view of the risk.** No product shows how far the exchange rate can move before the position loses money or is liquidated.

## 6. Solution

carrytrade.fi is an exchange for interest rate differences. Rate tokens are collateral, funding currencies are borrowed against them in isolated markets, and one router contract builds the position.

1. The user picks the rate to earn and the currency to borrow, for example lira rate against a dollar or a yen loan, and a leverage.
2. Before signing they see net carry, the break-even move of the exchange rate and the liquidation price. The numbers come from `packages/math`, which is checked against the contracts with a shared table of scenarios.
3. One transaction, `CarryRouter.open`: the router takes a flash loan, swaps it into the rate token at the oracle price, supplies everything as collateral, borrows the funding currency and repays the flash loan.
4. Interest accrues every second. If the exchange rate moves against the position past the threshold, the liquidator repays up to half the debt and takes collateral with an 8% premium.
5. `CarryRouter.close` unwinds the position in one transaction and pays out native USDC.

**Rate tokens from other chains.** A rate token does not have to be issued on the L1. `waEURS` is Aave's euro yield on Ethereum Sepolia, locked there and minted here (section 3.4).

**What makes it different:** The user chooses the funding currency, not only the yield currency. Every position comes with one sentence anyone can read: "you are in profit unless the lira loses more than X% a year".

**Business model:** The protocol takes 10% of the interest borrowers pay (`protocolFeeBps` in every market). Swaps pay a pool fee of 0.10%, or 0.50% outside market hours. Planned, written but not deployed: a fifth of protocol fees and of the liquidation premium goes to an insurance fund (`GuaranteeVault`), and an index token over a basket of rates (`IndexVault`) with a yearly management fee.

## 7. Demo

The carry builder: what is earned, what is borrowed, net carry, the exchange rate at which the position breaks even and the one at which it is liquidated, before anything is signed.

![Carry builder](docs/assets/carry.jpg)

Markets, with the live rate of every listed token, and the bridge page with the path of the euro token from Sepolia.

![Markets](docs/assets/markets.jpg)

![Bridge](docs/assets/bridge.jpg)

**How to try it** in under two minutes:

1. Open https://carrytrade.fi/carry. Without a wallet it already shows the lira rate against a dollar loan, net carry, the break-even sentence and the liquidation rate. Move the leverage slider - see all three follow.
2. Open https://carrytrade.fi/markets - see the live rates, the euro token `waEURS` among them with the rate Aave pays on Sepolia.
3. Open https://carrytrade.fi/bridge - see how `waEURS` reached the L1, with links to the lock on Sepolia, the relay on C-Chain and the token on the L1.
4. Connect a wallet to open a position. The interface adds the L1 to the wallet. A position needs test USDC on the L1, for the equity and for gas. The L1 has no public faucet: the team sends test USDC to an address on request.

Without a wallet, everything can also be checked on chain:

1. Open the explorer: https://api.carrytrade.fi/explorer. It lists the contracts and the latest protocol events, read live from the L1.
2. Open the position-opening transaction from section 3.2. One transaction emits the flash loan, the swap, `SupplyCollateral`, `Borrow` and `PositionOpened`.
3. Open the liquidation transaction from section 3.2. The sender is the server's liquidator account, not the user.
4. Markets with live rates: https://api.carrytrade.fi/markets. Tokens with price and yield: https://api.carrytrade.fi/tokens. Leaderboard: https://api.carrytrade.fi/leaderboard.
5. Check any address or transaction yourself over the RPC in section 3.3, for example `cast code 0x61B1d124D3CD912aD3b9Abb04f6319E7692484E6 --rpc-url https://api.carrytrade.fi/rpc`.

To run the scenario yourself against a local chain, see section 11.

## 8. Architecture

```mermaid
flowchart LR
    User([User]) --> Frontend[Web interface]
    Frontend --> Wallet[Wallet]
    Frontend -->|prices, positions, history| Indexer
    Wallet -->|open, close| Router[CarryRouter]
    subgraph L1[Carrywall L1 · chain 818718 · gas in USDC]
        Router --> Engine[MarketEngine]
        Router --> Pool[SwapPool]
        Engine --> Price[PriceModule]
        Pool --> Price
        Engine --> Rate[RateModel]
        Engine --> Registry[Registry: roles, token cards]
        Pool --> Registry
    end
    subgraph Server[Server on Dokploy]
        Signer[Price signer and pusher]
        Liquidator[Liquidator]
        Indexer[Indexer and API]
        Explorer[Explorer pages]
    end
    Signer -->|signed NAV and FX updates| Price
    Liquidator -->|liquidate| Engine
    Indexer -->|reads events over RPC| Engine
```

**Components**

| Component | Responsibility | Tech |
|---|---|---|
| `MarketEngine` | Isolated lending markets: supply, collateral, borrow, repay, liquidation, flash loans. Share-based accounting, caps, pause | Solidity |
| `SwapPool` | Swaps between rate tokens and funding units at the oracle price with a fee, out of LP reserves | Solidity |
| `CarryRouter` | Builds and unwinds a leveraged position in one transaction with a flash loan | Solidity |
| `PriceModule` | Verifies signed price updates, enforces staleness windows and a jump limit, prices a token as NAV × FX | Solidity |
| `Registry`, `RateModel`, `WUSDC` | Roles and token identity cards, kinked rate curve, wrapper of the native USDC | Solidity |
| `AaveWrapper`, `SourcePortal`, `HubRelay`, `L1Portal`, `BridgedToken` | The cross-chain rate token: wrap and lock on the source chain, pass on at C-Chain, mint on the L1 (section 3.4) | Solidity, Chainlink CCIP, Avalanche ICM |
| `packages/math` | The same formulas as the contracts in TypeScript, for previews in the interface. Checked with a scenario table that both the TypeScript and the Solidity tests read | TypeScript |
| `packages/abi` | ABIs, deployment addresses and the chain definition for the interface | TypeScript, viem |
| `server` | Signs and pushes prices (demo mode), liquidates, indexes events into SQLite, serves the API, the explorer and the RPC endpoint for wallets, carries locks from C-Chain to the L1 and reads bridged prices from their source chain | Node 26, Express, viem |

**Key flows:** Opening 2x on lira against dollars with 200 USDC. The interface asks the server for a signed price packet. The user sends `open` with 200 native USDC and the packet. The router writes the prices to `PriceModule`, wraps the USDC, flash-borrows 200 WUSDC from `MarketEngine`, swaps 400 WUSDC into the lira rate token in `SwapPool` at the oracle price, supplies the tokens as the user's collateral, borrows 200 WUSDC in the user's name and repays the flash loan. If the collateral received is below `minCollateralOut` or the deadline has passed, everything reverts.

**Design decisions:**

- **Signed prices that the user brings along.** Each update is signed over the chain id, the module address and the observation. The contract checks age and jump on every use. A rate token's dollar price is two feeds multiplied, the fund's NAV and the exchange rate, because they go stale at different speeds.
- **A pool that trades at the oracle price.** There is no price curve to push around, so a swap cannot be sandwiched through the reserves and the pool is never used as a price source. The cost is exposure to anyone who sees a new price before the chain does (section 13).
- **Isolated markets.** Every pair has its own liquidity and its own risk parameters. A loss stays in the market it happened in.
- **No upgradeable contracts.** There are no proxies. Parameters change through roles held in `Registry`.

### 8.1 Security and risks

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Reentrancy | Yes | `nonReentrant` on every state-changing function of `MarketEngine` and `SwapPool`. The router has its own lock and only accepts the flash callback from the engine while it is open. `flash` is the one function without the guard, on purpose: the router's callback has to supply and borrow in it. It pulls the loan back with `transferFrom` before it returns | `test_reentrancy_isBlocked`, `test_flash_revertsIfNotRepaid`, `test_flash_guards` |
| Oracle manipulation / stale prices | Yes | Updates need the signer's signature over chain id, module and observation. Future timestamps revert. A single update cannot move a feed by more than its jump limit. FX goes stale after 10 minutes in market hours and 60 minutes outside them, NAV after 36 hours. Borrowing and liquidation need a fresh price, repaying does not. Outside market hours collateral is valued with a 10% haircut. Limit: in the demo the only signer is the team's server (section 13) | `test_update_rejectsUnknownSigner`, `test_update_rejectsFutureTimestamp`, `testFuzz_priceJumpLimit`, `test_getPrice_fxGoesStaleAfterTenMinutes`, `test_getPrice_navGoesStaleAfterThirtySixHours`, `test_stalePrice_borrowStopsRepayWorks`, `test_liquidate_needsAFreshPrice` |
| Liquidation / insolvency / bad debt | Yes | Borrowing up to 65% of collateral value, liquidation at 72%. A liquidation closes at most half the debt and pays an 8% premium. The parameters are validated so that the premium always fits inside the collateral. Debt left after the collateral is gone is written off inside that market only. An optional insurance fund covers it first and cannot block a liquidation if it fails | `test_liquidation_halfTheDebtWithEightPercentBonus`, `test_liquidation_cannotCloseMoreThanHalf`, `test_liquidate_healthyPositionCannotBeLiquidated`, `test_liquidate_badDebtStaysInTheMarket`, `test_badDebt_coveredByTheFund`, `test_brokenVault_doesNotStopLiquidations`, `testFuzz_liquidate`, `invariant_1_borrowWithinSupply`, `invariant_2_engineHoldsWhatItOwes` |
| Access control (admin, upgrade, pause) | Yes | Roles (owner, curator, guardian, minter, auditor) live in `Registry`. The guardian can only pause, only the owner lifts a pause. A pause stops new borrowing and swaps, never withdrawals or repayments. Nothing is upgradeable. Limit: on the L1 all roles are still held by the deployer account, the handover script has not been run | `test_roles_onlyOwnerGrants`, `test_setPaused_guardianCanOnlySwitchItOn`, `test_setPaused_strangerCannot`, `test_pause_closesBorrowOnly`, `test_pause_stopsSwapsNotWithdrawals`, `test_setSigner_onlyOwner`, `test_roles_handoverToTheSafe` |
| Decimals and rounding | Yes | Every listed token has 18 decimals and `Registry` rejects any other. Native USDC on the L1 also has 18, unlike the 6 of USDC on C-Chain. Shares and amounts always round in the protocol's favour. The TypeScript math and the contracts are tested against the same scenario table | `test_register_rejectsOtherDecimals`, `testFuzz_mulDivUp_isDownOrOneAbove`, `testFuzz_shares_upIsNeverBelowDown`, `test_shares_matchTheTable`, `test_liquidate_dustDebtRoundsToZero` |
| Front-running / MEV | Partly | `open` and `close` carry a minimum output and a deadline. The pool trades at the oracle price, so reserves cannot be pushed to sandwich a swap. Open: someone who sees a price update before it lands can trade against the old price. The pool fee is the only brake today | `test_open_slippage`, `test_open_expired`, `test_swap_slippage` |
| First-depositor / share inflation (vaults) | Yes | Virtual shares and assets (1e6 to 1) in the share accounting of the lending markets. Donations to the engine or the router do not change share prices. The Aave wrapper uses the gap up to 18 decimals as its virtual share offset | `testFuzz_firstDepositorCannotStealByDonating`, `test_open_donationsDoNotBlockAndAreSwept`, `testFuzz_wrapper_firstDepositorCannotStealByDonating` |
| Bridge: forged or replayed messages, unbacked mint | Yes | Each contract accepts a message only from its messenger or router, only from the chain and the contract it was told about once, and acts on a CCIP message once. Minting counts against the token's mint cap and daily inflow cap, an arrival that does not fit waits instead of being lost. Locked shares always cover the tokens on the L1. The handlers' gas was measured against the real routers and the messenger | `test_hub_acceptsOnlyItsTwoPortals`, `test_unlock_onlyTheRouterWithAMessageFromTheHub`, `test_unlock_handsTheSharesOutOnce`, `test_arrival_onlyTheMessengerWithAMessageFromTheHub`, `test_arrival_overTheCapWaitsAndIsClaimedLater`, `test_conservation_lockedSharesCoverTheTokensOnTheL1`, `test_roundTrip_yieldFromAnotherChainBacksALoanAndGoesHome`, fork tests in `test/fork` |

**Static analysis:** Slither was run over `contracts/src` on 5 Dec 2026: 126 results, 1 high, 47 medium, 76 low, 2 informational. The high one is `reentrancy-balance` in `IndexVault`, whose entry points are `nonReentrant`. The medium ones are `unused-return` (21), `incorrect-equality` (17), `uninitialized-local` (5) and `reentrancy-no-eth` (4). They were read one by one. Three led to changes: a shadowed parameter name, and the order of state updates in the bad debt write-off and in the index rebalance. The rest were left as they are. This is not an audit and the code has not been audited.

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | Solidity 0.8.28, Foundry, OpenZeppelin Contracts 5.7 | Fuzz and invariant tests in the same tool as the unit tests. OpenZeppelin for ERC-20, ECDSA, reentrancy guard and ERC-4626 |
| Frontend | React 19, Vite, wagmi and viem, Tailwind | A single page app in `web/` that reads the server's API and sends transactions through the wallet. It uses the same `packages/math` and `packages/abi` as the server, so previews match the contracts |
| Backend / indexing | Node 26 running TypeScript directly, Express 5, viem, SQLite (`node:sqlite`) | No build step and no external database. One process signs prices, liquidates, indexes and serves the API |
| Oracles / data | Own pull oracle: signed NAV and FX updates verified by `PriceModule`. For the bridged token the values are read from Aave's wrapper and Chainlink's EUR / USD feed on Sepolia | A rate token needs two feeds with different staleness rules, and no feed provider is connected to a new L1. For the lira token the values are mocked (section 13) |
| Cross-chain | Chainlink CCIP from the source chain to C-Chain, Avalanche ICM from C-Chain to the L1 | CCIP does not reach a new L1 and ICM does not leave Avalanche. C-Chain is where the two meet |
| AI / ML | N/A | The product has no AI component |
| Blockchain | Avalanche L1 (Subnet-EVM) on Fuji, created with Builder Console. Native token USDC | See section 3.3 |

## 10. AI and agents

N/A. The product has no AI component. The liquidator is a fixed loop: it liquidates any position whose health factor is below 1 and takes no other decision. How AI was used to build the project is in section 4.

## 11. Getting started

**Prerequisites:** Node.js 26, pnpm 12, Foundry (`forge`, `anvil`, `cast`).

```bash
git clone --recurse-submodules https://github.com/itublockchain/carrytrade
cd carrytrade
pnpm install
pnpm test                          # contracts, TypeScript packages and the server
cp server/.env.example server/.env # then fill in, see the table below
pnpm server                        # API and explorer on http://127.0.0.1:8787
```

Running everything against a local anvil chain (deploy, seed, server, scenario) is described step by step in [docs/TEKNIK_NOTLAR.md](docs/TEKNIK_NOTLAR.md), in Turkish. The notes on the L1 setup are in [chain/README.md](chain/README.md).

**Environment variables:** names and what they are for. Values stay in your own `.env` files, which are never committed.

| Variable | Required | What it is for |
|---|---|---|
| `RPC_URL` | Yes | RPC endpoint of the chain, the L1 or a local anvil |
| `CHAIN_ID` | Yes | 818718 for the L1, 31337 for anvil |
| `MODE` | No | `demo` (default): the server signs prices and the admin endpoints are open. `live`: signed packets of a provider are relayed |
| `PRICE_SIGNER_KEY` | In demo mode | Key that signs prices. Its address is the signer the contracts were deployed with |
| `LIQUIDATOR_KEY` | No | Key that sends liquidations and price pushes. Without it the server does not liquidate |
| `ADMIN_TOKEN` | No | Secret for the `/admin` endpoints that move demo prices. Empty closes them |
| `DEPLOYER_KEY` | Only to deploy | Test-only deployer key for `contracts/script` |
| `TESTER_KEY` | Only for the scenario script | Test account that `server/scripts/smoke.ts` opens a position with |

**Tests:** `pnpm test` runs 337 Foundry tests (unit, fuzz, invariant and the shared scenario table) and 51 TypeScript tests. Three more Foundry tests run the bridge contracts against the real Aave pool, CCIP routers and messenger on forks of Sepolia and Fuji when `SOURCE_RPC_URL` and `FUJI_RPC_URL` are set. Every function that moves funds has tests for the success and the failure path, and line coverage of `contracts/src` is 100%. The server's end-to-end test deploys the contracts to a local anvil and plays the whole demo against the real API.

## 12. Project structure

```text
.
├── contracts/        Solidity contracts, tests and scripts (Foundry)
│   ├── src/          MarketEngine, SwapPool, CarryRouter, PriceModule, Registry, RateModel, WUSDC,
│   │                 bridge/ (AaveWrapper, SourcePortal, HubRelay, L1Portal, BridgedToken),
│   │                 and the not yet deployed GuaranteeVault, IndexVault, Gateway
│   ├── test/         unit, fuzz, invariant, scenario and fork tests
│   ├── script/       Deploy, Seed, Handover, DeployNext, seed-sequential.sh, bridge/deploy.sh and seed.sh
│   └── broadcast/    record of the deployment to the L1
├── packages/
│   ├── math/         the protocol's formulas in TypeScript, and scenarios.json shared with the Solidity tests
│   └── abi/          ABIs, addresses per chain, chain definition for viem
├── server/           price signer and pusher, liquidator, indexer, API, explorer, relayer, Dockerfile
├── web/              the interface: carry builder, markets, positions, bridge and demo pages
├── chain/            notes on the L1 setup
├── docs/             technical notes (Turkish), participant guide and examples of the template
├── hackathon.json    facts for the jury and the judge tool
└── scripts/          check-submission.mjs
```

## 13. What works, what does not

| Feature | Status | Notes |
|---|---|---|
| Lending markets: supply, borrow, interest, caps | ✅ Working | Two markets on the L1: lira rate token against USDC and against yen |
| Opening and closing a leveraged position in one transaction | ✅ Working | `CarryRouter`, transactions in section 3.2 |
| Liquidation by the server's bot | ✅ Working | Triggered on its own when the rate moved, transaction in section 3.2 |
| Swap pool at the oracle price | ✅ Working | Two pools, seeded by the team |
| Price module: signatures, staleness, jump limit | ✅ Working | The checks are real. The values fed in are mocked, see below |
| Server: API, indexer, leaderboard, explorer, RPC endpoint | ✅ Working | Deployed, address in section 7 |
| USDC as the gas token | ✅ Working | Native token of the L1 |
| Cross-chain rate token `waEURS` | ✅ Working | Aave's euro yield on Sepolia, wrapped, locked and minted on the L1 over CCIP and ICM, used as collateral there (section 3.4). The way back is written and tested, not run live |
| Rate token and yen token | 🧪 Mocked | `mTRY` and `mJPY` are test tokens minted by the team. They stand in for a tokenized lira fund and a yen stablecoin |
| Prices and yield | 🧪 Mocked | NAV and FX values are set and signed by the team's server with one key and moved from an admin endpoint. No Chainlink, Pyth or market data provider. The lira token's yield is a NAV that grows at a configured rate |
| USDC supply | 🧪 Mocked | The USDC on the L1 is the chain's genesis supply, not Circle's USDC bridged from C-Chain |
| Pool and market liquidity | 🧪 Mocked | Seeded by the team from the deployer account |
| Web interface | ✅ Working | Deployed at https://carrytrade.fi: carry builder, positions, lending, markets, bridge and docs pages. Opening, closing and lending work against the live L1 through a browser wallet. Source in `web/` |
| USDC from C-Chain (ICTT) | 🟡 Partial | `Gateway` for ICTT transfers is written and tested with mocks. Not deployed. The cross-chain rate token above uses ICM directly |
| Insurance fund and index token | 🟡 Partial | `GuaranteeVault` and `IndexVault` are written and tested, including invariants. Not deployed on the L1 |
| Handover of roles to a multisig | 🟡 Partial | `Handover.s.sol` exists and is tested. On the L1 the deployer still holds every role |
| Source verification on an explorer | ❌ Not started | No verifying explorer indexes this L1 |

**Known limitations:**

- One price signer, run by the team. Before any real value the feeds have to come from an independent provider or several signers.
- The pool trades at the last signed price. Whoever sees a new price first can trade against the old one.
- The jump limit also blocks a real, large move until it has been walked there in steps. There is no confirmation path for it.
- The L1 has one validator on a managed node that expires on 12 Dec 2026. Its RPC refuses bursts of requests, which is why wallets and the interface go through the server's `/rpc`.
- The L1 makes blocks only when transactions arrive. Gas estimates run at the time of the last block and can come out too low, so senders have to add headroom (`server/src/gas.ts`).
- No audit.

**Next steps:** Real price feeds for NAV and FX. A weekly carry league on the test network with play money, to see whether people come back. Talks with rate token issuers about listing. The bridge from C-Chain so that USDC arrives over ICM. An audit before any capped launch.

## 14. Team

| Name | Role in this project | GitHub | Contact (X / LinkedIn) |
|---|---|---|---|
| Feyyaz Numan Cavlak | Product, contracts, server, L1 | [feyyazcigim](https://github.com/feyyazcigim) | via GitHub |
| Barış Bice | Web interface | [barisbice1](https://github.com/barisbice1) | via GitHub |

**After the hackathon:** The written plan continues with real price feeds, a test network league and then a capped launch (next steps in section 13).

## 15. Anything else

Short answers to the questions judges usually ask.

1. **Which parts run on real contracts and which on mock data?** Lending, borrowing, swaps, the one-transaction router and liquidations are real contracts on the L1. The tokens, the price values, the USDC supply and the seeded liquidity are mocked (section 13).
2. **Biggest security risk?** The price feed. Contracts check signature, age and jump of every price, but in the demo one key run by the team signs them. The second is trading against a price that is about to change.
3. **Who uses this first?** DeFi users who loop a lira rate token against a dollar loan by hand today, with one pair, one funding currency and several transactions per round.
4. **Why Avalanche?** An L1 of its own with USDC as gas, deployment controlled at chain level, and ICM to reach C-Chain liquidity without a third-party bridge. On another EVM chain the user needs a separate gas token and the chain cannot be closed to unlisted issuers.
5. **Why an own L1 instead of C-Chain?** Section 3.3.
6. **How does it make money?** 10% of the interest borrowers pay. Later a management fee on the index token.
7. **What existed before kickoff?** No code. The design documents are dated 4 and 5 Dec 2026, the first commit is from 5 Dec 2026, 01:08 Istanbul.
8. **Next 3 months?** Next steps in section 13.

## 16. License

MIT, see [LICENSE](LICENSE), as shipped with the template. The SPDX headers of the Solidity sources predate the fork and still read `UNLICENSED`.

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Started from the DeFi Hackathon template, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
