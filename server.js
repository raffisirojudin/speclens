import http from "node:http";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

import { openDb } from "./src/db.js";
import { validateReport, isValidIPv4 } from "./src/validate.js";
import { RateLimiter } from "./src/rate-limit.js";
import { sendFile } from "./src/static.js";
import { renderAgent, oneLiners, mobileBaseFor } from "./src/agents.js";
import { qrSvg, MAX_QR_BYTES } from "./src/qr.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const AGENT_DIR = path.join(ROOT, "agent");

export const VERSION = "1.0.0";
export const MAX_BODY_BYTES = 100 * 1024; // 100 KB payload limit (PRD 5.3)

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

/**
 * Create the SpecLens HTTP server.
 * @param {{dbPath?: string, reportRateMax?: number, apiRateMax?: number, quiet?: boolean}} [options]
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
  const quiet = options.quiet ?? process.env.SPECLENS_QUIET === "1";

  function lanIPv4Addresses() {
    return [...new Set(
      Object.values(os.networkInterfaces())
        .flat()
        .filter((item) => item && item.family === "IPv4" && !item.internal)
        .map((item) => item.address),
    )];
  }

  function clientIp(req) {
    const raw = req.socket.remoteAddress ?? "unknown";
    return raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  }

  function baseUrl(req) {
    const configured = (process.env.SPECLENS_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
    if (configured) return configured;
    const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0].trim();
    const hostHeader = String(req.headers.host ?? "localhost").trim();
    const host = HOST_RE.test(hostHeader) ? hostHeader : "localhost";
    return `${proto === "https" ? "https" : "http"}://${host}`;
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
      const limit = apiLimiter.hit(clientIp(req));
      if (!limit.allowed) {
        sendJson(res, 429, { error: { code: "rate_limited", message: "Too many requests" } }, {
          "Retry-After": String(limit.retryAfterSeconds),
        });
        return;
      }
      sendJson(res, 200, { devices: db.list(), stats: db.stats() });
      return;
    }

    const deviceMatch = /^\/api\/devices\/([^/]+)$/.exec(pathname);
    if (deviceMatch) {
      const limit = apiLimiter.hit(clientIp(req));
      if (!limit.allowed) {
        sendJson(res, 429, { error: { code: "rate_limited", message: "Too many requests" } }, {
          "Retry-After": String(limit.retryAfterSeconds),
        });
        return;
      }
      const deviceId = deviceMatch[1];

      if (method === "GET") {
        const device = db.get(deviceId);
        if (!device) throw new HttpError(404, "not_found", "Device not found");
        sendJson(res, 200, { device });
        return;
      }
      if (method === "DELETE") {
        const removed = db.remove(deviceId);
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

      const payload = await readJsonBody(req, MAX_BODY_BYTES);
      const result = validateReport(applyRemoteIpv4(payload, ip));
      if (!result.ok) {
        if (!quiet) console.warn(`[speclens] rejected report from ${ip}: ${result.errors[0].field}`);
        sendJson(res, 400, {
          error: { code: "invalid_payload", message: "Payload validation failed", details: result.errors },
        });
        return;
      }

      const stored = db.upsert(result.value);
      if (!quiet) {
        console.log(
          `[speclens] report stored: ${result.value.hostname} (${result.value.device_id.slice(0, 12)}…) from ${ip}`,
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

    // ---------- Agent one-liners ----------
    if ((pathname === "/install.sh" || pathname === "/install.ps1") && method === "GET") {
      const kind = pathname === "/install.sh" ? "bash" : "powershell";
      const script = await renderAgent(AGENT_DIR, kind, baseUrl(req));
      const data = Buffer.from(script, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": data.length,
        "Cache-Control": "no-store",
      });
      res.end(data);
      return;
    }

    if (pathname === "/api/install-commands" && method === "GET") {
      const base = baseUrl(req);
      sendJson(res, 200, oneLiners(base, mobileBaseFor(base, lanIPv4Addresses())));
      return;
    }

    if (pathname === "/api/qr.svg" && method === "GET") {
      const limit = apiLimiter.hit(clientIp(req));
      if (!limit.allowed) {
        sendJson(res, 429, { error: { code: "rate_limited", message: "Too many requests" } }, {
          "Retry-After": String(limit.retryAfterSeconds),
        });
        return;
      }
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
    console.log(`  Local IP(s): ${Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === "IPv4" && !n.internal).map((n) => n.address).join(", ") || "n/a"}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
