import path from "node:path";
import fs from "node:fs";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { Pool } from "pg";
import * as schema from "./schema";
import { ensureSchema } from "./bootstrap";

export type TwiggyDb = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

type DbState = {
  db: TwiggyDb;
  kind: "pg" | "pglite";
  close: () => Promise<void>;
};

const globalForDb = globalThis as unknown as {
  __twiggyDbPromise?: Promise<DbState>;
  __twiggyTestDb?: TwiggyDb | null;
};

async function createDbState(): Promise<DbState> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    const pool = new Pool({
      connectionString: databaseUrl,
      max: Number(process.env.PG_POOL_MAX ?? "10"),
    });
    const db = drizzlePg(pool, { schema });
    return {
      db,
      kind: "pg",
      close: async () => {
        await pool.end();
      },
    };
  }

  const [{ PGlite }, { drizzle: drizzlePglite }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("drizzle-orm/pglite"),
  ]);

  const pgliteDir = process.env.PGLITE_DIR?.trim() || ".data/pglite";
  if (pgliteDir !== "memory://") {
    const resolved = path.resolve(/*turbopackIgnore: true*/ process.cwd(), pgliteDir);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const client = new PGlite(resolved);
    await client.waitReady;
    const db = drizzlePglite(client, { schema });
    await ensureSchema(db);
    return {
      db,
      kind: "pglite",
      close: async () => {
        await client.close();
      },
    };
  }

  const client = new PGlite();
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  await ensureSchema(db);
  return {
    db,
    kind: "pglite",
    close: async () => {
      await client.close();
    },
  };
}

export function setTestDb(db: TwiggyDb | null): void {
  globalForDb.__twiggyTestDb = db;
}

export async function getDb(): Promise<TwiggyDb> {
  if (globalForDb.__twiggyTestDb) {
    return globalForDb.__twiggyTestDb;
  }
  if (!globalForDb.__twiggyDbPromise) {
    globalForDb.__twiggyDbPromise = createDbState();
  }
  const state = await globalForDb.__twiggyDbPromise;
  return state.db;
}

export async function closeDb(): Promise<void> {
  if (globalForDb.__twiggyDbPromise) {
    const state = await globalForDb.__twiggyDbPromise;
    globalForDb.__twiggyDbPromise = undefined;
    await state.close();
  }
}

export async function createInMemoryDb(): Promise<{
  db: TwiggyDb;
  close: () => Promise<void>;
}> {
  const [{ PGlite }, { drizzle: drizzlePglite }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("drizzle-orm/pglite"),
  ]);
  const client = new PGlite();
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  await ensureSchema(db);
  return {
    db,
    close: async () => {
      await client.close();
    },
  };
}

export { schema };
