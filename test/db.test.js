import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";

test("migrates legacy single-user devices table without losing rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speclens-db-"));
  const file = path.join(dir, "legacy.db");
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE devices (
        device_id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        os TEXT NOT NULL,
        kernel TEXT NOT NULL DEFAULT '',
        arch TEXT NOT NULL DEFAULT '',
        cpu_model TEXT NOT NULL DEFAULT '',
        cpu_cores INTEGER NOT NULL DEFAULT 0,
        memory_mib INTEGER NOT NULL DEFAULT 0,
        gpu TEXT NOT NULL DEFAULT '',
        ipv4 TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL,
        first_seen TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        report_count INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX idx_devices_updated_at ON devices(updated_at DESC);
      INSERT INTO devices (
        device_id, hostname, os, cpu_model, cpu_cores, memory_mib, payload, first_seen, updated_at, report_count
      ) VALUES (
        'legacy-1', 'laptop-lama', 'Linux', 'AMD Ryzen', 8, 8192,
        '{"device_id":"legacy-1","hostname":"laptop-lama"}',
        '2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z', 3
      );
    `);
    legacy.close();

    const db = openDb(file);
    try {
      // Legacy rows are unowned until the first account claims them.
      assert.equal(db.list("user-1").length, 0);

      const user = db.createUser({
        id: "user-1",
        username: "pemilik",
        passwordHash: "scrypt$test",
        ingestToken: "token-aaaaaaaaaaaaaaaaaaaaaaaa",
        createdAt: "2026-12-20T00:00:00.000Z",
      });
      assert.equal(user.username, "pemilik");
      assert.equal(db.findUserByUsername("PEMILIK").id, "user-1");
      assert.equal(db.claimLegacyDevices("user-1"), 1);

      const list = db.list("user-1");
      assert.equal(list.length, 1);
      assert.equal(list[0].hostname, "laptop-lama");
      assert.equal(list[0].report_count, 3);

      // Composite primary key allows the same device_id for different accounts.
      db.createUser({
        id: "user-2",
        username: "tamu",
        passwordHash: "scrypt$test",
        ingestToken: "token-bbbbbbbbbbbbbbbbbbbbbbbb",
        createdAt: "2026-12-20T00:00:00.000Z",
      });
      const report = {
        device_id: "legacy-1",
        hostname: "laptop-tamu",
        os: "Linux",
        kernel: "",
        arch: "",
        cpu: { model: "Intel", cores: 4 },
        memory_mib: 4096,
        gpu: "",
        disks: [],
        ipv4: "",
        ipv6: "",
        timestamp: "2026-12-20T00:00:00.000Z",
      };
      db.upsert("user-2", report);
      assert.equal(db.list("user-1").length, 1);
      assert.equal(db.list("user-2")[0].hostname, "laptop-tamu");
      assert.equal(db.get("user-1", "legacy-1").hostname, "laptop-lama");
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
