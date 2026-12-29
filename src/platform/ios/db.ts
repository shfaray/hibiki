// The database on iOS: SQLite compiled to WebAssembly (sql.js) over the app's own file, with
// drizzle's sqlite-proxy driver on top - the same schema, migrations and query shape as Android.
// The database is small (a library and its history), so it lives in memory while open and is
// written back to the file shortly after a change, and at once when the page is hidden or closed.
import initSqlJs, { type Database } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "../../core/db/schema";
import { applyMigrations, type MigrationJournal } from "../../core/db/migrate";
import type { DbPort, HibikiDatabase } from "../types";
import journal from "../../core/db/migrations/meta/_journal.json";
import { iosFiles } from "./files";

const migrationFiles = import.meta.glob<string>("../../core/db/migrations/*.sql", { query: "?raw", import: "default", eager: true });
const SAVE_DELAY_MS = 250;

function sqlByTag(): Record<string, string> {
  const byTag: Record<string, string> = {};
  for (const [path, text] of Object.entries(migrationFiles)) {
    byTag[path.split("/").pop()!.replace(/\.sql$/, "")] = text;
  }
  return byTag;
}

async function sha256Hex(text: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // A capacitor:// page is not a secure context, so WebCrypto is absent. The migration table's
  // hash is only written, never compared (applyMigrations goes by created_at), so a stable local
  // digest is enough here.
  let a = 0x811c9dc5;
  let b = 0x1000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b + code, 0x85ebca6b);
  }
  const part = [a, b, Math.imul(a, 0x9e3779b1), Math.imul(b, 0xc2b2ae35)]
    .map((value) => (value >>> 0).toString(16).padStart(8, "0"))
    .join("");
  return part + part;
}

type BindValue = number | string | Uint8Array | null;

function bindable(value: unknown): BindValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") return value;
  if (value instanceof Uint8Array) return value;
  return String(value);
}

export function createIosDb(databasePath: string): DbPort & { migrate(): Promise<number> } {
  let opening: Promise<Database> | null = null;
  let saving: ReturnType<typeof setTimeout> | null = null;
  let writing: Promise<void> = Promise.resolve();

  const save = (db: Database): Promise<void> => {
    const bytes = db.export();
    writing = writing.then(() => iosFiles.writeBytes(databasePath, bytes)).catch(() => undefined);
    return writing;
  };

  const scheduleSave = (db: Database) => {
    if (saving !== null) clearTimeout(saving);
    saving = setTimeout(() => {
      saving = null;
      void save(db);
    }, SAVE_DELAY_MS);
  };

  const open = async (): Promise<Database> => {
    const SQL = await initSqlJs({ locateFile: () => wasmUrl });
    const bytes = (await iosFiles.exists(databasePath)) ? await iosFiles.readBytes(databasePath) : null;
    return bytes ? new SQL.Database(bytes) : new SQL.Database();
  };

  const ensureOpen = () => (opening ??= open());

  const query = async (sql: string, params: unknown[]): Promise<unknown[][]> => {
    const db = await ensureOpen();
    const statement = db.prepare(sql);
    try {
      if (params.length > 0) statement.bind(params.map(bindable));
      const rows: unknown[][] = [];
      while (statement.step()) rows.push(statement.get() as unknown[]);
      scheduleSave(db);
      return rows;
    } finally {
      statement.free();
    }
  };

  const db = drizzle(
    async (sql, params, method) => {
      const rows = await query(sql, params as unknown[]);
      // sqlite-proxy's contract: "get" answers with the one row itself (undefined when there is none).
      if (method === "get") return { rows: rows[0] };
      return { rows };
    },
    { schema },
  ) as unknown as HibikiDatabase;

  // A page going away is the last chance to write what is in memory: a phone can kill a hidden
  // WebView without another tick.
  const flushOnHide = () => {
    if (document.visibilityState === "hidden" && opening) void opening.then(save).catch(() => undefined);
  };
  document.addEventListener("visibilitychange", flushOnHide);
  window.addEventListener("pagehide", () => {
    if (opening) void opening.then(save).catch(() => undefined);
  });

  return {
    get: () => db,
    async checkpoint() {
      const value = await ensureOpen();
      if (saving !== null) {
        clearTimeout(saving);
        saving = null;
      }
      await save(value);
    },
    async close() {
      if (!opening) return;
      const value = await opening.catch(() => null);
      opening = null;
      if (!value) return;
      if (saving !== null) {
        clearTimeout(saving);
        saving = null;
      }
      await save(value);
      value.close();
    },
    async migrate() {
      const value = await ensureOpen();
      const applied = await applyMigrations(
        journal as MigrationJournal,
        sqlByTag(),
        {
          exec: async (sql) => {
            value.exec(sql);
            scheduleSave(value);
          },
          values: async (sql) => query(sql, []),
        },
        sha256Hex,
      );
      if (applied > 0) {
        if (saving !== null) clearTimeout(saving);
        saving = null;
        await save(value);
      }
      return applied;
    },
  };
}
