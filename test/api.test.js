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

  const request = (path, init = {}) => {
    const headers = { ...(init.headers ?? {}) };
    if (init.cookie) headers.Cookie = init.cookie;
    delete init.cookie;
    return fetch(`${base}${path}`, { ...init, headers });
  };
  const postReport = (body, headers = {}) =>
    fetch(`${base}/api/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  async function registerUser(username = "tester", password = "password123", extra = {}) {
    const res = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, ...extra }),
    });
    const body = await res.json();
    const setCookie = res.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0];
    return { res, body, setCookie, cookie, token: body.user?.ingest_token, user: body.user };
  }

  async function createAccount(username = "tester", password = "password123", extra = {}) {
    const reg = await registerUser(username, password, extra);
    return {
      ...reg,
      request: (path, init = {}) => request(path, { ...init, cookie: reg.cookie }),
      postReport: (body, headers = {}) =>
        postReport(body, { Authorization: `Bearer ${reg.token}`, ...headers }),
    };
  }

  return {
    base,
    request,
    postReport,
    registerUser,
    createAccount,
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

test("accounts: register, session cookie, me, login and logout", async () => {
  const app = await startApp();
  try {
    const reg = await app.registerUser("Rafi", "rahasia123");
    assert.equal(reg.res.status, 201);
    assert.equal(reg.body.user.username, "Rafi");
    assert.match(reg.token, /^[A-Za-z0-9_-]{20,}$/);
    assert.equal(reg.body.user.password, undefined);
    assert.equal(reg.body.user.password_hash, undefined);
    assert.match(reg.setCookie, /speclens_session=/);
    assert.match(reg.setCookie, /HttpOnly/);
    assert.match(reg.setCookie, /SameSite=Lax/);
    assert.match(reg.setCookie, /Max-Age=2592000/);
    assert.equal(reg.setCookie.includes("Secure"), false);

    const me = await app.request("/api/auth/me", { cookie: reg.cookie });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.username, "Rafi");

    const unauth = await app.request("/api/auth/me");
    assert.equal(unauth.status, 401);

    const duplicate = await app.registerUser("rafi", "rahasia123");
    assert.equal(duplicate.res.status, 409);
    assert.equal(duplicate.body.error.code, "username_taken");

    const badUsername = await app.registerUser("x", "rahasia123");
    assert.equal(badUsername.res.status, 400);
    assert.equal(badUsername.body.error.code, "invalid_input");

    const shortPassword = await app.registerUser("tester2", "123");
    assert.equal(shortPassword.res.status, 400);

    const wrong = await fetch(`${app.base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "Rafi", password: "salah123" }),
    });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).error.code, "invalid_credentials");

    const login = await fetch(`${app.base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "rafi", password: "rahasia123" }),
    });
    assert.equal(login.status, 200);
    const loginCookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    assert.match(loginCookie, /^speclens_session=/);

    const logout = await app.request("/api/auth/logout", { method: "POST", cookie: loginCookie });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0/);

    const afterLogout = await app.request("/api/auth/me", { cookie: loginCookie });
    assert.equal(afterLogout.status, 401);
  } finally {
    await app.close();
  }
});

test("registration can be disabled or require an invite code", async () => {
  const disabled = await startApp({ allowRegistration: false });
  try {
    const res = await disabled.registerUser("tester", "password123");
    assert.equal(res.res.status, 403);
    assert.equal(res.body.error.code, "registration_disabled");
    const config = await (await disabled.request("/api/auth/config")).json();
    assert.equal(config.allow_registration, false);
  } finally {
    await disabled.close();
  }

  const coded = await startApp({ registrationCode: "masuk-2026" });
  try {
    const config = await (await coded.request("/api/auth/config")).json();
    assert.equal(config.registration_code_required, true);

    const missing = await coded.registerUser("tester", "password123");
    assert.equal(missing.res.status, 403);
    assert.equal(missing.body.error.code, "invalid_registration_code");

    const wrong = await coded.registerUser("tester", "password123", { code: "salah" });
    assert.equal(wrong.res.status, 403);

    const ok = await coded.registerUser("tester", "password123", { code: "masuk-2026" });
    assert.equal(ok.res.status, 201);
  } finally {
    await coded.close();
  }
});

test("secure cookies are set when behind HTTPS or configured", async () => {
  const app = await startApp({ cookieSecure: true });
  try {
    const reg = await app.registerUser("tester", "password123");
    assert.match(reg.setCookie, /; Secure/);
    assert.match(reg.setCookie, /HttpOnly/);
  } finally {
    await app.close();
  }
});

test("auth mutations reject cross-site requests", async () => {
  const app = await startApp();
  try {
    const account = await app.createAccount("tester", "password123");

    const crossRegister = await fetch(`${app.base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ username: "evil", password: "password123" }),
    });
    assert.equal(crossRegister.status, 403);
    assert.equal((await crossRegister.json()).error.code, "bad_origin");

    const secFetch = await fetch(`${app.base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ username: "tester", password: "password123" }),
    });
    assert.equal(secFetch.status, 403);
    assert.equal((await secFetch.json()).error.code, "cross_site_request");

    const evilRotate = await account.request("/api/auth/rotate-token", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evilRotate.status, 403);

    const evilLogout = await account.request("/api/auth/logout", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evilLogout.status, 403);
    assert.equal((await account.request("/api/auth/me")).status, 200);

    const evilDelete = await account.request("/api/devices/whatever", {
      method: "DELETE",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evilDelete.status, 403);
  } finally {
    await app.close();
  }
});

test("rate limits auth endpoints per client", async () => {
  const app = await startApp({ authRateMax: 2 });
  try {
    const attempt = () =>
      fetch(`${app.base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "nobody", password: "password123" }),
      });
    assert.equal((await attempt()).status, 401);
    assert.equal((await attempt()).status, 401);
    const limited = await attempt();
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    assert.equal((await limited.json()).error.code, "rate_limited");
  } finally {
    await app.close();
  }
});

test("proxy HTTPS sets a Secure cookie and expired sessions are rejected", async () => {
  const app = await startApp({ trustProxy: true, sessionTtlMs: -1 });
  try {
    const res = await fetch(`${app.base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https" },
      body: JSON.stringify({ username: "tester", password: "password123" }),
    });
    assert.equal(res.status, 201);
    const setCookie = res.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /; Secure/);
    const cookie = setCookie.split(";")[0];
    const me = await app.request("/api/auth/me", { cookie });
    assert.equal(me.status, 401);
  } finally {
    await app.close();
  }
});

test("report endpoint requires a valid ingest token", async () => {
  const app = await startApp();
  try {
    const missing = await app.postReport(sample());
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).error.code, "invalid_token");

    const bad = await app.postReport(sample(), { Authorization: "Bearer not-a-real-token-xxxxxxxx" });
    assert.equal(bad.status, 401);
  } finally {
    await app.close();
  }
});

test("report lifecycle: create, upsert, list, detail, delete", async () => {
  const app = await startApp();
  try {
    const account = await app.createAccount();

    const created = await account.postReport(sample());
    assert.equal(created.status, 200);
    const createdBody = await created.json();
    assert.equal(createdBody.ok, true);
    assert.equal(createdBody.report_count, 1);
    assert.equal(createdBody.updated_at, "2026-12-19T04:49:00.000Z");

    const listRes = await account.request("/api/devices");
    const list = await listRes.json();
    assert.equal(list.devices.length, 1);
    assert.equal(list.devices[0].hostname, "laptop-kerja");
    assert.equal(list.devices[0].cpu.model, "AMD Ryzen 5 5600H");
    assert.equal(list.stats.devices, 1);
    assert.equal(list.stats.memory_mib, 16384);

    // Second report with upgraded RAM updates the device and bumps report_count.
    const updated = await account.postReport(
      sample({ memory_mib: 32768, timestamp: "2026-12-19T12:30:00+07:00" }),
    );
    const updatedBody = await updated.json();
    assert.equal(updatedBody.report_count, 2);
    assert.equal(updatedBody.first_seen, "2026-12-19T04:49:00.000Z");
    assert.equal(updatedBody.updated_at, "2026-12-19T05:30:00.000Z");

    const detailRes = await account.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
    );
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.device.memory_mib, 32768);
    assert.equal(detail.device.report_count, 2);
    assert.equal(detail.device.hostname, "laptop-kerja");
    assert.equal(detail.device.disks[0].name, "nvme0n1");

    const delRes = await account.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
      { method: "DELETE" },
    );
    assert.equal(delRes.status, 204);

    const missing = await account.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
    );
    assert.equal(missing.status, 404);
    const missingDelete = await account.request(
      `/api/devices/${encodeURIComponent(sample().device_id)}`,
      { method: "DELETE" },
    );
    assert.equal(missingDelete.status, 404);

    const emptyList = await (await account.request("/api/devices")).json();
    assert.equal(emptyList.devices.length, 0);
  } finally {
    await app.close();
  }
});

test("device data is isolated per account", async () => {
  const app = await startApp();
  try {
    const alice = await app.createAccount("alice", "password123");
    const bob = await app.createAccount("bob", "password123");

    assert.equal((await alice.postReport(sample({ hostname: "laptop-alice" }))).status, 200);
    assert.equal((await bob.postReport(sample({ hostname: "laptop-bob" }))).status, 200);
    assert.equal((await bob.postReport(sample({ device_id: "phone-bob", hostname: "HP Bob" }))).status, 200);

    const aliceList = await (await alice.request("/api/devices")).json();
    assert.equal(aliceList.devices.length, 1);
    assert.equal(aliceList.devices[0].hostname, "laptop-alice");

    const bobList = await (await bob.request("/api/devices")).json();
    assert.equal(bobList.devices.length, 2);
    assert.deepEqual(bobList.devices.map((d) => d.hostname).sort(), ["HP Bob", "laptop-bob"]);

    // Same device_id in another account is a separate record.
    const aliceDetail = await (
      await alice.request(`/api/devices/${encodeURIComponent(sample().device_id)}`)
    ).json();
    assert.equal(aliceDetail.device.hostname, "laptop-alice");

    // Bob cannot read or delete Alice's private device.
    const forbiddenRead = await bob.request(`/api/devices/${encodeURIComponent(sample().device_id)}`);
    // The same device_id exists in Bob's account too, so use a unique Alice device.
    assert.equal(forbiddenRead.status, 200);
    await alice.postReport(sample({ device_id: "alice-only", hostname: "Alice Only" }));
    const bobReadAlice = await bob.request("/api/devices/alice-only");
    assert.equal(bobReadAlice.status, 404);
    const bobDeleteAlice = await bob.request("/api/devices/alice-only", { method: "DELETE" });
    assert.equal(bobDeleteAlice.status, 404);

    // Unauthenticated list is rejected.
    assert.equal((await app.request("/api/devices")).status, 401);
  } finally {
    await app.close();
  }
});

test("rotating the ingest token invalidates old install links and agents", async () => {
  const app = await startApp();
  try {
    const account = await app.createAccount("tester", "password123");
    assert.equal((await account.postReport(sample())).status, 200);

    const rotated = await account.request("/api/auth/rotate-token", { method: "POST" });
    assert.equal(rotated.status, 200);
    const newToken = (await rotated.json()).user.ingest_token;
    assert.notEqual(newToken, account.token);

    const oldPost = await app.postReport(sample(), { Authorization: `Bearer ${account.token}` });
    assert.equal(oldPost.status, 401);
    const oldInstall = await app.request(`/install.sh?token=${account.token}`);
    assert.equal(oldInstall.status, 401);

    const newPost = await app.postReport(sample(), { Authorization: `Bearer ${newToken}` });
    assert.equal(newPost.status, 200);
    const newCommands = await (await account.request("/api/install-commands")).json();
    assert.ok(newCommands.unix.includes(newToken));
    assert.ok(newCommands.mobile.endsWith(`#t=${newToken}`));
  } finally {
    await app.close();
  }
});

test("rejects invalid payloads with 400 and field details", async () => {
  const app = await startApp();
  try {
    const account = await app.createAccount();
    const res = await account.postReport({ device_id: "bad id", hostname: "", memory_mib: -1 });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, "invalid_payload");
    const fields = body.error.details.map((d) => d.field);
    assert.ok(fields.includes("device_id"));
    assert.ok(fields.includes("hostname"));
    assert.ok(fields.includes("memory_mib"));
    assert.ok(fields.includes("cpu"));

    const malformed = await account.postReport("{not json");
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, "invalid_json");

    const wrongType = await account.postReport(JSON.stringify(sample()), {
      "Content-Type": "text/plain",
    });
    assert.equal(wrongType.status, 415);
  } finally {
    await app.close();
  }
});

test("enforces the 100 KB payload limit", async () => {
  const app = await startApp();
  try {
    const account = await app.createAccount();
    const huge = JSON.stringify(sample({ gpu: "x".repeat(101 * 1024) }));
    const res = await account.postReport(huge);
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
    const account = await app.createAccount();
    assert.equal((await account.postReport(sample())).status, 200);
    assert.equal((await account.postReport(sample())).status, 200);
    const limited = await account.postReport(sample());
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
    const account = await app.createAccount();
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

    const created = await account.postReport(payload);
    assert.equal(created.status, 200);
    assert.equal((await created.json()).ok, true);

    const list = await (await account.request("/api/devices")).json();
    assert.equal(list.devices.length, 1);
    assert.equal(list.devices[0].memory_mib, 0);
    assert.deepEqual(list.devices[0].client, {
      type: "web",
      browser: "Chrome 146",
      model: "Pixel 8",
    });
    assert.equal(list.stats.memory_mib, 0);

    const detail = await (
      await account.request(`/api/devices/${encodeURIComponent(payload.device_id)}`)
    ).json();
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

test("trusts proxy headers only when configured", async () => {
  const direct = await startApp();
  try {
    const account = await direct.createAccount();
    const payload = sample({ ipv4: "" });
    await account.postReport(payload, { "X-Forwarded-For": "203.0.113.9" });
    const detail = await (
      await account.request(`/api/devices/${encodeURIComponent(sample().device_id)}`)
    ).json();
    assert.equal(detail.device.ipv4, "");
  } finally {
    await direct.close();
  }

  const proxied = await startApp({ trustProxy: true });
  try {
    const account = await proxied.createAccount();
    await account.postReport(sample({ ipv4: "" }), {
      "X-Forwarded-For": "203.0.113.9, 10.0.0.2",
      "X-Forwarded-Proto": "https",
    });
    const detail = await (
      await account.request(`/api/devices/${encodeURIComponent(sample().device_id)}`)
    ).json();
    assert.equal(detail.device.ipv4, "203.0.113.9");
  } finally {
    await proxied.close();
  }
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
      assert.match(html, /tokenNote/);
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
    assert.match(await sw.text(), /speclens-shell-v3/);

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

test("serves dashboard, login page and account-scoped agent one-liners", async () => {
  const app = await startApp();
  try {
    const home = await app.request("/");
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type") ?? "", /text\/html/);
    const homeHtml = await home.text();
    assert.match(homeHtml, /SpecLens/);
    assert.match(homeHtml, /Add New Device/);
    assert.match(homeHtml, /rotateTokenBtn/);
    assert.match(homeHtml, /logoutBtn/);

    for (const path of ["/login", "/register"]) {
      const login = await app.request(path);
      assert.equal(login.status, 200, path);
      assert.match(await login.text(), /\/assets\/login\.js/);
    }

    const detail = await app.request("/device/sha256%3Aabc");
    assert.equal(detail.status, 200);
    assert.match(await detail.text(), /Detail Perangkat/);

    const css = await app.request("/assets/app.css");
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);

    const unauthCommands = await app.request("/api/install-commands");
    assert.equal(unauthCommands.status, 401);

    const noTokenSh = await app.request("/install.sh");
    assert.equal(noTokenSh.status, 401);
    assert.match(await noTokenSh.text(), /valid account token/);
    const noTokenPs1 = await app.request("/install.ps1");
    assert.equal(noTokenPs1.status, 401);

    const account = await app.createAccount();
    const sh = await account.request(`/install.sh?token=${account.token}`);
    assert.equal(sh.status, 200);
    const shText = await sh.text();
    assert.match(shText, /SERVER_URL="\$\{SPECLENS_URL:-http:\/\/127\.0\.0\.1:\d+\}"/);
    assert.match(shText, new RegExp(`SERVER_TOKEN="\\$\\{SPECLENS_TOKEN:-${account.token}\\}"`));
    assert.match(shText, /Authorization: Bearer \$\{SERVER_TOKEN\}/);
    assert.match(shText, /\/api\/report/);
    assert.equal(shText.includes("__SPECLENS_URL__"), false);
    assert.equal(shText.includes("__SPECLENS_TOKEN__"), false);

    const ps1 = await account.request(`/install.ps1?token=${account.token}`);
    assert.equal(ps1.status, 200);
    const ps1Text = await ps1.text();
    assert.match(ps1Text, /'http:\/\/127\.0\.0\.1:\d+'/);
    assert.match(ps1Text, new RegExp(`'${account.token}'`));
    assert.match(ps1Text, /Authorization = "Bearer \$ServerToken"/);
    assert.match(ps1Text, /\$ServerUrl\/api\/report/);
    assert.equal(ps1Text.includes("__SPECLENS_URL__"), false);
    assert.equal(ps1Text.includes("__SPECLENS_TOKEN__"), false);

    const commands = await (await account.request("/api/install-commands")).json();
    assert.match(commands.unix, /^curl -fsSL "http:\/\/127\.0\.0\.1:\d+\/install\.sh\?token=[A-Za-z0-9_-]+" \| bash$/);
    assert.match(commands.windows, /^irm "http:\/\/127\.0\.0\.1:\d+\/install\.ps1\?token=[A-Za-z0-9_-]+" \| iex$/);
    assert.match(commands.unix_dry, /--dry-run$/);
    assert.match(commands.mobile, /^http:\/\/[^/]+:\d+\/mobile#t=[A-Za-z0-9_-]+$/);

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
