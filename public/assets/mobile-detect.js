/**
 * Pure user-agent / client-hint detection helpers for the mobile agent.
 * No DOM access so they can be unit-tested in Node.
 */

// Chrome's User-Agent Reduction freezes Android details to "Android 10; K"
// when high-entropy client hints are unavailable (e.g. plain HTTP LAN).
const REDUCED_ANDROID_RE = /Android\s+[\d.]+;\s*K\s*[;)]/i;

export function isReducedAndroidUa(ua = "") {
  return REDUCED_ANDROID_RE.test(String(ua));
}

function isIpadOs(ua, maxTouchPoints) {
  return /Macintosh/.test(ua) && maxTouchPoints > 1;
}

/**
 * @param {string} ua navigator.userAgent
 * @param {{platform?: string, platformVersion?: string}|null} he High-entropy UA-CH values
 * @param {number} [maxTouchPoints]
 */
export function detectOs(ua = "", he = null, maxTouchPoints = 0) {
  if (he?.platform) {
    const major = String(he.platformVersion ?? "").split(".")[0];
    switch (he.platform) {
      case "Android":
        return `Android${major && major !== "0" ? ` ${major}` : ""}`;
      case "Windows":
        return "Windows 10/11";
      case "macOS":
        return `macOS${major ? ` ${major}` : ""}`;
      case "Chrome OS":
        return `ChromeOS${major ? ` ${major}` : ""}`;
      case "Linux":
        return "Linux";
      default:
        return he.platform;
    }
  }

  // Avoid claiming "Android 10" from Chrome's frozen reduced UA.
  if (isReducedAndroidUa(ua)) return "Android";

  const android = /Android\s+([\d.]+)/i.exec(ua);
  if (android) return `Android ${android[1]}`;
  if (isIpadOs(ua, maxTouchPoints)) return "iPadOS";
  if (/iPhone|iPad|iPod/.test(ua)) {
    const match = /OS\s+(\d+)[._](\d+)(?:[._](\d+))?/.exec(ua);
    const version = match ? [match[1], match[2], match[3]].filter(Boolean).join(".") : "";
    return `iOS${version ? ` ${version}` : ""}`;
  }
  if (/Windows NT 10\.0/.test(ua)) return "Windows 10/11";
  if (/Windows NT 6\.3/.test(ua)) return "Windows 8.1";
  if (/Windows NT 6\.1/.test(ua)) return "Windows 7";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Mac OS X/.test(ua)) {
    const match = /Mac OS X\s+(\d+)[._](\d+)(?:[._](\d+))?/.exec(ua);
    const version = match ? [match[1], match[2], match[3]].filter(Boolean).join(".") : "";
    return `macOS${version ? ` ${version}` : ""}`;
  }
  if (/Linux/.test(ua)) return "Linux";
  return (typeof navigator !== "undefined" && navigator.platform) || "Tidak diketahui";
}

/**
 * @param {string} ua navigator.userAgent
 * @param {{fullVersionList?: Array<{brand?: string, version?: string}>}|null} he
 */
export function detectBrowser(ua = "", he = null) {
  const brands = he?.fullVersionList;
  if (Array.isArray(brands)) {
    const pick = brands.find(
      (brand) => brand && brand.brand && !/Not.?A.?Brand/i.test(brand.brand) && brand.brand !== "Chromium",
    );
    if (pick?.brand) {
      const major = String(pick.version ?? "").split(".")[0];
      return `${pick.brand}${major ? ` ${major}` : ""}`;
    }
  }
  const tests = [
    [/Edg(?:A|iOS)?\/(\d+)/, "Edge"],
    [/OPR\/(\d+)/, "Opera"],
    [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
    [/FxiOS\/(\d+)/, "Firefox"],
    [/Firefox\/(\d+)/, "Firefox"],
    [/CriOS\/(\d+)/, "Chrome"],
    [/Chrome\/(\d+)/, "Chrome"],
    [/Version\/(\d+).*Safari/, "Safari"],
  ];
  for (const [pattern, name] of tests) {
    const match = pattern.exec(ua);
    if (match) return `${name} ${match[1]}`;
  }
  return "Browser";
}

/**
 * @param {string} ua navigator.userAgent
 * @param {{model?: string}|null} he
 * @param {number} [maxTouchPoints]
 */
export function detectModel(ua = "", he = null, maxTouchPoints = 0) {
  if (he?.model) return he.model;

  if (/Android/i.test(ua)) {
    const match = /Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build[^;)]*)?[;)]/i.exec(ua);
    const model = match ? match[1].replace(/\s+wv$/i, "").trim() : "";
    // "K" is Chrome's reduced-UA placeholder. Returning "" keeps Android
    // devices from falling through to the desktop "Linux PC" label.
    return model && model !== "K" ? model : "";
  }
  if (isIpadOs(ua, maxTouchPoints)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/iPod/.test(ua)) return "iPod touch";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Linux/.test(ua)) return "Linux PC";
  return "";
}

/** @param {{architecture?: string, bitness?: string}|null} he */
export function detectArch(he = null) {
  if (!he?.architecture) return "";
  const arch = he.architecture;
  const bits = he.bitness;
  if (arch === "arm") return bits === "64" ? "arm64" : "arm";
  if (arch === "x86") return bits === "64" ? "x86_64" : "x86";
  return arch;
}
