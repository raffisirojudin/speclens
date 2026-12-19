/**
 * Payload validation for POST /api/report.
 *
 * Rules:
 *  - Required fields must exist and be of the right type.
 *  - Optional fields are dropped (not fatal) when malformed, except IPv4/IPv6
 *    which reject the payload so agents surface bugs early.
 *  - All text is trimmed and stripped of control characters before storage.
 *  - Unknown keys are ignored so the agent can evolve without breaking clients.
 */

export const LIMITS = {
  deviceId: 128,
  hostname: 253,
  os: 160,
  kernel: 120,
  arch: 40,
  gpu: 300,
  ip: 64,
  disks: 64,
  diskName: 64,
  diskSize: 32,
  diskModel: 120,
  diskType: 24,
  cpuModel: 200,
  board: 120,
  agent: 80,
  maxMemoryMib: 16 * 1024 * 1024, // 16 TiB
  maxCores: 4096,
  maxUptime: 100 * 365 * 24 * 3600,
};

const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_RE = /^[0-9A-Fa-f:.]+$/;

export function isValidIPv4(value) {
  return typeof value === "string" && IPV4_RE.test(value);
}

/** Remove control characters (including newlines) and trim. */
export function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, maxLength);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asInteger(value, min, max) {
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) {
    return value >= min && value <= max ? value : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return parsed >= min && parsed <= max ? parsed : null;
  }
  return null;
}

function normalizeTimestamp(value, errors) {
  if (value === undefined || value === null || value === "") {
    return new Date().toISOString();
  }
  if (typeof value !== "string" || value.length > 40) {
    errors.push({ field: "timestamp", message: "must be an ISO 8601 string" });
    return new Date().toISOString();
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    errors.push({ field: "timestamp", message: "is not a valid date" });
    return new Date().toISOString();
  }
  const date = new Date(parsed);
  // Reject absurd values (before 2000 / more than a day in the future).
  if (date.getUTCFullYear() < 2000 || parsed > Date.now() + 24 * 3600 * 1000) {
    errors.push({ field: "timestamp", message: "is outside the accepted range" });
    return new Date().toISOString();
  }
  return date.toISOString();
}

function normalizeCpu(raw, errors) {
  if (raw === undefined || raw === null) {
    errors.push({ field: "cpu", message: "is required" });
    return null;
  }
  if (!isPlainObject(raw)) {
    errors.push({ field: "cpu", message: "must be an object" });
    return null;
  }
  const model = cleanText(raw.model, LIMITS.cpuModel);
  if (!model) {
    errors.push({ field: "cpu.model", message: "is required" });
  }
  const cores = asInteger(raw.cores, 1, LIMITS.maxCores);
  if (cores === null) {
    errors.push({ field: "cpu.cores", message: `must be an integer between 1 and ${LIMITS.maxCores}` });
  }
  if (errors.length > 0) return null;

  const cpu = { model, cores };
  const threads = asInteger(raw.threads, 1, LIMITS.maxCores);
  if (threads !== null) cpu.threads = threads;
  const physicalCores = asInteger(raw.physical_cores, 1, LIMITS.maxCores);
  if (physicalCores !== null) cpu.physical_cores = physicalCores;
  return cpu;
}

function normalizeDisks(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return [];
  const disks = [];
  for (const item of raw.slice(0, LIMITS.disks)) {
    if (!isPlainObject(item)) continue;
    const name = cleanText(item.name, LIMITS.diskName);
    if (!name) continue;
    const disk = { name };
    const size = cleanText(item.size, LIMITS.diskSize);
    if (size) disk.size = size;
    const model = cleanText(item.model, LIMITS.diskModel);
    if (model) disk.model = model;
    const type = cleanText(item.type, LIMITS.diskType);
    if (type) disk.type = type;
    if (typeof item.rotational === "boolean") disk.rotational = item.rotational;
    if (typeof item.removable === "boolean") disk.removable = item.removable;
    disks.push(disk);
  }
  return disks;
}

function normalizeClient(raw) {
  if (!isPlainObject(raw)) return undefined;
  const client = {};
  const text = (key, maxLength) => {
    const value = cleanText(raw[key], maxLength);
    if (value) client[key] = value;
  };

  text("type", 16);
  text("browser", 80);
  text("platform", 80);
  text("model", 80);
  text("language", 32);
  text("timezone", 64);
  text("user_agent", 400);
  if (typeof raw.pwa === "boolean") client.pwa = raw.pwa;
  const touchPoints = asInteger(raw.touch_points, 0, 100);
  if (touchPoints !== null) client.touch_points = touchPoints;
  const memoryGb = raw.memory_gb;
  if (typeof memoryGb === "number" && Number.isFinite(memoryGb) && memoryGb >= 0.1 && memoryGb <= 1024) {
    client.memory_gb = Math.round(memoryGb * 100) / 100;
  }

  if (isPlainObject(raw.screen)) {
    const screen = {};
    for (const key of ["width", "height", "avail_width", "avail_height"]) {
      const value = asInteger(raw.screen[key], 1, 100000);
      if (value !== null) screen[key] = value;
    }
    const ratio = raw.screen.pixel_ratio;
    if (typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0 && ratio <= 16) {
      screen.pixel_ratio = Math.round(ratio * 100) / 100;
    }
    const depth = asInteger(raw.screen.color_depth, 1, 64);
    if (depth !== null) screen.color_depth = depth;
    if (Object.keys(screen).length > 0) client.screen = screen;
  }

  if (isPlainObject(raw.storage)) {
    const storage = {};
    const quota = asInteger(raw.storage.quota_bytes, 0, 1e15);
    if (quota !== null) storage.quota_bytes = quota;
    const usage = asInteger(raw.storage.usage_bytes, 0, 1e15);
    if (usage !== null) storage.usage_bytes = usage;
    if (Object.keys(storage).length > 0) client.storage = storage;
  }

  if (isPlainObject(raw.network)) {
    const network = {};
    const type = cleanText(raw.network.type, 24);
    if (type) network.type = type;
    const effectiveType = cleanText(raw.network.effective_type, 24);
    if (effectiveType) network.effective_type = effectiveType;
    const downlink = raw.network.downlink_mbps;
    if (typeof downlink === "number" && Number.isFinite(downlink) && downlink >= 0 && downlink <= 100000) {
      network.downlink_mbps = Math.round(downlink * 10) / 10;
    }
    const rtt = asInteger(raw.network.rtt_ms, 0, 60000);
    if (rtt !== null) network.rtt_ms = rtt;
    if (Object.keys(network).length > 0) client.network = network;
  }

  if (isPlainObject(raw.battery)) {
    const battery = {};
    const level = asInteger(raw.battery.level_percent, 0, 100);
    if (level !== null) battery.level_percent = level;
    if (typeof raw.battery.charging === "boolean") battery.charging = raw.battery.charging;
    if (Object.keys(battery).length > 0) client.battery = battery;
  }

  return Object.keys(client).length > 0 ? client : undefined;
}

function normalizeBoard(raw) {
  if (!isPlainObject(raw)) return undefined;
  const board = {};
  const vendor = cleanText(raw.vendor, LIMITS.board);
  if (vendor) board.vendor = vendor;
  const model = cleanText(raw.model, LIMITS.board);
  if (model) board.model = model;
  const bios = cleanText(raw.bios_version, LIMITS.board);
  if (bios) board.bios_version = bios;
  return Object.keys(board).length > 0 ? board : undefined;
}

/**
 * Validate and normalize a raw report payload.
 * @param {unknown} input
 * @returns {{ok: true, value: object} | {ok: false, errors: Array<{field: string, message: string}>}}
 */
export function validateReport(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ field: "$", message: "payload must be a JSON object" }] };
  }

  const deviceId = typeof input.device_id === "string" ? input.device_id.trim() : "";
  if (!DEVICE_ID_RE.test(deviceId)) {
    errors.push({
      field: "device_id",
      message: "must be 4-128 characters of letters, digits, dot, dash, underscore or colon",
    });
  }

  const hostname = cleanText(input.hostname, LIMITS.hostname);
  if (!hostname) errors.push({ field: "hostname", message: "is required" });

  const os = cleanText(input.os, LIMITS.os);
  if (!os) errors.push({ field: "os", message: "is required" });

  const kernel = cleanText(input.kernel, LIMITS.kernel);
  const arch = cleanText(input.arch, LIMITS.arch);

  const cpu = normalizeCpu(input.cpu, errors);

  // Native agents always know the total RAM. Browser-based agents (phones,
  // tablets) cannot access it, so the field is optional and stored as 0.
  let memoryMib = 0;
  if (input.memory_mib !== undefined && input.memory_mib !== null) {
    const parsed = asInteger(input.memory_mib, 1, LIMITS.maxMemoryMib);
    if (parsed === null) {
      errors.push({
        field: "memory_mib",
        message: `must be an integer between 1 and ${LIMITS.maxMemoryMib}`,
      });
    } else {
      memoryMib = parsed;
    }
  }

  const ipv4 = cleanText(input.ipv4, LIMITS.ip);
  if (ipv4 && !isValidIPv4(ipv4)) {
    errors.push({ field: "ipv4", message: "must be a valid IPv4 address" });
  }
  const ipv6 = cleanText(input.ipv6, LIMITS.ip);
  if (ipv6 && (!IPV6_RE.test(ipv6) || !ipv6.includes(":"))) {
    errors.push({ field: "ipv6", message: "must be a valid IPv6 address" });
  }

  if (errors.length > 0) return { ok: false, errors };

  const report = {
    device_id: deviceId,
    hostname,
    os,
    kernel,
    arch,
    cpu,
    memory_mib: memoryMib,
    gpu: cleanText(input.gpu, LIMITS.gpu),
    disks: normalizeDisks(input.disks),
    ipv4,
    ipv6,
    timestamp: normalizeTimestamp(input.timestamp, errors),
  };

  const board = normalizeBoard(input.board);
  if (board) report.board = board;

  const client = normalizeClient(input.client);
  if (client) report.client = client;

  const uptime = asInteger(input.uptime_seconds, 0, LIMITS.maxUptime);
  if (uptime !== null) report.uptime_seconds = uptime;

  const agent = cleanText(input.agent, LIMITS.agent);
  if (agent) report.agent = agent;

  const virtualization = cleanText(input.virtualization, 32);
  if (virtualization) report.virtualization = virtualization;

  const scanMs = asInteger(input.scan_duration_ms, 0, 600000);
  if (scanMs !== null) report.scan_duration_ms = scanMs;

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: report };
}
