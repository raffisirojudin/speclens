import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS devices (
  device_id    TEXT PRIMARY KEY,
  hostname     TEXT NOT NULL,
  os           TEXT NOT NULL,
  kernel       TEXT NOT NULL DEFAULT '',
  arch         TEXT NOT NULL DEFAULT '',
  cpu_model    TEXT NOT NULL DEFAULT '',
  cpu_cores    INTEGER NOT NULL DEFAULT 0,
  memory_mib   INTEGER NOT NULL DEFAULT 0,
  gpu          TEXT NOT NULL DEFAULT '',
  ipv4         TEXT NOT NULL DEFAULT '',
  payload      TEXT NOT NULL,
  first_seen   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  report_count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_devices_updated_at ON devices(updated_at DESC);
`;

/**
 * Open (and migrate) the SQLite database.
 * @param {string} file Absolute path or ":memory:".
 */
export function openDb(file) {
  if (file !== ":memory:") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);

  const upsertStmt = db.prepare(`
    INSERT INTO devices (
      device_id, hostname, os, kernel, arch, cpu_model, cpu_cores,
      memory_mib, gpu, ipv4, payload, first_seen, updated_at, report_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(device_id) DO UPDATE SET
      hostname = excluded.hostname,
      os = excluded.os,
      kernel = excluded.kernel,
      arch = excluded.arch,
      cpu_model = excluded.cpu_model,
      cpu_cores = excluded.cpu_cores,
      memory_mib = excluded.memory_mib,
      gpu = excluded.gpu,
      ipv4 = excluded.ipv4,
      payload = excluded.payload,
      updated_at = excluded.updated_at,
      report_count = devices.report_count + 1
    RETURNING first_seen, updated_at, report_count
  `);

  const listStmt = db.prepare(`
    SELECT device_id, hostname, os, kernel, arch, cpu_model, cpu_cores,
           memory_mib, gpu, ipv4, payload, first_seen, updated_at, report_count
    FROM devices
    ORDER BY updated_at DESC
  `);

  function clientSummary(payloadText) {
    try {
      const client = JSON.parse(payloadText)?.client;
      if (!client || typeof client !== "object") return undefined;
      const summary = {};
      for (const key of ["type", "browser", "model"]) {
        if (typeof client[key] === "string" && client[key]) summary[key] = client[key];
      }
      return Object.keys(summary).length > 0 ? summary : undefined;
    } catch {
      return undefined;
    }
  }

  const getStmt = db.prepare("SELECT * FROM devices WHERE device_id = ?");
  const deleteStmt = db.prepare("DELETE FROM devices WHERE device_id = ?");
  const statsStmt = db.prepare(`
    SELECT COUNT(*) AS devices,
           COALESCE(SUM(memory_mib), 0) AS memory_mib,
           MAX(updated_at) AS last_scan
    FROM devices
  `);

  return {
    /** @param {object} report Validated report. */
    upsert(report) {
      const row = upsertStmt.get(
        report.device_id,
        report.hostname,
        report.os,
        report.kernel,
        report.arch,
        report.cpu.model,
        report.cpu.cores,
        report.memory_mib,
        report.gpu,
        report.ipv4,
        JSON.stringify(report),
        report.timestamp,
        report.timestamp,
      );
      return {
        first_seen: row.first_seen,
        updated_at: row.updated_at,
        report_count: row.report_count,
      };
    },

    list() {
      return listStmt.all().map((row) => {
        const client = clientSummary(row.payload);
        return {
          device_id: row.device_id,
          hostname: row.hostname,
          os: row.os,
          kernel: row.kernel,
          arch: row.arch,
          cpu: { model: row.cpu_model, cores: row.cpu_cores },
          memory_mib: row.memory_mib,
          gpu: row.gpu,
          ipv4: row.ipv4,
          ...(client ? { client } : {}),
          first_seen: row.first_seen,
          updated_at: row.updated_at,
          report_count: row.report_count,
        };
      });
    },

    get(deviceId) {
      const row = getStmt.get(deviceId);
      if (!row) return null;
      let payload;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        payload = null;
      }
      return {
        ...payload,
        first_seen: row.first_seen,
        updated_at: row.updated_at,
        report_count: row.report_count,
      };
    },

    remove(deviceId) {
      const result = deleteStmt.run(deviceId);
      return result.changes > 0;
    },

    stats() {
      return statsStmt.get();
    },

    close() {
      db.close();
    },
  };
}
