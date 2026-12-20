import { qs, el, formatBytes, formatNetworkInfo, toast, fetchJson, debounce } from "./util.js";
import { detectArch, detectBrowser, detectModel, detectOs, isReducedAndroidUa } from "./mobile-detect.js";

const AGENT_VERSION = "1.0.0";
const DEVICE_KEY = "speclens.deviceId";
const TOKEN_KEY = "speclens.ingestToken";
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;

const state = {
  deviceId: null,
  token: null,
  info: null,
  defaultName: "Perangkat",
  ready: false,
  sending: false,
  installEvent: null,
};

const sendBtn = qs("#sendBtn");
const jsonBtn = qs("#jsonBtn");
const jsonPreview = qs("#jsonPreview");
const nameInput = qs("#deviceName");
const errorBox = qs("#mobileError");
const errorText = qs("#mobileErrorText");
const successCard = qs("#successCard");
const installBtn = qs("#installBtn");
const secureNote = qs("#secureNote");

/* ---------------------------------------------------------------- device id */

function randomUuid() {
  try {
    if (crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* insecure context */
  }
  const bytes = new Uint8Array(16);
  if (crypto && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function getOrCreateDeviceId() {
  try {
    const existing = localStorage.getItem(DEVICE_KEY);
    if (existing) return existing;
  } catch {
    /* storage blocked */
  }
  const id = `web-${randomUuid()}`;
  try {
    localStorage.setItem(DEVICE_KEY, id);
  } catch {
    try {
      sessionStorage.setItem(DEVICE_KEY, id);
    } catch {
      /* in-memory only */
    }
  }
  return id;
}

function tokenFromHash() {
  const raw = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
  if (!raw) return "";
  try {
    const params = new URLSearchParams(raw);
    return (params.get("t") || params.get("token") || "").trim();
  } catch {
    return "";
  }
}

function loadIngestToken() {
  try {
    const incoming = tokenFromHash();
    if (TOKEN_RE.test(incoming)) {
      try {
        localStorage.setItem(TOKEN_KEY, incoming);
      } catch {
        /* storage blocked: keep in memory for this visit */
      }
      try {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch {
        /* ignore */
      }
      return incoming;
    }
    const stored = localStorage.getItem(TOKEN_KEY) || "";
    return TOKEN_RE.test(stored) ? stored : "";
  } catch {
    return "";
  }
}

function updateTokenState() {
  const note = qs("#tokenNote");
  if (note) note.hidden = Boolean(state.token);
}

/* ---------------------------------------------------------------- detection */

async function getHighEntropy() {
  const uaData = navigator.userAgentData;
  if (!uaData || typeof uaData.getHighEntropyValues !== "function") return null;
  try {
    return await uaData.getHighEntropyValues([
      "model",
      "platformVersion",
      "architecture",
      "bitness",
      "fullVersionList",
    ]);
  } catch {
    return null;
  }
}

function detectGpu() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) return "";
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    return String(renderer ?? "").trim().slice(0, 300);
  } catch {
    return "";
  }
}

async function detectStorage() {
  try {
    if (!navigator.storage?.estimate) return null;
    const estimate = await navigator.storage.estimate();
    if (!estimate || !Number.isFinite(estimate.quota)) return null;
    return {
      quota_bytes: Math.round(estimate.quota),
      usage_bytes: Math.round(estimate.usage ?? 0),
    };
  } catch {
    return null;
  }
}

function detectNetwork() {
  try {
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!connection) return null;
    const network = {};
    if (connection.type) network.type = String(connection.type);
    if (connection.effectiveType) network.effective_type = String(connection.effectiveType);
    if (Number.isFinite(connection.downlink)) network.downlink_mbps = connection.downlink;
    if (Number.isFinite(connection.rtt)) network.rtt_ms = Math.round(connection.rtt);
    return Object.keys(network).length > 0 ? network : null;
  } catch {
    return null;
  }
}

async function detectBattery() {
  try {
    if (typeof navigator.getBattery !== "function") return null;
    const battery = await navigator.getBattery();
    return {
      level_percent: Math.round(battery.level * 100),
      charging: Boolean(battery.charging),
    };
  } catch {
    return null;
  }
}

function isStandalone() {
  try {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches ||
      navigator.standalone === true
    );
  } catch {
    return false;
  }
}

async function detect() {
  const ua = navigator.userAgent;
  const highEntropy = await getHighEntropy();
  const touch = navigator.maxTouchPoints || 0;
  const info = {
    ua,
    os: detectOs(ua, highEntropy, touch),
    browser: detectBrowser(ua, highEntropy),
    model: detectModel(ua, highEntropy, touch),
    platform: navigator.userAgentData?.platform || navigator.platform || "",
    arch: detectArch(highEntropy),
    cores: Math.min(Math.max(1, Math.floor(navigator.hardwareConcurrency || 1)), 4096),
    memoryGb: Number.isFinite(navigator.deviceMemory) && navigator.deviceMemory > 0 ? navigator.deviceMemory : null,
    gpu: detectGpu(),
    touch,
    language: navigator.language || "",
    limited: isReducedAndroidUa(ua) && !highEntropy?.model,
    timezone: (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
      } catch {
        return "";
      }
    })(),
    screen: {
      width: screen.width,
      height: screen.height,
      avail_width: screen.availWidth,
      avail_height: screen.availHeight,
      pixel_ratio: Math.round(window.devicePixelRatio * 100) / 100,
      color_depth: screen.colorDepth,
    },
    storage: await detectStorage(),
    network: detectNetwork(),
    battery: await detectBattery(),
    pwa: isStandalone(),
  };

  state.info = info;
  state.defaultName =
    info.model ||
    (info.os.startsWith("iOS") || info.os === "iPadOS"
      ? "iPhone"
      : info.os.startsWith("Android")
        ? "HP Android"
        : info.platform || "Perangkat");
  return info;
}

/* ---------------------------------------------------------------- payload */

function buildPayload() {
  const info = state.info;
  const name = nameInput.value.trim() || state.defaultName;
  const payload = {
    device_id: state.deviceId,
    hostname: name.slice(0, 253),
    os: info.os,
    kernel: "",
    arch: info.arch,
    cpu: { model: "Tidak dapat diakses browser", cores: info.cores },
    gpu: info.gpu,
    disks: [],
    ipv4: "",
    timestamp: new Date().toISOString(),
    agent: `speclens-web/${AGENT_VERSION}`,
    client: {
      type: "web",
      browser: info.browser,
      platform: info.platform,
      language: info.language,
      timezone: info.timezone,
      user_agent: info.ua,
      touch_points: info.touch,
      pwa: info.pwa,
      screen: info.screen,
    },
  };
  if (info.model) payload.client.model = info.model;
  if (info.memoryGb) payload.client.memory_gb = info.memoryGb;
  if (info.storage) payload.client.storage = info.storage;
  if (info.network) payload.client.network = info.network;
  if (info.battery) payload.client.battery = info.battery;
  return payload;
}

/* ---------------------------------------------------------------- rendering */

function row(label, value) {
  return el("div", { class: "kv-row" }, [
    el("dt", { text: label }),
    el("dd", { text: value }),
  ]);
}

function formatScreen(screenInfo) {
  if (!screenInfo?.width || !screenInfo?.height) return "—";
  const ratio = screenInfo.pixel_ratio ? ` · ${screenInfo.pixel_ratio}x` : "";
  const depth = screenInfo.color_depth ? ` · ${screenInfo.color_depth}-bit` : "";
  return `${screenInfo.width}×${screenInfo.height} px${ratio}${depth}`;
}

function formatNetwork(network) {
  return formatNetworkInfo(network) || "Tidak tersedia di browser ini";
}

function formatBattery(battery) {
  if (!battery) return "Tidak tersedia di browser ini";
  const level = Number.isFinite(battery.level_percent) ? `${battery.level_percent}%` : "—";
  return `${level}${battery.charging ? " · sedang diisi" : ""}`;
}

function renderPreview() {
  const info = state.info;
  const preview = qs("#specPreview");
  const rows = [
    row("OS", info.os || "—"),
    row("Model", info.model || (info.limited ? "Disamarkan browser (butuh HTTPS)" : "Tidak terdeteksi browser")),
    row("Browser", info.browser),
    row("CPU", `${info.cores} thread logis · model CPU tidak tersedia`),
    row("RAM", info.memoryGb ? `± ${info.memoryGb} GB (perkiraan API browser, total tidak dapat diakses)` : "Tidak dapat diakses browser"),
    row("GPU", info.gpu || "Tidak terdeteksi"),
    row("Layar", formatScreen(info.screen)),
    row("Touch", info.touch > 0 ? `${info.touch} titik sentuh` : "Tidak ada"),
    row("Bahasa", [info.language, info.timezone].filter(Boolean).join(" · ") || "—"),
    row("Jaringan", formatNetwork(info.network)),
    row("Baterai", formatBattery(info.battery)),
    row(
      "Penyimpanan situs",
      info.storage
        ? `${formatBytes(info.storage.usage_bytes)} terpakai dari ${formatBytes(info.storage.quota_bytes)}`
        : "Tidak tersedia di browser ini",
    ),
    row("Mode", info.pwa ? "PWA / layar utama" : "Tab browser"),
  ];
  preview.replaceChildren(...rows);
  const limitNote = qs("#httpLimitNote");
  if (limitNote) limitNote.hidden = !info.limited;
}

function refreshJson() {
  jsonPreview.textContent = JSON.stringify(buildPayload(), null, 2);
}

function setStatus(status, text) {
  const node = qs("#scanStatus");
  node.dataset.state = status;
  qs("#scanStatusText").textContent = text;
}

function showError(message) {
  errorText.textContent = message;
  errorBox.hidden = false;
}

function clearError() {
  errorBox.hidden = true;
}

function updateSendState() {
  sendBtn.disabled = !state.ready || state.sending || !state.token;
  sendBtn.textContent = state.sending ? "Mengirim…" : "Kirim ke Dashboard";
}

/* ---------------------------------------------------------------- actions */

async function sendReport() {
  if (!state.ready || state.sending) return;
  if (!state.token) {
    showError("Halaman ini belum terhubung ke akun. Buka dashboard, masuk atau daftar, lalu pindai QR / salin tautan agent mobile.");
    return;
  }
  state.sending = true;
  updateSendState();
  setStatus("sending", "Mengirim laporan ke dashboard…");
  clearError();

  try {
    const payload = buildPayload();
    const response = await fetchJson("/api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
      body: JSON.stringify(payload),
    });
    setStatus("sent", "Laporan tersimpan");
    const detailLink = qs("#detailLink");
    detailLink.href = `/device/${encodeURIComponent(response.device_id)}`;
    qs("#successText").textContent = `${payload.hostname} sudah tercatat di dashboard (laporan ke-${response.report_count}).`;
    successCard.hidden = false;
    successCard.scrollIntoView({ behavior: "smooth", block: "center" });
    toast("Spesifikasi terkirim");
  } catch (error) {
    if (error.status === 401) {
      state.token = null;
      try {
        localStorage.removeItem(TOKEN_KEY);
      } catch {
        /* ignore */
      }
      updateTokenState();
      showError("Token akun tidak valid atau sudah diganti. Buka dashboard lalu pindai QR / salin tautan agent mobile yang baru.");
      setStatus("error", "Token tidak valid");
      return;
    }
    const offline = typeof navigator.onLine === "boolean" && !navigator.onLine;
    showError(
      offline
        ? "Tidak ada koneksi internet. Sambungkan perangkat lalu coba lagi."
        : `Gagal mengirim laporan: ${error.message}`,
    );
    setStatus("error", "Gagal mengirim");
  } finally {
    state.sending = false;
    updateSendState();
  }
}

async function scanAgain() {
  successCard.hidden = true;
  clearError();
  setStatus("busy", "Memperbarui data perangkat…");
  try {
    await detect();
    renderPreview();
    refreshJson();
    setStatus("ready", "Data siap dikirim");
  } catch (error) {
    setStatus("error", "Deteksi gagal");
    showError(`Gagal mendeteksi perangkat: ${error.message}`);
  }
}

function setupInstall() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.installEvent = event;
    installBtn.hidden = false;
  });

  installBtn.addEventListener("click", async () => {
    if (!state.installEvent) return;
    state.installEvent.prompt();
    try {
      const choice = await state.installEvent.userChoice;
      if (choice.outcome === "accepted") {
        installBtn.hidden = true;
        toast("SpecLens dipasang");
      }
    } catch {
      /* ignore */
    }
    state.installEvent = null;
  });

  window.addEventListener("appinstalled", () => {
    installBtn.hidden = true;
    toast("SpecLens dipasang");
  });

  if (state.info?.pwa) {
    installBtn.hidden = true;
    const intro = qs(".install-intro");
    if (intro) intro.textContent = "SpecLens sudah berjalan sebagai aplikasi di layar utama.";
  }

  if (!window.isSecureContext) {
    secureNote.hidden = false;
    if (!state.info?.pwa) installBtn.hidden = true;
  }
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {
    /* offline cache is optional */
  });
}

async function init() {
  state.deviceId = getOrCreateDeviceId();
  state.token = loadIngestToken();
  updateTokenState();
  registerServiceWorker();

  try {
    await detect();
    state.ready = true;
    nameInput.value = state.defaultName;
    nameInput.placeholder = state.defaultName;
    renderPreview();
    refreshJson();
    setStatus("ready", "Data siap dikirim");
    updateSendState();
  } catch (error) {
    setStatus("error", "Deteksi gagal");
    showError(`Gagal mendeteksi perangkat: ${error.message}`);
  }

  setupInstall();

  sendBtn.addEventListener("click", sendReport);
  qs("#scanAgainBtn").addEventListener("click", scanAgain);

  jsonBtn.addEventListener("click", () => {
    const open = jsonPreview.hidden;
    jsonPreview.hidden = !open;
    jsonBtn.setAttribute("aria-expanded", String(open));
    jsonBtn.textContent = open ? "Sembunyikan JSON" : "Lihat JSON";
    if (open) refreshJson();
  });

  nameInput.addEventListener(
    "input",
    debounce(() => {
      if (!jsonPreview.hidden) refreshJson();
    }, 150),
  );

  window.addEventListener("online", () => {
    if (!state.sending) setStatus("ready", "Kembali online · data siap dikirim");
  });
  window.addEventListener("offline", () => {
    if (!state.sending) setStatus("error", "Offline · laporan belum bisa dikirim");
  });

}

init();
