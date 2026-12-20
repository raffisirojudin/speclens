import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  ingest_token  TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
`;

function devicesTableSql(name) {
  return `
CREATE TABLE IF NOT EXISTS ${name} (
  user_id      TEXT NOT NULL DEFAULT '',
  device_id    TEXT NOT NULL,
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
  report_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, device_id)
);`;
}

const DEVICE_INDEX_SQL =
  "CREATE INDEX IF NOT EXISTS idx_devices_user_updated ON devices(user_id, updated_at DESC);";

/**
 * Create the devices table, or migrate the legacy single-user table
 * (device_id PRIMARY KEY, no user_id) so existing reports are preserved as
 * unowned rows that the first registered account can claim.
 */
function ensureDevicesSchema(db) {
  const exists = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'devices'")
    .get();

  if (!exists) {
    db.exec(devicesTableSql("devices"));
    db.exec(DEVICE_INDEX_SQL);
    return;
  }

  const columns = db.prepare("PRAGMA table_info(devices)").all();
  const pkColumns = columns.filter((column) => column.pk > 0);
  const hasCompositePk =
    pkColumns.length === 2 &&
    columns.some((column) => column.name === "user_id" && column.pk === 1) &&
    columns.some((column) => column.name === "device_id" && column.pk === 2);

  if (hasCompositePk) {
    db.exec(DEVICE_INDEX_SQL);
    return;
  }

  const hasUserId = columns.some((column) => column.name === "user_id");
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.exec("DROP TABLE IF EXISTS devices_migrating;");
    db.exec(devicesTableSql("devices_migrating"));
    db.exec(`
      INSERT INTO devices_migrating (
        user_id, device_id, hostname, os, kernel, arch, cpu_model, cpu_cores,
        memory_mib, gpu, ipv4, payload, first_seen, updated_at, report_count
      )
      SELECT ${hasUserId ? "user_id" : "''"}, device_id, hostname, os, kernel, arch, cpu_model,
             cpu_cores, memory_mib, gpu, ipv4, payload, first_seen, updated_at, report_count
      FROM devices;
    `);
    db.exec("DROP TABLE devices;");
    db.exec("ALTER TABLE devices_migrating RENAME TO devices;");
    db.exec(DEVICE_INDEX_SQL);
    db.exec("COMMIT;");
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
}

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
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(AUTH_SCHEMA);
  ensureDevicesSchema(db);

  const upsertStmt = db.prepare(`
    INSERT INTO devices (
      user_id, device_id, hostname, os, kernel, arch, cpu_model, cpu_cores,
      memory_mib, gpu, ipv4, payload, first_seen, updated_at, report_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(user_id, device_id) DO UPDATE SET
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
    WHERE user_id = ?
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

  const getStmt = db.prepare("SELECT * FROM devices WHERE user_id = ? AND device_id = ?");
  const deleteStmt = db.prepare("DELETE FROM devices WHERE user_id = ? AND device_id = ?");
  const statsStmt = db.prepare(`
    SELECT COUNT(*) AS devices,
           COALESCE(SUM(memory_mib), 0) AS memory_mib,
           MAX(updated_at) AS last_scan
    FROM devices
    WHERE user_id = ?
  `);

  const createUserStmt = db.prepare(`
    INSERT INTO users (id, username, password_hash, ingest_token, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const findUserByIdStmt = db.prepare("SELECT * FROM users WHERE id = ?");
  const findUserByUsernameStmt = db.prepare("SELECT * FROM users WHERE username = ?");
  const findUserByTokenStmt = db.prepare("SELECT * FROM users WHERE ingest_token = ?");
  const updateTokenStmt = db.prepare("UPDATE users SET ingest_token = ? WHERE id = ?");
  const countUsersStmt = db.prepare("SELECT COUNT(*) AS count FROM users");
  const claimLegacyStmt = db.prepare("UPDATE devices SET user_id = ? WHERE user_id = ''");

  const createSessionStmt = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
  `);
  const findSessionStmt = db.prepare("SELECT * FROM sessions WHERE token_hash = ?");
  const deleteSessionStmt = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
  const deleteExpiredSessionsStmt = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");

  return {
    /** @param {string} userId @param {object} report Validated report. */
    upsert(userId, report) {
      const row = upsertStmt.get(
        userId,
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

    list(userId) {
      return listStmt.all(userId).map((row) => {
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

    get(userId, deviceId) {
      const row = getStmt.get(userId, deviceId);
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

    remove(userId, deviceId) {
      const result = deleteStmt.run(userId, deviceId);
      return result.changes > 0;
    },

    stats(userId) {
      return statsStmt.get(userId);
    },

    /* ------------------------------------------------------------ users */

    createUser({ id, username, passwordHash, ingestToken, createdAt }) {
      createUserStmt.run(id, username, passwordHash, ingestToken, createdAt);
      return findUserByIdStmt.get(id);
    },

    findUserById(id) {
      return findUserByIdStmt.get(id) ?? null;
    },

    findUserByUsername(username) {
      return findUserByUsernameStmt.get(username) ?? null;
    },

    findUserByIngestToken(token) {
      return findUserByTokenStmt.get(token) ?? null;
    },

    updateIngestToken(userId, token) {
      return updateTokenStmt.run(token, userId).changes > 0;
    },

    countUsers() {
      return countUsersStmt.get().count;
    },

    /** Give pre-account reports to the first registered account. */
    claimLegacyDevices(userId) {
      return claimLegacyStmt.run(userId).changes;
    },

    /* --------------------------------------------------------- sessions */

    createSession({ tokenHash, userId, createdAt, expiresAt }) {
      createSessionStmt.run(tokenHash, userId, createdAt, expiresAt);
    },

    findSession(tokenHash) {
      return findSessionStmt.get(tokenHash) ?? null;
    },

    deleteSession(tokenHash) {
      return deleteSessionStmt.run(tokenHash).changes > 0;
    },

    deleteExpiredSessions(nowIso) {
      return deleteExpiredSessionsStmt.run(nowIso).changes;
    },

    close() {
      db.close();
    },
  };
}
