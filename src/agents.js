import fs from "node:fs/promises";
import path from "node:path";

export const AGENT_PLACEHOLDER = "__SPECLENS_URL__";
export const TOKEN_PLACEHOLDER = "__SPECLENS_TOKEN__";

/**
 * Load an agent template and inject the dashboard base URL and account token.
 * @param {string} agentDir Directory containing speclens.sh / speclens.ps1.
 * @param {"bash" | "powershell"} kind
 * @param {string} baseUrl Public dashboard URL without trailing slash.
 * @param {string} [token] Account ingest token embedded into the agent.
 */
export async function renderAgent(agentDir, kind, baseUrl, token = "") {
  const file = kind === "bash" ? "speclens.sh" : "speclens.ps1";
  const template = await fs.readFile(path.join(agentDir, file), "utf8");
  const safeUrl = baseUrl.replace(/["'`$\\\r\n]/g, "");
  const safeToken = String(token).replace(/[^A-Za-z0-9_-]/g, "");
  return template
    .replaceAll(AGENT_PLACEHOLDER, safeUrl)
    .replaceAll(TOKEN_PLACEHOLDER, safeToken);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Pick a base URL reachable from other devices (phones/tablets).
 *
 * When the dashboard is opened from the host machine via localhost, a phone
 * cannot use that address. In that case swap in the first LAN IPv4 address and
 * keep the port; a configured public URL or a non-local hostname stays as-is.
 *
 * @param {string} baseUrl
 * @param {string[]} [lanIps]
 */
export function mobileBaseFor(baseUrl, lanIps = []) {
  try {
    const parsed = new URL(baseUrl);
    if (LOCAL_HOSTS.has(parsed.hostname)) {
      const ip = lanIps.find((value) =>
        /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value),
      ) ?? lanIps.find((value) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value));
      if (ip) parsed.hostname = ip;
    }
    return parsed.origin;
  } catch {
    return baseUrl.replace(/\/+$/, "");
  }
}

/** One-liner commands shown in the dashboard UI. */
export function oneLiners(baseUrl, mobileBaseUrl = baseUrl, token = "") {
  const base = baseUrl.replace(/\/+$/, "");
  const mobileBase = mobileBaseUrl.replace(/\/+$/, "");
  const safeToken = String(token ?? "").replace(/[^A-Za-z0-9_-]/g, "");
  const query = safeToken ? `?token=${safeToken}` : "";
  const unix = `curl -fsSL "${base}/install.sh${query}" | bash`;
  const windows = `irm "${base}/install.ps1${query}" | iex`;
  return {
    unix,
    unix_dry: `${unix} -s -- --dry-run`,
    windows,
    windows_dry: `$env:SPECLENS_DRY_RUN='1'; ${windows}`,
    mobile: `${mobileBase}/mobile${safeToken ? `#t=${safeToken}` : ""}`,
  };
}
