import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AuditEvent, Settings, StressRun } from "./types.js";

const DEFAULT_DB = fileURLToPath(new URL("../../data/nexusforge.db", import.meta.url));

export class Store {
  private readonly db: DatabaseSync;

  constructor(file = process.env.NF_DB_PATH ?? DEFAULT_DB) {
    const resolved = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
    mkdirSync(path.dirname(resolved), { recursive: true });
    this.db = new DatabaseSync(resolved);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        workload_id TEXT,
        host TEXT
      );
      CREATE INDEX IF NOT EXISTS audit_ts ON audit_events(ts DESC);
      CREATE TABLE IF NOT EXISTS stress_runs (
        id TEXT PRIMARY KEY,
        started_at INTEGER NOT NULL,
        status TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS stress_started ON stress_runs(started_at DESC);
    `);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  getSettings(): Partial<Settings> | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get("settings") as { value?: string } | undefined;
    if (!row?.value) return undefined;
    try {
      return JSON.parse(row.value) as Partial<Settings>;
    } catch {
      return undefined;
    }
  }

  saveSettings(settings: Settings): void {
    this.db
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .run("settings", JSON.stringify(settings), Date.now());
  }

  insertAudit(event: AuditEvent): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO audit_events (id, ts, category, severity, actor, action, detail, workload_id, host) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(event.id, event.ts, event.category, event.severity, event.actor, event.action, event.detail, event.workloadId ?? null, event.host ?? null);
  }

  listAudit(limit = 250): AuditEvent[] {
    const rows = this.db.prepare("SELECT * FROM audit_events ORDER BY ts DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      ts: Number(row.ts),
      category: row.category as AuditEvent["category"],
      severity: row.severity as AuditEvent["severity"],
      actor: String(row.actor),
      action: String(row.action),
      detail: String(row.detail),
      ...(row.workload_id ? { workloadId: String(row.workload_id) } : {}),
      ...(row.host ? { host: String(row.host) } : {}),
    }));
  }

  trimAudit(keep = 2000): void {
    try {
      this.db.exec(`DELETE FROM audit_events WHERE id NOT IN (SELECT id FROM audit_events ORDER BY ts DESC LIMIT ${Math.max(100, keep)})`);
    } catch {
      // non-fatal
    }
  }

  saveStressRun(run: StressRun): void {
    this.db
      .prepare(
        "INSERT INTO stress_runs (id, started_at, status, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, json = excluded.json",
      )
      .run(run.id, run.startedAt, run.status, JSON.stringify(run));
  }

  listStressRuns(limit = 6): StressRun[] {
    const rows = this.db.prepare("SELECT json FROM stress_runs ORDER BY started_at DESC LIMIT ?").all(limit) as { json: string }[];
    const runs: StressRun[] = [];
    for (const row of rows) {
      try {
        runs.push(JSON.parse(row.json) as StressRun);
      } catch {
        // skip a corrupt archive row
      }
    }
    return runs;
  }
}
