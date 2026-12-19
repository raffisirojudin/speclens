/**
 * Minimal QR Code encoder (byte mode, error correction level M, versions 1-10).
 *
 * Written for SpecLens so the dashboard can show a scannable link to the
 * mobile agent without any third-party runtime dependency. The output is a
 * square matrix of 0/1 modules (without quiet zone).
 *
 * Reference: ISO/IEC 18004. Tables below cover EC level M only, which is what
 * the dashboard needs (short URLs, good resilience for phone screens).
 */

const VERSIONS = {
  1: { ec: 10, blocks: [16] },
  2: { ec: 16, blocks: [28] },
  3: { ec: 26, blocks: [44] },
  4: { ec: 18, blocks: [32, 32] },
  5: { ec: 24, blocks: [43, 43] },
  6: { ec: 16, blocks: [27, 27, 27, 27] },
  7: { ec: 18, blocks: [31, 31, 31, 31] },
  8: { ec: 22, blocks: [38, 38, 39, 39] },
  9: { ec: 22, blocks: [36, 36, 36, 37, 37] },
  10: { ec: 26, blocks: [43, 43, 43, 43, 44] },
};

const ALIGNMENT = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

export const MAX_QR_BYTES = 213; // version 10-M, byte mode capacity

/* ---------------------------------------------------------------- GF(256) */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, generator, degree) {
  const remainder = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[degree - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < degree; i++) {
        remainder[i] ^= gfMul(generator[i + 1], factor);
      }
    }
  }
  return remainder;
}

/* ---------------------------------------------------------------- helpers */

function capacityBytes(version) {
  const spec = VERSIONS[version];
  if (!spec) return 0;
  const dataCodewords = spec.blocks.reduce((sum, size) => sum + size, 0);
  const countBits = version <= 9 ? 8 : 16;
  return Math.floor((dataCodewords * 8 - 4 - countBits) / 8);
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: throw new RangeError("invalid mask");
  }
}

function buildBase(version, size) {
  const modules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);
  const set = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y * size + x] = dark ? 1 : 0;
    isFunction[y * size + x] = 1;
  };

  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  for (let i = 8; i < size - 8; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }

  const centers = ALIGNMENT[version];
  for (const cy of centers) {
    for (const cx of centers) {
      const overlapsFinder =
        (cx <= 8 && cy <= 8) || (cx >= size - 9 && cy <= 8) || (cx <= 8 && cy >= size - 9);
      if (overlapsFinder) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          set(cx + dx, cy + dy, dist !== 1);
        }
      }
    }
  }

  // Dark module.
  set(8, size - 8, true);

  // Reserve format information areas.
  for (let i = 0; i <= 5; i++) set(8, i, false);
  set(8, 7, false);
  set(8, 8, false);
  set(7, 8, false);
  for (let i = 9; i < 15; i++) set(14 - i, 8, false);
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, false);
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, false);

  // Reserve version information areas (versions 7+).
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, false);
      set(b, a, false);
    }
  }

  return { modules, isFunction, set };
}

function placeData(base, codewords, size) {
  const modules = base.modules.slice();
  const isFunction = base.isFunction;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const y = upward ? size - 1 - vert : vert;
      for (let c = 0; c < 2; c++) {
        const x = right - c;
        if (isFunction[y * size + x]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
        modules[y * size + x] = bit;
      }
    }
    upward = !upward;
  }
  return modules;
}

function writeFormat(modules, size, mask) {
  const ecBits = 0; // level M
  const data = (ecBits << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const set = (x, y, bit) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y * size + x] = bit ? 1 : 0;
  };
  const bitAt = (i) => ((bits >>> i) & 1) !== 0;

  for (let i = 0; i <= 5; i++) set(8, i, bitAt(i));
  set(8, 7, bitAt(6));
  set(8, 8, bitAt(7));
  set(7, 8, bitAt(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bitAt(i));

  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bitAt(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bitAt(i));

  set(8, size - 8, true); // dark module
}

function writeVersion(modules, size, version) {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) !== 0;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    modules[b * size + a] = bit ? 1 : 0;
    modules[a * size + b] = bit ? 1 : 0;
  }
}

function applyMask(base, codewords, size, version, mask) {
  const modules = placeData(base, codewords, size);
  const isFunction = base.isFunction;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunction[y * size + x] && maskBit(mask, x, y)) {
        modules[y * size + x] ^= 1;
      }
    }
  }
  writeFormat(modules, size, mask);
  if (version >= 7) writeVersion(modules, size, version);
  return modules;
}

function penaltyScore(modules, size) {
  let score = 0;

  for (let y = 0; y < size; y++) {
    let color = 0;
    let run = 0;
    for (let x = 0; x < size; x++) {
      const value = modules[y * size + x];
      if (value === color) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score++;
      } else {
        color = value;
        run = 1;
      }
    }
  }
  for (let x = 0; x < size; x++) {
    let color = 0;
    let run = 0;
    for (let y = 0; y < size; y++) {
      const value = modules[y * size + x];
      if (value === color) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score++;
      } else {
        color = value;
        run = 1;
      }
    }
  }

  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const value = modules[y * size + x];
      if (
        value === modules[y * size + x + 1] &&
        value === modules[(y + 1) * size + x] &&
        value === modules[(y + 1) * size + x + 1]
      ) {
        score += 3;
      }
    }
  }

  const patternA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const patternB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const scanLine = (get) => {
    for (let i = 0; i + 11 <= size; i++) {
      let a = true;
      let b = true;
      for (let j = 0; j < 11; j++) {
        const value = get(i + j);
        if (value !== patternA[j]) a = false;
        if (value !== patternB[j]) b = false;
        if (!a && !b) break;
      }
      if (a) score += 40;
      if (b) score += 40;
    }
  };
  for (let y = 0; y < size; y++) scanLine((i) => modules[y * size + i]);
  for (let x = 0; x < size; x++) scanLine((i) => modules[i * size + x]);

  let dark = 0;
  for (let i = 0; i < modules.length; i++) dark += modules[i];
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;

  return score;
}

/* ---------------------------------------------------------------- encoder */

/**
 * @param {string} text
 * @param {{version?: number, mask?: number}} [options]
 * @returns {{version: number, size: number, mask: number, modules: Uint8Array}}
 */
export function createQr(text, options = {}) {
  const bytes = new TextEncoder().encode(String(text));
  let version = options.version;
  if (!version) {
    for (let candidate = 1; candidate <= 10; candidate++) {
      if (bytes.length <= capacityBytes(candidate)) {
        version = candidate;
        break;
      }
    }
    if (!version) {
      throw new RangeError(`QR payload too long (${bytes.length} bytes, max ${MAX_QR_BYTES})`);
    }
  }
  if (!VERSIONS[version]) throw new RangeError(`unsupported QR version: ${version}`);
  if (bytes.length > capacityBytes(version)) {
    throw new RangeError(`payload does not fit QR version ${version}`);
  }

  const spec = VERSIONS[version];
  const totalDataCodewords = spec.blocks.reduce((sum, size) => sum + size, 0);
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };

  push(0b0100, 4); // byte mode
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);

  const capacityBits = totalDataCodewords * 8;
  push(0, Math.min(4, Math.max(0, capacityBits - bits.length)));
  while (bits.length % 8 !== 0) bits.push(0);
  for (let pad = 0; bits.length < capacityBits; pad++) {
    push(pad % 2 === 0 ? 0xec : 0x11, 8);
  }

  const dataCodewords = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bits.length; i++) {
    dataCodewords[i >> 3] |= bits[i] << (7 - (i & 7));
  }

  const dataBlocks = [];
  let offset = 0;
  for (const length of spec.blocks) {
    dataBlocks.push(dataCodewords.slice(offset, offset + length));
    offset += length;
  }

  const generator = rsGenerator(spec.ec);
  const ecBlocks = dataBlocks.map((block) => rsRemainder(block, generator, spec.ec));

  const codewords = [];
  const maxDataLength = Math.max(...spec.blocks);
  for (let i = 0; i < maxDataLength; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) codewords.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ec; i++) {
    for (const block of ecBlocks) codewords.push(block[i]);
  }

  const size = 17 + version * 4;
  const base = buildBase(version, size);

  let mask = options.mask;
  if (mask === undefined) {
    let bestScore = Infinity;
    for (let candidate = 0; candidate < 8; candidate++) {
      const candidateModules = applyMask(base, codewords, size, version, candidate);
      const score = penaltyScore(candidateModules, size);
      if (score < bestScore) {
        bestScore = score;
        mask = candidate;
      }
    }
  }
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) {
    throw new RangeError("mask must be an integer between 0 and 7");
  }

  return {
    version,
    size,
    mask,
    modules: applyMask(base, codewords, size, version, mask),
  };
}

/**
 * Render a QR matrix as an SVG string with a quiet zone.
 * @param {string} text
 * @param {{moduleSize?: number, margin?: number, dark?: string, light?: string}} [options]
 */
export function qrSvg(text, options = {}) {
  const { modules, size } = createQr(text);
  const margin = options.margin ?? 4;
  const moduleSize = options.moduleSize ?? 4;
  const dark = options.dark ?? "#000000";
  const light = options.light ?? "#ffffff";
  const total = (size + margin * 2) * moduleSize;

  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y * size + x]) {
        path += `M${(x + margin) * moduleSize} ${(y + margin) * moduleSize}h${moduleSize}v${moduleSize}h-${moduleSize}z`;
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${total}" ` +
    `viewBox="0 0 ${total} ${total}" role="img" aria-label="QR code">` +
    `<rect width="100%" height="100%" fill="${light}"/>` +
    `<path d="${path}" fill="${dark}" shape-rendering="crispEdges"/>` +
    `</svg>`
  );
}

export { capacityBytes };
