import test from "node:test";
import assert from "node:assert/strict";
import { validateReport, cleanText, LIMITS } from "../src/validate.js";

function validPayload(overrides = {}) {
  return {
    device_id: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    hostname: "laptop-kerja",
    os: "Ubuntu 24.04.1 LTS",
    kernel: "6.8.0-45-generic",
    arch: "x86_64",
    cpu: { model: "AMD Ryzen 5 5600H", cores: 12, physical_cores: 6, threads: 12 },
    memory_mib: 16384,
    gpu: "NVIDIA GeForce RTX 3050 Mobile",
    disks: [{ name: "nvme0n1", size: "512G", model: "Samsung PM9B1", type: "nvme" }],
    ipv4: "192.168.1.15",
    timestamp: "2026-12-19T11:49:00+07:00",
    ...overrides,
  };
}

test("accepts a complete payload and normalizes timestamp to UTC", () => {
  const result = validateReport(validPayload());
  assert.equal(result.ok, true);
  assert.equal(result.value.device_id, validPayload().device_id);
  assert.equal(result.value.hostname, "laptop-kerja");
  assert.deepEqual(result.value.cpu, {
    model: "AMD Ryzen 5 5600H",
    cores: 12,
    threads: 12,
    physical_cores: 6,
  });
  assert.equal(result.value.timestamp, "2026-12-19T04:49:00.000Z");
  assert.equal(result.value.memory_mib, 16384);
  assert.equal(result.value.disks.length, 1);
  assert.equal(result.value.disks[0].type, "nvme");
});

test("accepts the minimal PRD payload", () => {
  const result = validateReport({
    device_id: "abc12345",
    hostname: "host",
    os: "Linux",
    cpu: { model: "Generic CPU", cores: 2 },
    memory_mib: 512,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.disks, []);
  assert.equal(result.value.gpu, "");
  assert.equal(result.value.ipv4, "");
});

test("allows browser agents to omit total memory", () => {
  const result = validateReport({
    device_id: "web-1a2b3c4d",
    hostname: "Pixel 8",
    os: "Android 14",
    cpu: { model: "Tidak dapat diakses browser", cores: 8 },
    client: { type: "web", browser: "Chrome 146" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.memory_mib, 0);
  assert.equal(result.value.client.type, "web");

  const invalid = validateReport({
    device_id: "web-1a2b3c4d",
    hostname: "Pixel 8",
    os: "Android 14",
    cpu: { model: "CPU", cores: 8 },
    memory_mib: "banyak",
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.errors[0].field, "memory_mib");
});

test("normalizes optional browser client metadata", () => {
  const result = validateReport(
    validPayload({
      client: {
        type: "web",
        browser: "Chrome 146",
        platform: "Android",
        model: "Pixel 8",
        language: "id-ID",
        timezone: "Asia/Jakarta",
        pwa: true,
        touch_points: 5,
        memory_gb: 7.996,
        screen: { width: 1080, height: 2400, avail_width: 1080, avail_height: 2360, pixel_ratio: 2.625, color_depth: 24 },
        storage: { quota_bytes: 123456789, usage_bytes: 1000 },
        network: { effective_type: "4g", downlink_mbps: 10.5, rtt_ms: 50 },
        battery: { level_percent: 87, charging: true },
        user_agent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/146.0.0.0",
        injected: "drop me",
      },
    }),
  );
  assert.equal(result.ok, true);
  const client = result.value.client;
  assert.equal(client.browser, "Chrome 146");
  assert.equal(client.screen.pixel_ratio, 2.63);
  assert.equal(client.screen.width, 1080);
  assert.equal(client.storage.quota_bytes, 123456789);
  assert.equal(client.network.downlink_mbps, 10.5);
  assert.equal(client.battery.level_percent, 87);
  assert.equal(client.memory_gb, 8);
  assert.equal(client.pwa, true);
  assert.equal("injected" in client, false);

  const empty = validateReport(validPayload({ client: { bogus: true } }));
  assert.equal(empty.ok, true);
  assert.equal("client" in empty.value, false);
});

test("rejects non-object payloads", () => {
  for (const input of [null, undefined, [], "x", 42]) {
    const result = validateReport(input);
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].field, "$");
  }
});

test("rejects missing or malformed required fields", () => {
  const result = validateReport({});
  assert.equal(result.ok, false);
  const fields = result.errors.map((error) => error.field);
  assert.ok(fields.includes("device_id"));
  assert.ok(fields.includes("hostname"));
  assert.ok(fields.includes("os"));
  assert.ok(fields.includes("cpu"));
  assert.equal(fields.includes("memory_mib"), false);
});

test("rejects unsafe device_id values", () => {
  for (const id of ["abc", "../etc/passwd", "<script>", "a b c d", "a".repeat(129)]) {
    const result = validateReport(validPayload({ device_id: id }));
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(id)}`);
  }
  for (const id of ["sha256:abc123", "host_1.local-2", "A1b2C3d4"]) {
    const result = validateReport(validPayload({ device_id: id }));
    assert.equal(result.ok, true, `expected acceptance for ${JSON.stringify(id)}`);
  }
});

test("validates cpu, memory and ipv4 ranges", () => {
  assert.equal(validateReport(validPayload({ cpu: { model: "", cores: 0 } })).ok, false);
  assert.equal(validateReport(validPayload({ memory_mib: 0 })).ok, false);
  assert.equal(validateReport(validPayload({ memory_mib: -5 })).ok, false);
  assert.equal(validateReport(validPayload({ ipv4: "999.1.1.1" })).ok, false);
  assert.equal(validateReport(validPayload({ ipv4: "<script>" })).ok, false);
  assert.equal(validateReport(validPayload({ ipv4: "" })).ok, true);
  assert.equal(validateReport(validPayload({ timestamp: "not-a-date" })).ok, false);
  assert.equal(validateReport(validPayload({ timestamp: "1999-01-01T00:00:00Z" })).ok, false);
});

test("drops unknown keys and sanitizes text", () => {
  const result = validateReport(
    validPayload({
      untouched: "should-not-survive",
      hostname: "  host\u0000name\nwith\tcontrol  ",
      gpu: "x".repeat(500),
      disks: [
        { name: "sda", size: "1T", model: "Disk", secret: "nope" },
        { name: "", size: "1T" },
        "not-an-object",
      ],
      cpu: { model: "CPU", cores: 4, extra: true },
    }),
  );
  assert.equal(result.ok, true);
  assert.equal("untouched" in result.value, false);
  assert.equal(result.value.hostname, "host name with control");
  assert.equal(result.value.gpu.length, LIMITS.gpu);
  assert.equal(result.value.disks.length, 1);
  assert.equal("secret" in result.value.disks[0], false);
  assert.equal("extra" in result.value.cpu, false);

  const many = validateReport(
    validPayload({
      disks: Array.from({ length: 80 }, (_, i) => ({ name: `d${i}` })),
    }),
  );
  assert.equal(many.ok, true);
  assert.equal(many.value.disks.length, LIMITS.disks);
});

test("cleanText strips control characters and truncates", () => {
  assert.equal(cleanText("  a\u0000b\u001fc\u007f  ", 10), "a b c");
  assert.equal(cleanText("abcdefghij", 4), "abcd");
  assert.equal(cleanText(123, 10), "");
  assert.equal(cleanText("a\nb\tc", 100), "a b c");
});
