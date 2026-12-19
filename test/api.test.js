import test from "node:test";
import assert from "node:assert/strict";
import { createApp, applyRemoteIpv4 } from "../server.js";

function sample(overrides = {}) {
  return {
    device_id: "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    hostname: "laptop-kerja",
    os: "Ubuntu 24.04.1 LTS",
    kernel: "6.8.0-45-generic",
    arch: "x86_64",
    cpu: { model: "AMD Ryzen 5 5600H", cores: 12 },
    memory_mib: 16384,
    gpu: "NVIDIA GeForce RTX 3050 Mobile",
    disks: [{ name: "nvme0n1", size: "512G", model: "Samsung PM9B1" }],
    ipv4: "192.168.1.15",
    timestamp: "2026-12-19T11:49:00+07:00",
    ...overrides,
  };
}

async function startApp(options = {}) {
  const { server } = createApp({ dbPath: ":memory:", quiet: true, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const request = (path, init) => fetch(`${base}${path}`, init);
  const postReport = (body, headers = {}) =>
    request("/api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  return {
    base,
    request,
    postReport,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test("health endpoint responds", async () => {
  const app = await startApp();
  try {
    const res = await app.request("/api/health");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.name, "speclens");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'/);
  } finally {
    await app.close();
  }
});

test("report lifecycle: create, upsert, list, detail, delete", async () => {
  const app = await startApp();
  try {
    const created = await app.postReport(sample());
    assert.equal(created.status, 200);
    const createdBody = await created.json();
    assert.equal(createdBody.ok, true);
    assert.equal(createdBody.report_count, 1);
    assert.equal(createdBody.updated_at, "2026-12-19T04:49:00.000Z");

    const listRes = await app.request("/api/devices");
    const list = await listRes.json();
    assert.equal(list.devices.length, 1);
    assert.equal(list.devices[0].hostname, "laptop-kerja");
    assert.equal(list.devices[0].cpu.model, "AMD Ryzen 5 5600H");
    assert.equal(list.stats.devices, 1);
    assert.equal(list.stats.memory_mib, 16384);

    // Second report with upgraded RAM updates the device and bumps report_count.
    const updated = await app.postReport(
      sample({ memory_mib: 32768, timestamp: "2026-12-19T12:30:00+07:00" }),
    );
    const updatedBody = await updated.json();
    assert.equal(updatedBody.report_count, 2);
    assert.equal(updatedBody.first_seen, "2026-12-19T04:49:00.000Z");
    assert.equal(updatedBody.updated_at, "2026-12-19T05:30:00.000Z");

    const detailRes = await app.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
    );
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.device.memory_mib, 32768);
    assert.equal(detail.device.report_count, 2);
    assert.equal(detail.device.hostname, "laptop-kerja");
    assert.equal(detail.device.disks[0].name, "nvme0n1");

    const delRes = await app.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
      { method: "DELETE" },
    );
    assert.equal(delRes.status, 204);

    const missing = await app.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
    );
    assert.equal(missing.status, 404);
    const missingDelete = await app.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
      { method: "DELETE" },
    );
    assert.equal(missingDelete.status, 404);

    const emptyList = await (await app.request("/api/devices")).json();
    assert.equal(emptyList.devices.length, 0);
  } finally {
    await app.close();
  }
});

test("rejects invalid payloads with 400 and field details", async () => {
  const app = await startApp();
  try {
    const res = await app.postReport({ device_id: "bad id", hostname: "", memory_mib: -1 });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, "invalid_payload");
    const fields = body.error.details.map((d) => d.field);
    assert.ok(fields.includes("device_id"));
    assert.ok(fields.includes("hostname"));
    assert.ok(fields.includes("memory_mib"));
    assert.ok(fields.includes("cpu"));

    const malformed = await app.postReport("{not json");
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, "invalid_json");

    const wrongType = await app.request("/api/report", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(sample()),
    });
    assert.equal(wrongType.status, 415);
  } finally {
    await app.close();
  }
});

test("enforces the 100 KB payload limit", async () => {
  const app = await startApp();
  try {
    const huge = JSON.stringify(sample({ gpu: "x".repeat(101 * 1024) }));
    const res = await app.postReport(huge);
    assert.equal(res.status, 413);
    const body = await res.json();
    assert.equal(body.error.code, "payload_too_large");
  } finally {
    await app.close();
  }
});

test("rate limits the report endpoint per client", async () => {
  const app = await startApp({ reportRateMax: 2 });
  try {
    assert.equal((await app.postReport(sample())).status, 200);
    assert.equal((await app.postReport(sample())).status, 200);
    const limited = await app.postReport(sample());
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    const body = await limited.json();
    assert.equal(body.error.code, "rate_limited");
  } finally {
    await app.close();
  }
});

test("accepts browser reports and exposes mobile client metadata", async () => {
  const app = await startApp();
  try {
    const payload = sample({
      device_id: "web-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      hostname: "Pixel 8",
      os: "Android 14",
      kernel: "",
      arch: "arm64",
      cpu: { model: "Tidak dapat diakses browser", cores: 8 },
      gpu: "Adreno (TM) 740",
      disks: [],
      ipv4: "",
      client: {
        type: "web",
        browser: "Chrome 146",
        platform: "Android",
        model: "Pixel 8",
        language: "id-ID",
        timezone: "Asia/Jakarta",
        pwa: false,
        touch_points: 5,
        memory_gb: 8,
        screen: { width: 1080, height: 2400, pixel_ratio: 2.63, color_depth: 24 },
        storage: { quota_bytes: 268435456, usage_bytes: 0 },
        network: { effective_type: "4g", downlink_mbps: 10, rtt_ms: 50 },
        battery: { level_percent: 87, charging: true },
      },
    });
    delete payload.memory_mib;

    const created = await app.postReport(payload);
    assert.equal(created.status, 200);
    assert.equal((await created.json()).ok, true);

    const list = await (await app.request("/api/devices")).json();
    assert.equal(list.devices.length, 1);
    assert.equal(list.devices[0].memory_mib, 0);
    assert.deepEqual(list.devices[0].client, {
      type: "web",
      browser: "Chrome 146",
      model: "Pixel 8",
    });
    assert.equal(list.stats.memory_mib, 0);

    const detail = await (await app.request(`/api/devices/${encodeURIComponent(payload.device_id)}`)).json();
    assert.equal(detail.device.client.screen.width, 1080);
    assert.equal(detail.device.client.memory_gb, 8);
    assert.equal(detail.device.client.battery.charging, true);
    assert.equal(detail.device.ipv4, ""); // loopback requests are never stored as the device IP
  } finally {
    await app.close();
  }
});

test("fills a missing report IPv4 from a non-loopback requester address", () => {
  const base = sample();
  const request = { ...base, ipv4: "" };

  assert.equal(applyRemoteIpv4(request, "::ffff:192.168.1.23").ipv4, "192.168.1.23");
  assert.equal(applyRemoteIpv4(request, "192.168.1.23").ipv4, "192.168.1.23");
  assert.equal(base.ipv4, "192.168.1.15"); // original object is untouched

  assert.equal(applyRemoteIpv4({ ...base, ipv4: "10.0.0.5" }, "192.168.1.23").ipv4, "10.0.0.5");
  assert.equal(applyRemoteIpv4(request, "127.0.0.1").ipv4, "");
  assert.equal(applyRemoteIpv4(request, "::1").ipv4, "");
  assert.equal(applyRemoteIpv4(request, "not-an-ip").ipv4, "");
  assert.equal(applyRemoteIpv4(request, "0.0.0.0").ipv4, "");
  assert.equal(applyRemoteIpv4(null, "192.168.1.23"), null);
  assert.deepEqual(applyRemoteIpv4([1, 2], "192.168.1.23"), [1, 2]);
});

test("serves the mobile agent PWA shell and its QR endpoint", async () => {
  const app = await startApp();
  try {
    for (const path of ["/mobile", "/m"]) {
      const page = await app.request(path);
      assert.equal(page.status, 200, path);
      const html = await page.text();
      assert.match(html, /manifest\.webmanifest/);
      assert.match(html, /\/assets\/mobile\.js/);
      assert.match(html, /Scan perangkat ini/);
    }

    const manifestRes = await app.request("/manifest.webmanifest");
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get("content-type") ?? "", /application\/manifest\+json/);
    const manifest = await manifestRes.json();
    assert.equal(manifest.start_url, "/mobile");
    assert.equal(manifest.display, "standalone");
    assert.ok(manifest.icons.some((icon) => icon.sizes === "192x192"));
    assert.ok(manifest.icons.some((icon) => icon.sizes === "512x512" && icon.purpose === "maskable"));

    const sw = await app.request("/sw.js");
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get("content-type") ?? "", /javascript/);
    assert.match(await sw.text(), /speclens-shell/);

    const icon = await app.request("/assets/icon-192.png");
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get("content-type"), "image/png");

    const qr = await app.request(`/api/qr.svg?text=${encodeURIComponent("http://192.168.1.9:3000/mobile")}`);
    assert.equal(qr.status, 200);
    assert.match(qr.headers.get("content-type") ?? "", /image\/svg\+xml/);
    const svg = await qr.text();
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /shape-rendering="crispEdges"/);

    assert.equal((await app.request("/api/qr.svg")).status, 400);
    const tooLong = await app.request(`/api/qr.svg?text=${"x".repeat(214)}`);
    assert.equal(tooLong.status, 400);
    assert.equal((await tooLong.json()).error.code, "payload_too_large");
    const max = await app.request(`/api/qr.svg?text=${"x".repeat(213)}`);
    assert.equal(max.status, 200);
  } finally {
    await app.close();
  }
});

test("serves the dashboard, detail page and agent one-liners", async () => {
  const app = await startApp();
  try {
    const home = await app.request("/");
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type") ?? "", /text\/html/);
    const homeHtml = await home.text();
    assert.match(homeHtml, /SpecLens/);
    assert.match(homeHtml, /Add New Device/);

    const detail = await app.request("/device/sha256%3Aabc");
    assert.equal(detail.status, 200);
    assert.match(await detail.text(), /Detail Perangkat/);

    const css = await app.request("/assets/app.css");
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);

    const sh = await app.request("/install.sh");
    assert.equal(sh.status, 200);
    const shText = await sh.text();
    assert.match(shText, /SERVER_URL="\$\{SPECLENS_URL:-http:\/\/127\.0\.0\.1:\d+\}"/);
    assert.match(shText, /\/api\/report/);
    assert.equal(shText.includes("__SPECLENS_URL__"), false);

    const ps1 = await app.request("/install.ps1");
    assert.equal(ps1.status, 200);
    const ps1Text = await ps1.text();
    assert.match(ps1Text, /'http:\/\/127\.0\.0\.1:\d+'/);
    assert.match(ps1Text, /\$ServerUrl\/api\/report/);
    assert.equal(ps1Text.includes("__SPECLENS_URL__"), false);

    const commands = await (await app.request("/api/install-commands")).json();
    assert.match(commands.unix, /^curl -fsSL http:\/\/127\.0\.0\.1:\d+\/install\.sh \| bash$/);
    assert.match(commands.windows, /^irm http:\/\/127\.0\.0\.1:\d+\/install\.ps1 \| iex$/);
    assert.match(commands.unix_dry, /--dry-run$/);
    assert.match(commands.mobile, /^http:\/\/[^/]+:\d+\/mobile$/);

    const homeHtml2 = await (await app.request("/")).text();
    assert.match(homeHtml2, /tabMobile/);
    assert.match(homeHtml2, /panelMobile/);

    const traversal = await app.request("/assets/..%2f..%2fserver.js");
    assert.equal(traversal.status, 404);
    const missing = await app.request("/nope");
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});
