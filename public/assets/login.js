import { qs, fetchJson } from "./util.js";

const form = qs("#authForm");
const usernameInput = qs("#username");
const passwordInput = qs("#password");
const confirmInput = qs("#passwordConfirm");
const confirmField = qs("#confirmField");
const codeInput = qs("#regCode");
const codeField = qs("#codeField");
const submitBtn = qs("#authSubmit");
const tabLogin = qs("#tabLogin");
const tabRegister = qs("#tabRegister");
const errorBox = qs("#authError");
const errorText = qs("#authErrorText");
const authTitle = qs("#authTitle");
const authSubtitle = qs("#authSubtitle");
const authNote = qs("#authNote");

const state = {
  mode: window.location.pathname === "/register" ? "register" : "login",
  allowRegistration: true,
  codeRequired: false,
};

const ERROR_MESSAGES = {
  invalid_credentials: "Username atau password salah.",
  username_taken: "Username sudah dipakai. Pilih username lain.",
  invalid_registration_code: "Kode pendaftaran salah.",
  registration_disabled: "Pendaftaran akun sedang ditutup oleh admin server.",
  rate_limited: "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.",
  invalid_input: "Data akun belum valid. Periksa username dan password.",
};

function showError(message) {
  if (!message) {
    errorBox.hidden = true;
    errorText.textContent = "";
    return;
  }
  errorText.textContent = message;
  errorBox.hidden = false;
}

function nextTarget() {
  const raw = new URLSearchParams(window.location.search).get("next") ?? "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return "/";
    if (url.pathname === "/login" || url.pathname === "/register") return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

function setMode(mode) {
  if (mode === "register" && !state.allowRegistration) mode = "login";
  state.mode = mode;
  const isRegister = mode === "register";
  tabLogin.setAttribute("aria-selected", String(!isRegister));
  tabRegister.setAttribute("aria-selected", String(isRegister));
  confirmField.hidden = !isRegister;
  codeField.hidden = !(isRegister && state.codeRequired);
  passwordInput.autocomplete = isRegister ? "new-password" : "current-password";
  submitBtn.textContent = isRegister ? "Daftar & mulai" : "Masuk";
  authTitle.textContent = isRegister ? "Buat akun SpecLens" : "Masuk ke SpecLens";
  authSubtitle.textContent = isRegister
    ? "Akun baru langsung punya dashboard dan tautan agent sendiri. Tidak perlu verifikasi email."
    : "Setiap akun punya daftar perangkat sendiri, jadi laporan perangkat Anda tidak tercampur dengan akun lain.";
  showError("");
  document.title = `${isRegister ? "Daftar" : "Masuk"} — SpecLens`;
}

function setSubmitting(busy) {
  submitBtn.disabled = busy;
  submitBtn.textContent = busy
    ? (state.mode === "register" ? "Mendaftarkan…" : "Memeriksa…")
    : (state.mode === "register" ? "Daftar & mulai" : "Masuk");
}

function localValidation(username, password) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/.test(username)) {
    return "Username harus 3–32 karakter: huruf, angka, titik, strip, atau garis bawah, dan diawali huruf/angka.";
  }
  if (state.mode === "login") {
    if (!password) return "Password wajib diisi.";
    return "";
  }
  if (password.length < 8) return "Password minimal 8 karakter.";
  if (password.length > 128) return "Password maksimal 128 karakter.";
  if (password !== confirmInput.value) return "Password dan ulanginya tidak sama.";
  return "";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  const validation = localValidation(username, password);
  if (validation) {
    showError(validation);
    return;
  }

  setSubmitting(true);
  showError("");
  try {
    const endpoint = state.mode === "register" ? "/api/auth/register" : "/api/auth/login";
    const body = { username, password };
    if (state.mode === "register" && state.codeRequired) body.code = codeInput.value.trim();
    await fetchJson(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    window.location.href = nextTarget();
  } catch (error) {
    let message = ERROR_MESSAGES[error.code] ?? error.message ?? "Gagal memproses akun.";
    if (error.code === "invalid_input" && Array.isArray(error.details) && error.details.length > 0) {
      message = error.details[0].message;
    }
    showError(message);
  } finally {
    setSubmitting(false);
  }
});

tabLogin.addEventListener("click", () => setMode("login"));
tabRegister.addEventListener("click", () => setMode("register"));
if (window.location.pathname === "/register") {
  // Keep the URL consistent when a visitor opens /register directly.
  setMode("register");
}

async function init() {
  try {
    const config = await fetchJson("/api/auth/config");
    state.allowRegistration = config.allow_registration !== false;
    state.codeRequired = Boolean(config.registration_code_required);
  } catch {
    /* keep defaults */
  }
  if (!state.allowRegistration) {
    tabRegister.hidden = true;
    authNote.textContent = "Pendaftaran akun sedang ditutup. Hubungi admin server bila Anda memerlukan akun.";
  }
  setMode(state.mode);

  // Already signed in? Go straight to the dashboard.
  try {
    await fetchJson("/api/auth/me");
    window.location.replace(nextTarget());
  } catch {
    /* not signed in yet */
  }
}

init();
