import http from "node:http";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

import { openDb } from "./src/db.js";
import { validateReport, isValidIPv4 } from "./src/validate.js";
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  buildClearSessionCookie,
  buildSessionCookie,
  dummyVerify,
  generateToken,
  hashPassword,
  hashToken,
  isValidTokenFormat,
  normalizeUsername,
  parseCookies,
  publicUser,
  safeEqualString,
  validatePassword,
  validateUsername,
  verifyPassword,
} from "./src/auth.js";
import { RateLimiter } from "./src/rate-limit.js";
import { sendFile } from "./src/static.js";
import { renderAgent, oneLiners, mobileBaseFor } from "./src/agents.js";
import { qrSvg, MAX_QR_BYTES } from "./src/qr.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const AGENT_DIR = path.join(ROOT, "agent");

export const VERSION = "1.0.0";
export const MAX_BODY_BYTES = 100 * 1024; // 100 KB payload limit (PRD 5.3)
const MAX_AUTH_BODY_BYTES = 4 * 1024;
const AUTH_RATE_WINDOW_MS = 60_000;

/**
 * Browser agents cannot read their own LAN IPv4, so fill a missing/empty
 * ipv4 from the request's source address (never loopback). Existing values
 * and invalid payloads are left untouched for validation to handle.
 */
export function applyRemoteIpv4(payload, remoteAddress) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  if (payload.ipv4 !== undefined && payload.ipv4 !== null && payload.ipv4 !== "") return payload;
  const address = String(remoteAddress ?? "").replace(/^::ffff:/, "");
  if (!isValidIPv4(address) || address.startsWith("127.") || address === "0.0.0.0") return payload;
  return { ...payload, ipv4: address };
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const HOST_RE = /^[A-Za-z0-9.\-:[\]]{1,255}$/;

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(data);
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
    if (!contentType.includes("application/json")) {
      reject(new HttpError(415, "unsupported_media_type", "Content-Type must be application/json"));
      req.resume();
      return;
    }

    let size = 0;
    let settled = false;
    const chunks = [];

    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        chunks.length = 0;
        reject(new HttpError(413, "payload_too_large", `Payload exceeds the ${limit} byte limit`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        reject(new HttpError(400, "invalid_json", "Request body is empty"));
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "invalid_json", "Request body is not valid JSON"));
      }
    });

    req.on("error", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "request_error", "Failed to read request body"));
    });
  });
}

function normalizeIp(value) {
  let ip = String(value ?? "").trim();
  if (!ip) return "";
  if (ip.startsWith("[")) {
    const end = ip.indexOf("]");
    if (end > 0) ip = ip.slice(1, end);
  }
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  return /^[0-9A-Fa-f:.]{2,64}$/.test(ip) ? ip : "";
}

function extractBearer(req, url) {
  const authorization = String(req.headers.authorization ?? "").trim();
  const match = /^Bearer\s+(\S+)$/i.exec(authorization);
  if (match) return match[1];
  const headerToken = req.headers["x-speclens-token"];
  if (typeof headerToken === "string" && headerToken.trim()) return headerToken.trim();
  return url?.searchParams?.get("token")?.trim() ?? "";
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Create the SpecLens HTTP server.
 * @param {{
 *   dbPath?: string,
 *   reportRateMax?: number,
 *   apiRateMax?: number,
 *   authRateMax?: number,
 *   quiet?: boolean,
 *   trustProxy?: boolean,
 *   allowRegistration?: boolean,
 *   registrationCode?: string,
 *   cookieSecure?: boolean,
 *   sessionTtlMs?: number,
 * }} [options]
 */
export function createApp(options = {}) {
  const dbPath =
    options.dbPath ?? process.env.SPECLENS_DB ?? path.join(ROOT, "data", "speclens.db");
  const db = openDb(dbPath);

  const reportLimiter = new RateLimiter({
    windowMs: 60_000,
    max: options.reportRateMax ?? Number(process.env.SPECLENS_REPORT_RATE ?? 30),
  });
  const apiLimiter = new RateLimiter({
    windowMs: 60_000,
    max: options.apiRateMax ?? Number(process.env.SPECLENS_API_RATE ?? 300),
  });
  const authLimiter = new RateLimiter({
    windowMs: AUTH_RATE_WINDOW_MS,
    max: options.authRateMax ?? Number(process.env.SPECLENS_AUTH_RATE ?? 20),
  });
  const quiet = options.quiet ?? process.env.SPECLENS_QUIET === "1";
  const trustProxy = options.trustProxy ?? process.env.SPECLENS_TRUST_PROXY === "1";
  const allowRegistration =
    options.allowRegistration ?? process.env.SPECLENS_ALLOW_REGISTRATION !== "0";
  const registrationCode =
    options.registrationCode ?? (process.env.SPECLENS_REGISTRATION_CODE ?? "");
  const sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;

  function lanIPv4Addresses() {
    return [...new Set(
      Object.values(os.networkInterfaces())
        .flat()
        .filter((item) => item && item.family === "IPv4" && !item.internal)
        .map((item) => item.address),
    )];
  }

  function clientIp(req) {
    const socketIp = normalizeIp(req.socket.remoteAddress) || "unknown";
    if (trustProxy) {
      const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0];
      const candidate = normalizeIp(forwarded) || normalizeIp(req.headers["x-real-ip"]);
      if (candidate) return candidate;
    }
    return socketIp;
  }

  function isSecureRequest(req) {
    if (options.cookieSecure !== undefined) return Boolean(options.cookieSecure);
    if (process.env.SPECLENS_COOKIE_SECURE === "1") return true;
    if (process.env.SPECLENS_COOKIE_SECURE === "0") return false;
    const publicUrl = (process.env.SPECLENS_PUBLIC_URL ?? "").trim();
    if (publicUrl.startsWith("https://")) return true;
    if (trustProxy) {
      const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase();
      if (proto) return proto === "https";
    }
    return Boolean(req.socket.encrypted);
  }

  function baseUrl(req) {
    const configured = (process.env.SPECLENS_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
    if (configured) return configured;
    const forwardedProto = trustProxy
      ? String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase()
      : "";
    const proto = forwardedProto === "https" || req.socket.encrypted ? "https" : "http";
    const rawHost = trustProxy && req.headers["x-forwarded-host"]
      ? String(req.headers["x-forwarded-host"]).split(",")[0].trim()
      : String(req.headers.host ?? "localhost").trim();
    const host = HOST_RE.test(rawHost) ? rawHost : "localhost";
    return `${proto}://${host}`;
  }

  function assertSameOrigin(req) {
    const site = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
    if (site === "cross-site") {
      throw new HttpError(403, "cross_site_request", "Cross-site request blocked");
    }
    const originHeader = req.headers.origin;
    if (!originHeader) return;
    let originHost;
    try {
      originHost = new URL(originHeader).host.toLowerCase();
    } catch {
      throw new HttpError(403, "bad_origin", "Invalid Origin header");
    }
    let expectedHost = "";
    try {
      expectedHost = new URL(baseUrl(req)).host.toLowerCase();
    } catch {
      /* ignore */
    }
    const hostHeader = String(req.headers.host ?? "").toLowerCase();
    if (originHost !== expectedHost && originHost !== hostHeader) {
      throw new HttpError(403, "bad_origin", "Origin mismatch");
    }
  }

  function checkRate(limiter, req, res) {
    const limit = limiter.hit(clientIp(req));
    if (limit.allowed) return true;
    sendJson(res, 429, { error: { code: "rate_limited", message: "Too many requests" } }, {
      "Retry-After": String(limit.retryAfterSeconds),
    });
    return false;
  }

  function readSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token || token.length < 20) return null;
    const tokenHash = hashToken(token);
    const session = db.findSession(tokenHash);
    if (!session) return null;
    if (Date.parse(session.expires_at) <= Date.now()) {
      db.deleteSession(tokenHash);
      return null;
    }
    const user = db.findUserById(session.user_id);
    if (!user) {
      db.deleteSession(tokenHash);
      return null;
    }
    return { user, tokenHash };
  }

  function requireUser(req) {
    const session = readSession(req);
    if (!session) throw new HttpError(401, "unauthorized", "Login required");
    return session.user;
  }

  function startSession(req, res, user) {
    const token = generateToken(32);
    const now = Date.now();
    db.createSession({
      tokenHash: hashToken(token),
      userId: user.id,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + sessionTtlMs).toISOString(),
    });
    db.deleteExpiredSessions(new Date(now).toISOString());
    res.setHeader(
      "Set-Cookie",
      buildSessionCookie(token, {
        maxAgeSeconds: Math.floor(sessionTtlMs / 1000),
        secure: isSecureRequest(req),
      }),
    );
  }

  function clearSession(req, res) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (token) db.deleteSession(hashToken(token));
    res.setHeader("Set-Cookie", buildClearSessionCookie({ secure: isSecureRequest(req) }));
  }

  async function route(req, res) {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, "bad_request", "Malformed URL");
    }

    // ---------- Auth ----------
    if (pathname === "/api/auth/config" && method === "GET") {
      sendJson(res, 200, {
        allow_registration: allowRegistration,
        registration_code_required: Boolean(registrationCode),
      });
      return;
    }

    if (pathname === "/api/auth/register" && method === "POST") {
      if (!checkRate(authLimiter, req, res)) return;
      assertSameOrigin(req);
      if (!allowRegistration) {
        throw new HttpError(403, "registration_disabled", "Registration is disabled");
      }
      const body = await readJsonBody(req, MAX_AUTH_BODY_BYTES);
      if (!isPlainObject(body)) {
        throw new HttpError(400, "invalid_body", "Body must be a JSON object");
      }
      if (registrationCode) {
        const provided = typeof body.code === "string" ? body.code.trim() : "";
        if (!safeEqualString(provided, registrationCode)) {
          throw new HttpError(403, "invalid_registration_code", "Registration code is invalid");
        }
      }

      const username = normalizeUsername(body.username);
      const password = typeof body.password === "string" ? body.password : "";
      const details = [];
      const usernameError = validateUsername(username);
      if (usernameError) details.push({ field: "username", message: usernameError });
      const passwordError = validatePassword(password);
      if (passwordError) details.push({ field: "password", message: passwordError });
      if (details.length > 0) {
        throw new HttpError(400, "invalid_input", "Invalid account data", details);
      }
      if (db.findUserByUsername(username)) {
        throw new HttpError(409, "username_taken", "Username is already taken");
      }

      const passwordHash = hashPassword(password);
      const firstUser = db.countUsers() === 0;
      let user;
      try {
        user = db.createUser({
          id: crypto.randomUUID(),
          username,
          passwordHash,
          ingestToken: generateToken(24),
          createdAt: new Date().toISOString(),
        });
      } catch (error) {
        if (String(error?.message ?? "").includes("users.username")) {
          throw new HttpError(409, "username_taken", "Username is already taken");
        }
        throw error;
      }
      if (firstUser) db.claimLegacyDevices(user.id);

      startSession(req, res, user);
      if (!quiet) console.log(`[speclens] account registered: ${user.username}`);
      sendJson(res, 201, { user: publicUser(user) });
      return;
    }

    if (pathname === "/api/auth/login" && method === "POST") {
      if (!checkRate(authLimiter, req, res)) return;
      assertSameOrigin(req);
      const body = await readJsonBody(req, MAX_AUTH_BODY_BYTES);
      if (!isPlainObject(body)) {
        throw new HttpError(400, "invalid_body", "Body must be a JSON object");
      }
      const username = normalizeUsername(body.username);
      const password = typeof body.password === "string" ? body.password : "";
      if (!username || !password) {
        throw new HttpError(400, "invalid_input", "Username and password are required");
      }
      const user = db.findUserByUsername(username);
      if (!user) {
        dummyVerify(password);
        throw new HttpError(401, "invalid_credentials", "Invalid username or password");
      }
      if (!verifyPassword(password, user.password_hash)) {
        throw new HttpError(401, "invalid_credentials", "Invalid username or password");
      }
      startSession(req, res, user);
      sendJson(res, 200, { user: publicUser(user) });
      return;
    }

    if (pathname === "/api/auth/logout" && method === "POST") {
      assertSameOrigin(req);
      clearSession(req, res);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/auth/me" && method === "GET") {
      const user = requireUser(req);
      sendJson(res, 200, { user: publicUser(user) });
      return;
    }

    if (pathname === "/api/auth/rotate-token" && method === "POST") {
      assertSameOrigin(req);
      const user = requireUser(req);
      const newToken = generateToken(24);
      db.updateIngestToken(user.id, newToken);
      const updated = db.findUserById(user.id);
      sendJson(res, 200, { user: publicUser(updated) });
      return;
    }

    // ---------- API ----------
    if (pathname === "/api/health" && method === "GET") {
      sendJson(res, 200, {
        ok: true,
        name: "speclens",
        version: VERSION,
        uptime_seconds: Math.round(process.uptime()),
      });
      return;
    }

    if (pathname === "/api/devices" && method === "GET") {
      if (!checkRate(apiLimiter, req, res)) return;
      const user = requireUser(req);
      sendJson(res, 200, { devices: db.list(user.id), stats: db.stats(user.id) });
      return;
    }

    const deviceMatch = /^\/api\/devices\/([^/]+)$/.exec(pathname);
    if (deviceMatch) {
      if (!checkRate(apiLimiter, req, res)) return;
      const user = requireUser(req);
      const deviceId = deviceMatch[1];

      if (method === "GET") {
        const device = db.get(user.id, deviceId);
        if (!device) throw new HttpError(404, "not_found", "Device not found");
        sendJson(res, 200, { device });
        return;
      }
      if (method === "DELETE") {
        assertSameOrigin(req);
        const removed = db.remove(user.id, deviceId);
        if (!removed) throw new HttpError(404, "not_found", "Device not found");
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }

    if (pathname === "/api/report" && method === "POST") {
      const ip = clientIp(req);
      const limit = reportLimiter.hit(ip);
      if (!limit.allowed) {
        if (!quiet) console.warn(`[speclens] rate limited report from ${ip}`);
        sendJson(res, 429, { error: { code: "rate_limited", message: "Too many reports, slow down" } }, {
          "Retry-After": String(limit.retryAfterSeconds),
        });
        return;
      }

      const token = extractBearer(req, url);
      const tokenUser = isValidTokenFormat(token) ? db.findUserByIngestToken(token) : null;
      if (!tokenUser) {
        sendJson(res, 401, {
          error: { code: "invalid_token", message: "A valid account ingest token is required" },
        });
        return;
      }

      const payload = await readJsonBody(req, MAX_BODY_BYTES);
      const result = validateReport(applyRemoteIpv4(payload, ip));
      if (!result.ok) {
        if (!quiet) console.warn(`[speclens] rejected report from ${ip}: ${result.errors[0].field}`);
        sendJson(res, 400, {
          error: { code: "invalid_payload", message: "Payload validation failed", details: result.errors },
        });
        return;
      }

      const stored = db.upsert(tokenUser.id, result.value);
      if (!quiet) {
        console.log(
          `[speclens] report stored: ${result.value.hostname} (${result.value.device_id.slice(0, 12)}…) for ${tokenUser.username} from ${ip}`,
        );
      }
      sendJson(res, 200, {
        ok: true,
        device_id: result.value.device_id,
        updated_at: stored.updated_at,
        first_seen: stored.first_seen,
        report_count: stored.report_count,
      });
      return;
    }

    if (pathname === "/api/report") {
      sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use POST" } }, { Allow: "POST" });
      return;
    }

    if (pathname === "/api/install-commands" && method === "GET") {
      if (!checkRate(apiLimiter, req, res)) return;
      const user = requireUser(req);
      const base = baseUrl(req);
      sendJson(
        res,
        200,
        oneLiners(base, mobileBaseFor(base, lanIPv4Addresses()), user.ingest_token),
      );
      return;
    }

    // ---------- Agent one-liners ----------
    if ((pathname === "/install.sh" || pathname === "/install.ps1") && method === "GET") {
      const kind = pathname === "/install.sh" ? "bash" : "powershell";
      const token = extractBearer(req, url);
      const tokenUser = isValidTokenFormat(token) ? db.findUserByIngestToken(token) : null;
      if (!tokenUser) {
        const message = Buffer.from(
          "SpecLens: a valid account token is required. Open your dashboard and copy a fresh install command.\n",
          "utf8",
        );
        res.writeHead(401, {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": message.length,
          "Cache-Control": "no-store",
        });
        res.end(message);
        return;
      }
      const script = await renderAgent(AGENT_DIR, kind, baseUrl(req), token);
      const data = Buffer.from(script, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": data.length,
        "Cache-Control": "no-store",
      });
      res.end(data);
      return;
    }

    if (pathname === "/api/qr.svg" && method === "GET") {
      if (!checkRate(apiLimiter, req, res)) return;
      const text = (url.searchParams.get("text") ?? "").trim();
      if (!text) throw new HttpError(400, "bad_request", "Query parameter 'text' is required");
      if (Buffer.byteLength(text, "utf8") > MAX_QR_BYTES) {
        throw new HttpError(400, "payload_too_large", `'text' must be at most ${MAX_QR_BYTES} bytes`);
      }
      const svg = Buffer.from(qrSvg(text, { moduleSize: 4, margin: 4 }), "utf8");
      res.writeHead(200, {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Content-Length": svg.length,
        "Cache-Control": "public, max-age=300",
      });
      res.end(svg);
      return;
    }

    // ---------- Static frontend ----------
    if (method !== "GET" && method !== "HEAD") {
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }

    if (pathname === "/" || pathname === "/index.html") {
      if (await sendFile(res, PUBLIC_DIR, "/index.html")) return;
      throw new HttpError(404, "not_found", "Not found");
    }

    if (pathname === "/login" || pathname === "/register") {
      if (await sendFile(res, PUBLIC_DIR, "/login.html")) return;
      throw new HttpError(404, "not_found", "Not found");
    }

    if (pathname === "/device" || pathname.startsWith("/device/")) {
      if (await sendFile(res, PUBLIC_DIR, "/device.html")) return;
      throw new HttpError(404, "not_found", "Not found");
    }

    if (pathname === "/mobile" || pathname === "/m") {
      if (await sendFile(res, PUBLIC_DIR, "/mobile.html")) return;
      throw new HttpError(404, "not_found", "Not found");
    }

    if (pathname === "/manifest.webmanifest") {
      if (await sendFile(res, PUBLIC_DIR, "/manifest.webmanifest")) return;
      throw new HttpError(404, "not_found", "Not found");
    }

    if (pathname === "/sw.js") {
      if (await sendFile(res, PUBLIC_DIR, "/sw.js")) return;
      throw new HttpError(404, "not_found", "Not found");
    }

    if (pathname === "/favicon.ico") {
      if (await sendFile(res, PUBLIC_DIR, "/assets/favicon.svg", { cacheControl: "public, max-age=86400" })) return;
    }

    if (pathname.startsWith("/assets/")) {
      const cacheControl = pathname.endsWith(".svg") ? "public, max-age=86400" : "no-cache";
      if (await sendFile(res, PUBLIC_DIR, pathname, { cacheControl })) return;
    }

    throw new HttpError(404, "not_found", "Not found");
  }

  const server = http.createServer(async (req, res) => {
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
    try {
      await route(req, res);
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, {
          error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
        });
        return;
      }
      console.error("[speclens] unhandled error:", err);
      sendJson(res, 500, { error: { code: "internal_error", message: "Internal server error" } });
    }
  });

  function close() {
    reportLimiter.dispose();
    apiLimiter.dispose();
    authLimiter.dispose();
    db.close();
  }

  server.on("close", close);
  return { server, db };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "0.0.0.0";
  const { server } = createApp();
  server.listen(port, host, () => {
    console.log(`SpecLens dashboard listening on http://localhost:${port}`);
    const publicUrl = (process.env.SPECLENS_PUBLIC_URL ?? "").trim();
    if (publicUrl) console.log(`  Public URL: ${publicUrl}`);
    console.log(`  Local IP(s): ${Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === "IPv4" && !n.internal).map((n) => n.address).join(", ") || "n/a"}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
