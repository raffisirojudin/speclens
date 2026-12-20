import {
  qs, el, formatMemory, formatMemoryExact, formatBytes, formatUptime, formatDateTime, relativeTime,
  formatNetworkInfo, osFamily, osIcon, toast, copyText, fetchJson,
} from "./util.js";
import { redirectToLogin, requireAccount, setupAccountControls } from "./auth-client.js";

const loadingBox = qs("#detailLoading");
const errorBox = qs("#detailError");
const errorText = qs("#detailErrorText");
const root = qs("#deviceDetail");
const crumb = qs("#crumbName");

const state = {
  id: null,
  device: null,
  lastSignature: "",
};

const ICONS = {
  cpu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>',
  os: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  disk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6"/><path d="M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/></svg>',
  network: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 4 5.7 4 9s-1.5 6.4-4 9c-2.5-2.6-4-5.7-4-9s1.5-6.4 4-9Z"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.01"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7M6.5 7l.8 12a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8l.8-12M10 11v6M14 11v6"/></svg>',
  diskSmall: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 9h10M7 15h2"/></svg>',
  client: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M9.5 6.5h5"/></svg>',
};

function getDeviceId() {
  const parts = window.location.pathname.split("/").filter(Boolean);
  if (parts[0] === "device" && parts[1]) {
    try {
      return decodeURIComponent(parts[1]);
    } catch {
      return parts[1];
    }
  }
  return new URLSearchParams(window.location.search).get("id");
}

function iconSpan(svg) {
  const span = el("span", { class: "section-icon", "aria-hidden": "true" });
  span.innerHTML = svg;
  return span;
}

function section(title, iconSvg, children, { wide = false } = {}) {
  return el("section", { class: `section${wide ? " section-wide" : ""}` }, [
    el("div", { class: "section-head" }, [iconSpan(iconSvg), el("h2", { text: title })]),
    ...children,
  ]);
}

function valueNode(value) {
  return value instanceof Node ? value : document.createTextNode(String(value));
}

function kv(rows) {
  const dl = el("dl", { class: "kv" });
  for (const [label, value] of rows) {
    if (value === undefined) continue;
    const dd = el("dd");
    dd.append(valueNode(value));
    dl.append(el("div", { class: "kv-row" }, [el("dt", { text: label }), dd]));
  }
  return dl;
}

function chip(text, iconSvg) {
  const node = el("span", { class: "chip" });
  if (iconSvg) node.append(iconSpan(iconSvg));
  node.append(text);
  return node;
}

function formatClientScreen(screen) {
  if (!screen || !screen.width || !screen.height) return "";
  const parts = [`${screen.width}×${screen.height} px`];
  if (screen.pixel_ratio) parts.push(`${screen.pixel_ratio}x`);
  if (screen.color_depth) parts.push(`${screen.color_depth}-bit`);
  return parts.join(" · ");
}

function formatClientNetwork(network) {
  return formatNetworkInfo(network) || "Tidak tersedia di browser ini";
}

function formatClientBattery(battery) {
  if (!battery) return "Tidak tersedia di browser ini";
  const parts = [];
  if (Number.isFinite(battery.level_percent)) parts.push(`${battery.level_percent}%`);
  if (battery.charging) parts.push("sedang diisi");
  return parts.join(" · ") || "Tidak tersedia di browser ini";
}

function formatClientStorage(storage) {
  if (!storage || !Number.isFinite(storage.quota_bytes)) return "";
  return `${formatBytes(storage.usage_bytes)} terpakai dari ${formatBytes(storage.quota_bytes)} kuota browser`;
}

const REDUCED_ANDROID_UA_RE = /Android\s+[\d.]+;\s*K\s*[;)]/i;

function isReducedAndroidUa(client) {
  return REDUCED_ANDROID_UA_RE.test(client?.user_agent ?? "");
}

function buildSummary(device) {
  const lines = [];
  lines.push(`SpecLens — ${device.hostname}`);
  lines.push(`OS       : ${device.os}`);
  if (device.kernel || device.arch) {
    lines.push(`Kernel   : ${[device.kernel, device.arch ? `(${device.arch})` : ""].filter(Boolean).join(" ").trim()}`);
  }
  const cpu = device.cpu ?? {};
  const cpuBits = [];
  if (cpu.threads || cpu.cores) cpuBits.push(`${cpu.threads || cpu.cores} threads`);
  if (cpu.physical_cores) cpuBits.push(`${cpu.physical_cores} cores`);
  lines.push(`CPU      : ${cpu.model || "—"}${cpuBits.length ? ` (${cpuBits.join(" / ")})` : ""}`);
  const memoryText = device.memory_mib > 0
    ? formatMemoryExact(device.memory_mib)
    : device.client ? "Tidak dapat diakses browser" : "—";
  lines.push(`RAM      : ${memoryText}`);
  lines.push(`GPU      : ${device.gpu || "—"}`);
  lines.push("Storage  :");
  if (device.disks?.length) {
    for (const disk of device.disks) {
      const bits = [disk.name, disk.size, disk.model, disk.type ? disk.type.toUpperCase() : ""].filter(Boolean);
      lines.push(`  - ${bits.join(" · ")}`);
    }
  } else {
    lines.push(device.client ? "  - (tidak dapat diakses browser)" : "  - (tidak ada data disk)");
  }
  lines.push(`Network  : ${device.ipv4 || "—"}`);

  const client = device.client;
  if (client) {
    const reducedUa = isReducedAndroidUa(client);
    const modelText = client.model || (reducedUa ? "model disamarkan browser" : "");
    const deviceBits = [client.browser, modelText, client.platform].filter(Boolean);
    if (deviceBits.length > 0) lines.push(`Browser  : ${deviceBits.join(" · ")}`);
    if (reducedUa) {
      lines.push("Catatan  : versi Android & model HP disamarkan browser pada koneksi HTTP (butuh HTTPS)");
    }
    const screenText = formatClientScreen(client.screen);
    if (screenText) lines.push(`Layar    : ${screenText}`);
    if (client.network) lines.push(`Koneksi  : ${formatClientNetwork(client.network)}`);
    if (client.battery) lines.push(`Baterai  : ${formatClientBattery(client.battery)}`);
    if (Number.isFinite(client.memory_gb)) lines.push(`RAM est. : ± ${client.memory_gb} GB (perkiraan API browser)`);
  }

  lines.push(`Scanned  : ${formatDateTime(device.updated_at)}`);
  return lines.join("\n");
}

function diskTable(disks, emptyMessage = "Tidak ada data disk fisik yang dilaporkan.") {
  if (!disks || disks.length === 0) {
    return el("p", { class: "empty-inline", text: emptyMessage });
  }
  const table = el("div", { class: "disk-table", role: "table", "aria-label": "Daftar penyimpanan" });

  const head = el("div", { class: "disk-row disk-head", role: "row" }, [
    el("span", { role: "columnheader", text: "Disk" }),
    el("span", { role: "columnheader", text: "Kapasitas" }),
    el("span", { role: "columnheader", text: "Model" }),
    el("span", { role: "columnheader", text: "Tipe" }),
  ]);
  table.append(head);

  for (const disk of disks) {
    const nameCell = el("span", { class: "disk-name" });
    nameCell.innerHTML = ICONS.diskSmall;
    nameCell.append(disk.name);
    table.append(el("div", { class: "disk-row", role: "row" }, [
      nameCell,
      el("span", { role: "cell", text: disk.size || "—" }),
      el("span", { role: "cell", text: disk.model || "—" }),
      el("span", { class: "disk-tag", role: "cell", text: disk.type || "disk" }),
    ]));
  }
  return table;
}

function clientSection(client) {
  const rows = [];
  const reducedUa = isReducedAndroidUa(client);
  if (client.browser) rows.push(["Browser", client.browser]);
  rows.push([
    "Model perangkat",
    client.model || (reducedUa ? "Disamarkan browser (butuh HTTPS)" : "Tidak terdeteksi browser"),
  ]);
  if (client.platform) rows.push(["Platform browser", client.platform]);
  if (Number.isFinite(client.memory_gb)) {
    rows.push(["Perkiraan RAM", `± ${client.memory_gb} GB (API browser, bisa dibulatkan)`]);
  }
  const screenText = formatClientScreen(client.screen);
  if (screenText) rows.push(["Layar", screenText]);
  if (Number.isFinite(client.touch_points) && client.touch_points > 0) {
    rows.push(["Layar sentuh", `${client.touch_points} titik`]);
  }
  const locale = [client.language, client.timezone].filter(Boolean).join(" · ");
  if (locale) rows.push(["Bahasa / zona waktu", locale]);
  if (client.network) rows.push(["Jaringan", formatClientNetwork(client.network)]);
  if (client.battery) rows.push(["Baterai", formatClientBattery(client.battery)]);
  const storageText = formatClientStorage(client.storage);
  if (storageText) rows.push(["Penyimpanan situs", storageText]);
  rows.push(["Mode", client.pwa ? "PWA / layar utama" : "Tab browser"]);
  if (client.user_agent) rows.push(["User agent", el("span", { class: "mono", text: client.user_agent })]);
  const children = [kv(rows)];
  if (reducedUa) {
    children.push(
      el("p", {
        class: "empty-inline",
        text: "Koneksi HTTP membuat browser menyamarkan versi Android & model perangkat (UA dikurangi), dan API perkiraan RAM hanya aktif di HTTPS. Platform \"Linux\" di atas adalah kernel Android, bukan komputer Linux.",
      }),
    );
  }
  return section("Browser & Perangkat", ICONS.client, children);
}

function render(device) {
  const family = osFamily(device.os);
  const isBrowser = Boolean(device.client);
  document.title = `${device.hostname} — SpecLens`;
  crumb.textContent = device.hostname;

  const cpu = device.cpu ?? {};
  const coresText = [
    `${cpu.threads || cpu.cores || 0} thread`,
    cpu.physical_cores ? `${cpu.physical_cores} core fisik` : null,
  ].filter(Boolean).join(" / ");

  const copyBtn = el("button", { class: "btn btn-primary", type: "button" });
  copyBtn.innerHTML = ICONS.copy;
  copyBtn.append("Copy Summary");
  copyBtn.addEventListener("click", async () => {
    const ok = await copyText(buildSummary(device));
    toast(ok ? "Ringkasan spesifikasi disalin" : "Gagal menyalin ringkasan", ok ? "ok" : "error");
  });

  const deleteBtn = el("button", { class: "btn btn-danger", type: "button" });
  deleteBtn.innerHTML = ICONS.trash;
  deleteBtn.append("Hapus");
  deleteBtn.addEventListener("click", async () => {
    if (!window.confirm(`Hapus perangkat "${device.hostname}" dari dashboard?`)) return;
    try {
      await fetchJson(`/api/devices/${encodeURIComponent(device.device_id)}`, { method: "DELETE" });
      window.location.href = "/";
    } catch (error) {
      toast(`Gagal menghapus: ${error.message}`, "error");
    }
  });

  const hero = el("section", { class: "hero" }, [
    osIcon(family),
    el("div", { class: "hero-main" }, [
      el("h1", { text: device.hostname }),
      el("p", { class: "hero-os", text: device.os }),
      el("div", { class: "chips" }, [
        device.arch ? chip(device.arch) : null,
        device.kernel ? chip(device.kernel) : null,
        device.memory_mib > 0 ? chip(formatMemory(device.memory_mib)) : null,
        device.ipv4 ? chip(device.ipv4) : null,
        device.uptime_seconds ? chip(`Uptime ${formatUptime(device.uptime_seconds)}`) : null,
      ]),
    ]),
    el("div", { class: "hero-actions" }, [copyBtn, deleteBtn]),
  ]);

  const board = device.board ?? {};
  const hardwareRows = [
    ["Model CPU", cpu.model || "—"],
    ["Core / Thread", coresText || "—"],
    ["Memori", device.memory_mib > 0 ? formatMemoryExact(device.memory_mib) : isBrowser ? "Tidak dapat diakses browser" : "—"],
    ["GPU", device.gpu || "—"],
  ];
  if (board.vendor) hardwareRows.push(["Motherboard", board.vendor]);
  if (board.model) hardwareRows.push(["Model board", board.model]);
  if (board.bios_version) hardwareRows.push(["BIOS", board.bios_version]);
  if (device.virtualization) hardwareRows.push(["Virtualisasi", device.virtualization]);

  const hardware = section("Hardware", ICONS.cpu, [kv(hardwareRows)]);

  const osRows = [
    ["Sistem Operasi", device.os],
    ["Kernel", device.kernel || "—"],
    ["Arsitektur", device.arch || "—"],
    ["Uptime", device.uptime_seconds ? formatUptime(device.uptime_seconds) : "—"],
  ];
  const operatingSystem = section("Operating System", ICONS.os, [kv(osRows)]);

  const storageEmpty = isBrowser
    ? "Browser tidak dapat mengakses daftar disk fisik perangkat ini."
    : "Tidak ada data disk fisik yang dilaporkan.";
  const storage = section("Storage", ICONS.disk, [diskTable(device.disks, storageEmpty)], { wide: true });

  const network = section("Network", ICONS.network, [
    kv([
      ["Hostname", device.hostname],
      ["IPv4", device.ipv4 || "—"],
      ["IPv6", device.ipv6 || "—"],
    ]),
  ]);

  const metaRows = [
    ["Device ID", el("span", { class: "mono", text: device.device_id })],
    ["Pertama terlihat", formatDateTime(device.first_seen)],
    ["Terakhir diperbarui", `${formatDateTime(device.updated_at)} (${relativeTime(device.updated_at)})`],
    ["Jumlah laporan", String(device.report_count ?? 1)],
  ];
  if (device.agent) metaRows.push(["Agent", el("span", { class: "mono", text: device.agent })]);
  if (Number.isFinite(device.scan_duration_ms)) metaRows.push(["Durasi pindai", `${device.scan_duration_ms} ms`]);
  const meta = section("Scan Info", ICONS.info, [kv(metaRows)]);
  const browserSection = device.client ? clientSection(device.client) : null;

  const sections = el("div", { class: "sections" }, [
    hardware,
    operatingSystem,
    storage,
    network,
    browserSection,
    meta,
  ]);

  root.replaceChildren(hero, sections);
}

/* ---------------------------------------------------------------- loading */

function showError(message) {
  loadingBox.hidden = true;
  root.hidden = true;
  errorText.textContent = message;
  errorBox.hidden = false;
}

function showDevice(device) {
  errorBox.hidden = true;
  loadingBox.hidden = true;
  root.hidden = false;
  render(device);
}

async function load({ silent = false } = {}) {
  if (!state.id) {
    showError("ID perangkat tidak ada di URL.");
    return;
  }
  try {
    const data = await fetchJson(`/api/devices/${encodeURIComponent(state.id)}?t=${Date.now()}`);
    const device = data.device;
    state.device = device;
    const signature = `${device.updated_at}:${device.report_count}`;
    if (!silent || signature !== state.lastSignature) {
      state.lastSignature = signature;
      showDevice(device);
    }
  } catch (error) {
    if (error.status === 401) {
      redirectToLogin();
      return;
    }
    if (error.status === 404) {
      showError("Perangkat tidak ditemukan. Mungkin sudah dihapus dari dashboard.");
    } else if (!silent) {
      showError(`Gagal memuat perangkat: ${error.message}`);
    }
  }
}

async function init() {
  state.id = getDeviceId();
  let user;
  try {
    user = await requireAccount();
  } catch (error) {
    showError(`Gagal memeriksa sesi: ${error.message}`);
    return;
  }
  if (!user) return;
  setupAccountControls(user);

  qs("#refreshBtn").addEventListener("click", async () => {
    await load();
    if (!errorBox.hidden) return;
    toast("Data diperbarui");
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") load({ silent: true });
  });
  setInterval(() => {
    if (document.visibilityState === "visible") load({ silent: true });
  }, 20000);

  load();
}

init();
