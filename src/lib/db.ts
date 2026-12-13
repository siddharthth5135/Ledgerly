import dns from "node:dns";
import pg from "pg";

dns.setDefaultResultOrder("ipv4first");

const globalForPg = globalThis as typeof globalThis & {
  __ledgerlyPool?: pg.Pool;
  __ledgerlyPoolGen?: number;
};

/** Bump when pool options change so a hot reload drops the old sockets. */
const POOL_GEN = 2;

function isRetryable(err: unknown) {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string };
  if (e.code && ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "57P01", "08003", "08006", "08001"].includes(e.code)) {
    return true;
  }
  return /connection terminated|ECONNRESET|Connection terminated|server closed the connection/i.test(e.message || "");
}

export function getPool(): pg.Pool {
  if (globalForPg.__ledgerlyPool && globalForPg.__ledgerlyPoolGen !== POOL_GEN) {
    void globalForPg.__ledgerlyPool.end().catch(() => undefined);
    globalForPg.__ledgerlyPool = undefined;
  }
  if (!globalForPg.__ledgerlyPool) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error("DATABASE_URL is not set");
    }
    const pool = new pg.Pool({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      // This network resets IPv6 to Neon. IPv4 answers in about 2s.
      max: 8,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 15_000,
      ...({ family: 4 } as pg.PoolConfig),
      keepAlive: true,
    });
    globalForPg.__ledgerlyPoolGen = POOL_GEN;
    pool.on("error", (err) => {
      console.warn("db pool:", err.message);
    });
    globalForPg.__ledgerlyPool = pool;
  }
  return globalForPg.__ledgerlyPool;
}

let warming: Promise<void> | null = null;

/** Open a few connections now. The first handshake to the database is ~2s; later queries reuse it. */
export function warmPool(): Promise<void> {
  if (!warming) {
    const pool = getPool();
    warming = Promise.all([pool.query("SELECT 1"), pool.query("SELECT 1"), pool.query("SELECT 1")])
      .then(() => undefined)
      .catch((e) => {
        warming = null;
        console.warn("db warm:", e instanceof Error ? e.message : e);
      });
    // Neon sleeps after a few quiet minutes. A light ping keeps the next click under a second.
    const timer = setInterval(() => {
      pool.query("SELECT 1").catch(() => undefined);
    }, 4 * 60 * 1000);
    timer.unref?.();
  }
  return warming;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[]
) {
  try {
    return await getPool().query<T>(text, params);
  } catch (err) {
    if (!isRetryable(err)) throw err;
    console.warn("db retry:", err instanceof Error ? err.message : err);
    return getPool().query<T>(text, params);
  }
}

export async function queryOne<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<T | null> {
  const res = await query<T>(text, params);
  return res.rows[0] ?? null;
}

export async function queryRows<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<T[]> {
  const res = await query<T>(text, params);
  return res.rows;
}
