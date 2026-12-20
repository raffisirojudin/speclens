/** Shared frontend helpers (no dependencies). */

/** @param {string} selector @param {ParentNode} [root] */
export const qs = (selector, root = document) => root.querySelector(selector);

/** @param {string} selector @param {ParentNode} [root] */
export const qsa = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/**
 * Create an element with attributes and children.
 * Text children are inserted with textContent, never innerHTML, so agent data
 * can never inject markup (XSS-safe).
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function formatMemory(mib) {
  if (!Number.isFinite(mib) || mib <= 0) return "—";
  if (mib >= 1024 * 1024) return `${(mib / 1024 / 1024).toFixed(1)} TiB`;
  if (mib >= 1024) {
    const gib = mib / 1024;
    return `${gib >= 100 ? Math.round(gib) : gib.toFixed(gib % 1 === 0 ? 0 : 1)} GB`;
  }
  return `${Math.round(mib)} MB`;
}

export function formatMemoryExact(mib) {
  if (!Number.isFinite(mib) || mib <= 0) return "—";
  return `${formatMemory(mib)} (${mib.toLocaleString("id-ID")} MiB)`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const NETWORK_TYPES = {
  wifi: "Wi-Fi",
  cellular: "Seluler",
  ethernet: "Ethernet",
  bluetooth: "Bluetooth",
  wimax: "WiMAX",
  none: "Offline",
  other: "Lainnya",
  unknown: "Tidak diketahui",
};

/** Format browser Network Information API data. effectiveType is a quality class, not the transport. */
export function formatNetworkInfo(network) {
  if (!network) return "";
  const parts = [];
  if (network.type) parts.push(NETWORK_TYPES[network.type] ?? network.type);
  if (network.effective_type) parts.push(`efektif ${network.effective_type.toUpperCase()}`);
  if (Number.isFinite(network.downlink_mbps)) parts.push(`± ${network.downlink_mbps} Mbps`);
  if (Number.isFinite(network.rtt_ms)) parts.push(`${network.rtt_ms} ms RTT`);
  return parts.join(" · ");
}

export function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} hari ${hours} jam`;
  if (hours > 0) return `${hours} jam ${minutes} menit`;
  return `${minutes} menit`;
}

const dateFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" });

export function formatDateTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return dateFormatter.format(date);
}

export function relativeTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diffSeconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSeconds < 45) return "baru saja";
  if (diffSeconds < 90) return "1 menit lalu";
  const minutes = Math.round(diffSeconds / 60);
  if (minutes < 60) return `${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} hari lalu`;
  return formatDateTime(iso);
}

export function osFamily(osName = "") {
  const value = String(osName).toLowerCase();
  if (value.includes("windows")) return "windows";
  if (value.includes("android")) return "android";
  if (value.includes("ios") || value.includes("ipados") || value.includes("iphone") || value.includes("ipad")) return "ios";
  if (value.includes("macos") || value.includes("mac os") || value.includes("darwin")) return "macos";
  if (value.includes("linux") || value.includes("ubuntu") || value.includes("debian")
    || value.includes("fedora") || value.includes("arch") || value.includes("centos")
    || value.includes("alpine") || value.includes("red hat") || value.includes("opensuse")
    || value.includes("raspbian") || value.includes("mint")) return "linux";
  return "other";
}

const ICONS = {
  windows:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="3" width="7.5" height="7.5" rx="1.2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.2"/></svg>',
  macos:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2.5 19.5h19"/><path d="M9.5 19.5h5"/></svg>',
  linux:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="m6.5 9.5 3 2.5-3 2.5"/><path d="M12 15h5"/></svg>',
  android:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M9.5 6.5h5"/></svg>',
  ios:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="2.5" width="13" height="19" rx="3.2"/><path d="M10.2 5.2h3.6"/><path d="M10.5 18.5h3"/></svg>',
  other:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3.5" width="18" height="7" rx="1.6"/><rect x="3" y="13.5" width="18" height="7" rx="1.6"/><path d="M6.5 7h.01M6.5 17h.01"/></svg>',
};

export function osIcon(family) {
  const tile = el("span", { class: `os-icon os-${family}` });
  tile.innerHTML = ICONS[family] ?? ICONS.other;
  return tile;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

let toastTimer;
export function toast(message, kind = "ok") {
  let node = document.getElementById("toast");
  if (!node) {
    node = el("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" });
    document.body.append(node);
  }
  node.textContent = message;
  node.dataset.kind = kind;
  node.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("is-visible"), 2600);
}

/** Copy button wiring: <button data-copy="text">. */
export function wireCopyButtons(root = document) {
  qsa("[data-copy]", root).forEach((button) => {
    button.addEventListener("click", async () => {
      const ok = await copyText(button.dataset.copy ?? "");
      toast(ok ? "Disalin ke clipboard" : "Gagal menyalin", ok ? "ok" : "error");
    });
  });
}

export function debounce(fn, wait = 150) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export async function fetchJson(url, options) {
  const response = await fetch(url, { ...options, headers: { Accept: "application/json", ...options?.headers } });
  if (response.status === 204) return null;
  let body = null;
  try {
    body = await response.json();
  } catch {
    /* ignore parse errors */
  }
  if (!response.ok) {
    const message = body?.error?.message ?? `HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.code = body?.error?.code;
    error.details = body?.error?.details;
    throw error;
  }
  return body;
}
