import { qs, fetchJson } from "./util.js";

/** Redirect to the login page, preserving the current location. */
export function redirectToLogin() {
  const next = window.location.pathname + window.location.search + window.location.hash;
  const target = next && next !== "/" && !next.startsWith("/login") ? next : "/";
  window.location.replace(`/login?next=${encodeURIComponent(target)}`);
}

/** Fetch the signed-in user or redirect to /login when the session is missing. */
export async function requireAccount() {
  try {
    const data = await fetchJson("/api/auth/me");
    return data.user;
  } catch (error) {
    if (error.status === 401) {
      redirectToLogin();
      return null;
    }
    throw error;
  }
}

export function setupAccountControls(user) {
  const nameEl = qs("#accountName");
  if (nameEl) {
    nameEl.textContent = user.username;
    nameEl.hidden = false;
  }
  const logoutBtn = qs("#logoutBtn");
  if (logoutBtn) {
    logoutBtn.hidden = false;
    logoutBtn.addEventListener("click", async () => {
      try {
        await fetchJson("/api/auth/logout", { method: "POST" });
      } catch {
        /* redirect anyway */
      }
      window.location.href = "/login";
    });
  }
}
