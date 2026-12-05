import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

// The chain is always the source of truth. If this file is deleted the indexer starts
// again from the first block and rebuilds everything.
//
// Amounts are stored as decimal strings: they do not fit in a SQLite integer.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cursor (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  next_block  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  block       INTEGER NOT NULL,
  log_index   INTEGER NOT NULL,
  tx_hash     TEXT    NOT NULL,
  address     TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  market_id   TEXT,
  account     TEXT,
  args        TEXT    NOT NULL,
  timestamp   INTEGER NOT NULL,
  PRIMARY KEY (block, log_index)
);
CREATE INDEX IF NOT EXISTS events_account ON events (account, block);
CREATE INDEX IF NOT EXISTS events_name ON events (name, block);

CREATE TABLE IF NOT EXISTS markets (
  id                    TEXT PRIMARY KEY,
  collateral            TEXT NOT NULL,
  debt                  TEXT NOT NULL,
  rate_model            TEXT NOT NULL,
  ltv                   TEXT NOT NULL,
  lltv                  TEXT NOT NULL,
  liq_bonus             TEXT NOT NULL,
  close_factor          TEXT NOT NULL,
  weekend_haircut       TEXT NOT NULL,
  protocol_fee_bps      INTEGER NOT NULL,
  borrow_cap            TEXT NOT NULL,
  permissioned          INTEGER NOT NULL,
  paused                INTEGER NOT NULL,
  total_supply_assets   TEXT NOT NULL,
  total_supply_shares   TEXT NOT NULL,
  total_borrow_assets   TEXT NOT NULL,
  total_borrow_shares   TEXT NOT NULL,
  total_collateral      TEXT NOT NULL,
  last_accrual          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS positions (
  market_id      TEXT NOT NULL,
  account        TEXT NOT NULL,
  supply_shares  TEXT NOT NULL,
  borrow_shares  TEXT NOT NULL,
  collateral     TEXT NOT NULL,
  PRIMARY KEY (market_id, account)
);

CREATE TABLE IF NOT EXISTS prices (
  feed_id    TEXT    NOT NULL,
  timestamp  INTEGER NOT NULL,
  value      TEXT    NOT NULL,
  source     INTEGER NOT NULL,
  PRIMARY KEY (feed_id, timestamp)
);

CREATE TABLE IF NOT EXISTS kv (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
`;

export interface EventRow {
  block: number;
  logIndex: number;
  txHash: string;
  address: string;
  name: string;
  marketId: string | null;
  account: string | null;
  args: Record<string, unknown>;
  timestamp: number;
}

export interface MarketRow {
  id: string;
  collateral: string;
  debt: string;
  rateModel: string;
  ltv: bigint;
  lltv: bigint;
  liqBonus: bigint;
  closeFactor: bigint;
  weekendHaircut: bigint;
  protocolFeeBps: bigint;
  borrowCap: bigint;
  permissioned: boolean;
  paused: boolean;
  totalSupplyAssets: bigint;
  totalSupplyShares: bigint;
  totalBorrowAssets: bigint;
  totalBorrowShares: bigint;
  totalCollateral: bigint;
  lastAccrual: number;
}

export interface PositionRow {
  marketId: string;
  account: string;
  supplyShares: bigint;
  borrowShares: bigint;
  collateral: bigint;
}

export interface PriceRow {
  feedId: string;
  timestamp: number;
  value: bigint;
  source: number;
}

type Row = Record<string, unknown>;

const text = (v: unknown): string => String(v);
const big = (v: unknown): bigint => BigInt(String(v));
const num = (v: unknown): number => Number(v);

function toMarket(r: Row): MarketRow {
  return {
    id: text(r.id),
    collateral: text(r.collateral),
    debt: text(r.debt),
    rateModel: text(r.rate_model),
    ltv: big(r.ltv),
    lltv: big(r.lltv),
    liqBonus: big(r.liq_bonus),
    closeFactor: big(r.close_factor),
    weekendHaircut: big(r.weekend_haircut),
    protocolFeeBps: big(r.protocol_fee_bps),
    borrowCap: big(r.borrow_cap),
    permissioned: num(r.permissioned) === 1,
    paused: num(r.paused) === 1,
    totalSupplyAssets: big(r.total_supply_assets),
    totalSupplyShares: big(r.total_supply_shares),
    totalBorrowAssets: big(r.total_borrow_assets),
    totalBorrowShares: big(r.total_borrow_shares),
    totalCollateral: big(r.total_collateral),
    lastAccrual: num(r.last_accrual),
  };
}

function toPosition(r: Row): PositionRow {
  return {
    marketId: text(r.market_id),
    account: text(r.account),
    supplyShares: big(r.supply_shares),
    borrowShares: big(r.borrow_shares),
    collateral: big(r.collateral),
  };
}

function toEvent(r: Row): EventRow {
  return {
    block: num(r.block),
    logIndex: num(r.log_index),
    txHash: text(r.tx_hash),
    address: text(r.address),
    name: text(r.name),
    marketId: r.market_id === null ? null : text(r.market_id),
    account: r.account === null ? null : text(r.account),
    args: JSON.parse(text(r.args)),
    timestamp: num(r.timestamp),
  };
}

export class Store {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
  }

  private sql(query: string): StatementSync {
    let statement = this.statements.get(query);
    if (!statement) {
      statement = this.db.prepare(query);
      this.statements.set(query, statement);
    }
    return statement;
  }

  /** Runs `work` in one transaction. A crash in the middle leaves no half written batch. */
  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  // ---- cursor

  nextBlock(): number | null {
    const row = this.sql("SELECT next_block FROM cursor WHERE id = 1").get() as Row | undefined;
    return row ? num(row.next_block) : null;
  }

  setNextBlock(block: number): void {
    this.sql("INSERT INTO cursor (id, next_block) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET next_block = excluded.next_block").run(block);
  }

  // ---- events

  insertEvent(e: EventRow): void {
    this.sql(
      "INSERT OR IGNORE INTO events (block, log_index, tx_hash, address, name, market_id, account, args, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(e.block, e.logIndex, e.txHash, e.address, e.name, e.marketId, e.account, JSON.stringify(e.args), e.timestamp);
  }

  eventsOf(account: string, limit: number, before?: number): EventRow[] {
    const rows =
      before === undefined
        ? this.sql("SELECT * FROM events WHERE account = ? ORDER BY block DESC, log_index DESC LIMIT ?").all(account, limit)
        : this.sql("SELECT * FROM events WHERE account = ? AND block < ? ORDER BY block DESC, log_index DESC LIMIT ?").all(account, before, limit);
    return (rows as Row[]).map(toEvent);
  }

  /** The newest events of every account and market, newest first. */
  recentEvents(limit: number): EventRow[] {
    return (this.sql("SELECT * FROM events ORDER BY block DESC, log_index DESC LIMIT ?").all(limit) as Row[]).map(toEvent);
  }

  eventsNamed(name: string, sinceTimestamp = 0): EventRow[] {
    return (this.sql("SELECT * FROM events WHERE name = ? AND timestamp >= ? ORDER BY block, log_index").all(name, sinceTimestamp) as Row[]).map(toEvent);
  }

  eventsOfMarket(marketId: string, name: string, limit: number): EventRow[] {
    return (this.sql("SELECT * FROM events WHERE market_id = ? AND name = ? ORDER BY block DESC, log_index DESC LIMIT ?").all(marketId, name, limit) as Row[]).map(toEvent);
  }

  eventCount(): number {
    return num((this.sql("SELECT COUNT(*) AS n FROM events").get() as Row).n);
  }

  // ---- markets

  upsertMarket(m: MarketRow): void {
    this.sql(
      `INSERT INTO markets (id, collateral, debt, rate_model, ltv, lltv, liq_bonus, close_factor, weekend_haircut,
         protocol_fee_bps, borrow_cap, permissioned, paused, total_supply_assets, total_supply_shares,
         total_borrow_assets, total_borrow_shares, total_collateral, last_accrual)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         rate_model = excluded.rate_model, ltv = excluded.ltv, lltv = excluded.lltv, liq_bonus = excluded.liq_bonus,
         close_factor = excluded.close_factor, weekend_haircut = excluded.weekend_haircut,
         protocol_fee_bps = excluded.protocol_fee_bps, borrow_cap = excluded.borrow_cap,
         permissioned = excluded.permissioned, paused = excluded.paused,
         total_supply_assets = excluded.total_supply_assets, total_supply_shares = excluded.total_supply_shares,
         total_borrow_assets = excluded.total_borrow_assets, total_borrow_shares = excluded.total_borrow_shares,
         total_collateral = excluded.total_collateral, last_accrual = excluded.last_accrual`,
    ).run(
      m.id, m.collateral, m.debt, m.rateModel, m.ltv.toString(), m.lltv.toString(), m.liqBonus.toString(),
      m.closeFactor.toString(), m.weekendHaircut.toString(), Number(m.protocolFeeBps), m.borrowCap.toString(),
      m.permissioned ? 1 : 0, m.paused ? 1 : 0, m.totalSupplyAssets.toString(), m.totalSupplyShares.toString(),
      m.totalBorrowAssets.toString(), m.totalBorrowShares.toString(), m.totalCollateral.toString(), m.lastAccrual,
    );
  }

  markets(): MarketRow[] {
    return (this.sql("SELECT * FROM markets ORDER BY rowid").all() as Row[]).map(toMarket);
  }

  market(id: string): MarketRow | null {
    const row = this.sql("SELECT * FROM markets WHERE id = ?").get(id) as Row | undefined;
    return row ? toMarket(row) : null;
  }

  // ---- positions

  upsertPosition(p: PositionRow): void {
    this.sql(
      `INSERT INTO positions (market_id, account, supply_shares, borrow_shares, collateral) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (market_id, account) DO UPDATE SET
         supply_shares = excluded.supply_shares, borrow_shares = excluded.borrow_shares, collateral = excluded.collateral`,
    ).run(p.marketId, p.account, p.supplyShares.toString(), p.borrowShares.toString(), p.collateral.toString());
  }

  positionsOf(account: string): PositionRow[] {
    return (this.sql("SELECT * FROM positions WHERE account = ?").all(account) as Row[]).map(toPosition);
  }

  /** Every position that owes something. What the liquidator watches. */
  borrowers(): PositionRow[] {
    return (this.sql("SELECT * FROM positions WHERE borrow_shares != '0'").all() as Row[]).map(toPosition);
  }

  allPositions(): PositionRow[] {
    return (this.sql("SELECT * FROM positions").all() as Row[]).map(toPosition);
  }

  // ---- prices

  insertPrice(p: PriceRow): void {
    this.sql("INSERT OR REPLACE INTO prices (feed_id, timestamp, value, source) VALUES (?, ?, ?, ?)").run(p.feedId, p.timestamp, p.value.toString(), p.source);
  }

  latestPrice(feedId: string): PriceRow | null {
    const row = this.sql("SELECT * FROM prices WHERE feed_id = ? ORDER BY timestamp DESC LIMIT 1").get(feedId) as Row | undefined;
    return row ? { feedId: text(row.feed_id), timestamp: num(row.timestamp), value: big(row.value), source: num(row.source) } : null;
  }

  /** The newest observation at or before `timestamp`. */
  priceAt(feedId: string, timestamp: number): PriceRow | null {
    const row = this.sql("SELECT * FROM prices WHERE feed_id = ? AND timestamp <= ? ORDER BY timestamp DESC LIMIT 1").get(feedId, timestamp) as Row | undefined;
    return row ? { feedId: text(row.feed_id), timestamp: num(row.timestamp), value: big(row.value), source: num(row.source) } : null;
  }

  oldestPrice(feedId: string): PriceRow | null {
    const row = this.sql("SELECT * FROM prices WHERE feed_id = ? ORDER BY timestamp ASC LIMIT 1").get(feedId) as Row | undefined;
    return row ? { feedId: text(row.feed_id), timestamp: num(row.timestamp), value: big(row.value), source: num(row.source) } : null;
  }

  priceHistory(feedId: string, since: number, limit: number): PriceRow[] {
    return (this.sql("SELECT * FROM prices WHERE feed_id = ? AND timestamp >= ? ORDER BY timestamp DESC LIMIT ?").all(feedId, since, limit) as Row[])
      .map((row) => ({ feedId: text(row.feed_id), timestamp: num(row.timestamp), value: big(row.value), source: num(row.source) }))
      .reverse();
  }

  // ---- small persistent values

  get(key: string): string | null {
    const row = this.sql("SELECT value FROM kv WHERE key = ?").get(key) as Row | undefined;
    return row ? text(row.value) : null;
  }

  set(key: string, value: string): void {
    this.sql("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }
}
