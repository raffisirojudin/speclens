import {
  qs, qsa, el, formatMemory, relativeTime, formatDateTime, osFamily, osIcon,
  toast, fetchJson, debounce, copyText,
} from "./util.js";
import { redirectToLogin, requireAccount, setupAccountControls } from "./auth-client.js";

const state = {
  devices: [],
  stats: { devices: 0, memory_mib: 0, last_scan: null },
  query: "",
  lastSignature: "",
  errorShown: false,
};

const grid = qs("#deviceGrid");
const emptyState = qs("#emptyState");
const toolbarMeta = qs("#resultCount");
const errorBox = qs("#errorState");
const errorText = qs("#errorText");
const searchInput = qs("#searchInput");
const dialog = qs("#addDialog");

const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7M6.5 7l.8 12a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8l.8-12M10 11v6M14 11v6"/></svg>';
const ICON_ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

function setError(message) {
  if (message) {
    errorText.textContent = message;
    errorBox.hidden = false;
    state.errorShown = true;
  } else {
    errorBox.hidden = true;
    state.errorShown = false;
  }
}

function renderStats() {
  qs("#statDevices").textContent = String(state.stats.devices ?? state.devices.length);
  const mem = qs("#statMemory");
  mem.replaceChildren(
    document.createTextNode(formatMemory(state.stats.memory_mib)),
    el("small", { text: state.stats.memory_mib ? ` ${Number(state.stats.memory_mib).toLocaleString("id-ID")} MiB` : "" }),
  );
  const last = qs("#statLastScan");
  if (state.stats.last_scan) {
    last.replaceChildren(
      document.createTextNode(relativeTime(state.stats.last_scan)),
      el("small", { text: ` · ${formatDateTime(state.stats.last_scan)}` }),
    );
    last.title = formatDateTime(state.stats.last_scan);
  } else {
    last.textContent = "—";
  }
}

function cardHref(device) {
  return `/device/${encodeURIComponent(device.device_id)}`;
}

function renderCard(device) {
  const family = osFamily(device.os);
  const href = cardHref(device);
  const open = () => {
    window.location.href = href;
  };

  const card = el("article", {
    class: "device-card",
    tabindex: "0",
    role: "link",
    "aria-label": `Lihat detail perangkat ${device.hostname}`,
  });
  card.addEventListener("click", (event) => {
    if (event.target.closest(".card-delete")) return;
    open();
  });
  card.addEventListener("keydown", (event) => {
    if (event.target !== card) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  });

  const badge = device.report_count > 1
    ? el("span", { class: "device-badge", text: `${device.report_count}× laporan`, title: `Dilaporkan ${device.report_count} kali` })
    : null;

  const head = el("div", { class: "device-card-head" }, [
    osIcon(family),
    el("div", { class: "device-title" }, [
      el("div", { class: "device-name", text: device.hostname, title: device.hostname }),
      el("div", { class: "device-os", text: device.os, title: device.os }),
    ]),
    badge,
  ]);

  const cpuLine = device.cpu?.model
    ? `${device.cpu.model}${device.cpu.cores ? ` · ${device.cpu.cores} threads` : ""}`
    : "—";

  const specs = el("dl", { class: "spec-list" }, [
    el("div", { class: "spec-row" }, [el("dt", { text: "CPU" }), el("dd", { text: cpuLine, title: cpuLine })]),
    el("div", { class: "spec-row" }, [el("dt", { text: "RAM" }), el("dd", { text: formatMemory(device.memory_mib) })]),
    el("div", { class: "spec-row" }, [el("dt", { text: "GPU" }), el("dd", { text: device.gpu || "—", title: device.gpu || "" })]),
    el("div", { class: "spec-row" }, [el("dt", { text: "IP" }), el("dd", { class: "mono", text: device.ipv4 || "—" })]),
  ]);

  const deleteBtn = el("button", {
    class: "card-delete",
    type: "button",
    title: `Hapus ${device.hostname}`,
    "aria-label": `Hapus perangkat ${device.hostname}`,
  });
  deleteBtn.innerHTML = ICON_TRASH;
  deleteBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    removeDevice(device);
  });

  const openHint = el("span", { class: "open-hint" });
  openHint.innerHTML = `${ICON_ARROW} Detail`;

  const foot = el("div", { class: "device-card-foot" }, [
    el("span", { text: `Diperbarui ${relativeTime(device.updated_at)}`, title: formatDateTime(device.updated_at) }),
    el("span", { class: "device-card-actions" }, [openHint, deleteBtn]),
  ]);

  card.append(head, specs, foot);
  return card;
}

function filteredDevices() {
  const query = state.query.trim().toLowerCase();
  if (!query) return state.devices;
  const terms = query.split(/\s+/);
  return state.devices.filter((device) => {
    const haystack = [
      device.hostname, device.os, device.kernel, device.arch,
      device.cpu?.model, device.gpu, device.ipv4, device.device_id,
      device.client?.model, device.client?.browser, device.client?.platform,
    ].filter(Boolean).join(" ").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function render() {
  const devices = filteredDevices();
  renderStats();

  const isFiltering = state.query.trim().length > 0;
  grid.replaceChildren(...devices.map(renderCard));
  grid.setAttribute("aria-busy", "false");
  grid.hidden = devices.length === 0;

  if (devices.length === 0) {
    emptyState.hidden = false;
    const title = emptyState.querySelector("h2");
    const text = emptyState.querySelector("p");
    const button = qs("#emptyAddBtn");
    if (isFiltering && state.devices.length > 0) {
      title.textContent = "Tidak ada hasil";
      text.textContent = `Tidak ada perangkat yang cocok dengan "${state.query.trim()}". Coba kata kunci lain.`;
      button.hidden = true;
    } else {
      title.textContent = "Belum ada perangkat";
      text.textContent = "Jalankan perintah pemindaian di terminal perangkat, atau gunakan tab HP / Tablet untuk perangkat tanpa terminal. Hasilnya akan muncul di sini secara otomatis.";
      button.hidden = false;
    }
  } else {
    emptyState.hidden = true;
  }

  toolbarMeta.textContent = isFiltering
    ? `${devices.length} dari ${state.devices.length} perangkat`
    : `${state.devices.length} perangkat`;
}

async function load({ silent = false } = {}) {
  try {
    const data = await fetchJson(`/api/devices?t=${Date.now()}`);
    state.devices = Array.isArray(data.devices) ? data.devices : [];
    state.stats = data.stats ?? state.stats;
    setError(null);
  } catch (error) {
    if (error.status === 401) {
      redirectToLogin();
      return;
    }
    if (!silent || !state.errorShown) {
      setError(`Gagal memuat data dari server: ${error.message}`);
    }
    if (silent) return;
  }

  const signature = state.devices.map((d) => `${d.device_id}:${d.updated_at}:${d.report_count}`).join("|")
    + `#${state.stats.memory_mib}`;
  if (!silent || signature !== state.lastSignature) {
    state.lastSignature = signature;
    render();
  }
}

async function removeDevice(device) {
  const confirmed = window.confirm(`Hapus perangkat "${device.hostname}" dari dashboard?`);
  if (!confirmed) return;
  try {
    await fetchJson(`/api/devices/${encodeURIComponent(device.device_id)}`, { method: "DELETE" });
    toast("Perangkat dihapus");
    await load();
  } catch (error) {
    if (error.status === 401) {
      redirectToLogin();
      return;
    }
    toast(`Gagal menghapus: ${error.message}`, "error");
  }
}

/* ---------------------------------------------------------------- dialog */

function setupDialog() {
  const open = () => {
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  };
  const close = () => {
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  };

  qs("#addBtn").addEventListener("click", open);
  qs("#emptyAddBtn").addEventListener("click", open);
  qs("#closeDialogBtn").addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });

  const tabs = qsa(".tab", dialog);
  const panels = qsa(".tab-panel", dialog);
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      tabs.forEach((other) => other.setAttribute("aria-selected", String(other === tab)));
      const panelId = tab.getAttribute("aria-controls");
      panels.forEach((panel) => {
        panel.hidden = panel.id !== panelId;
      });
    });
  });

  qsa("[data-copy-target]", dialog).forEach((button) => {
    button.addEventListener("click", async () => {
      const target = document.getElementById(button.dataset.copyTarget);
      const ok = await copyText(target?.textContent ?? "");
      toast(ok ? "Perintah disalin ke clipboard" : "Gagal menyalin", ok ? "ok" : "error");
    });
  });
}

async function fillCommands() {
  let commands;
  try {
    commands = await fetchJson("/api/install-commands");
  } catch (error) {
    if (error.status === 401) {
      redirectToLogin();
      return;
    }
    const message = `Gagal memuat perintah: ${error.message}`;
    for (const id of ["cmdUnix", "cmdUnixDry", "cmdWindows", "cmdWindowsDry", "cmdMobile"]) {
      qs(`#${id}`).textContent = message;
    }
    return;
  }

  qs("#cmdUnix").textContent = commands.unix;
  qs("#cmdUnixDry").textContent = commands.unix_dry;
  qs("#cmdWindows").textContent = commands.windows;
  qs("#cmdWindowsDry").textContent = commands.windows_dry;
  qs("#cmdMobile").textContent = commands.mobile;

  const qrLink = qs("#mobileQrLink");
  const qrImg = qs("#mobileQr");
  qrLink.href = commands.mobile;
  qrLink.classList.remove("is-unavailable");
  qrImg.addEventListener("error", () => qrLink.classList.add("is-unavailable"), { once: true });
  qrImg.src = `/api/qr.svg?text=${encodeURIComponent(commands.mobile)}`;
}

/* ---------------------------------------------------------------- init */

function setupAccountActions() {
  const rotateBtn = qs("#rotateTokenBtn");
  if (!rotateBtn) return;
  rotateBtn.addEventListener("click", async () => {
    const confirmed = window.confirm("Ganti token akun? Perintah dan tautan agent yang lama tidak bisa mengirim laporan lagi.");
    if (!confirmed) return;
    rotateBtn.disabled = true;
    try {
      await fetchJson("/api/auth/rotate-token", { method: "POST" });
      toast("Token diganti. Salin ulang perintah atau QR baru.");
      await fillCommands();
    } catch (error) {
      if (error.status === 401) {
        redirectToLogin();
        return;
      }
      toast(`Gagal mengganti token: ${error.message}`, "error");
    } finally {
      rotateBtn.disabled = false;
    }
  });
}

async function init() {
  let user;
  try {
    user = await requireAccount();
  } catch (error) {
    setError(`Gagal memeriksa sesi: ${error.message}`);
    return;
  }
  if (!user) return;
  setupAccountControls(user);
  setupAccountActions();
  setupDialog();
  fillCommands();

  qs("#refreshBtn").addEventListener("click", async () => {
    await load();
    if (!state.errorShown) toast("Data diperbarui");
  });

  searchInput.addEventListener("input", debounce(() => {
    state.query = searchInput.value;
    render();
  }, 120));

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") load({ silent: true });
  });

  setInterval(() => {
    if (document.visibilityState === "visible") load({ silent: true });
  }, 15000);

  load();
}

init();
