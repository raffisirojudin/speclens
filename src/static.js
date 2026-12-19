import fs from "node:fs/promises";
import path from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Send a file from `root` safely. Returns false when the file does not exist
 * or resolves outside the root directory.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {string} root Absolute directory.
 * @param {string} urlPath Pathname, e.g. "/assets/app.css".
 * @param {{cacheControl?: string}} [options]
 */
export async function sendFile(res, root, urlPath, options = {}) {
  const rootResolved = path.resolve(root);
  const decoded = decodeURIComponent(urlPath);
  const target = path.resolve(rootResolved, `.${path.posix.normalize(decoded)}`);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    return false;
  }

  let stat;
  try {
    stat = await fs.stat(target);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const data = await fs.readFile(target);
  const type = MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": data.length,
    "Cache-Control": options.cacheControl ?? "no-cache",
  });
  res.end(data);
  return true;
}
