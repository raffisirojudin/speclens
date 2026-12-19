import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createQr, qrSvg, MAX_QR_BYTES } from "../src/qr.js";

// Reference matrices generated with the Python `qrcode` package
// (error correction M, byte mode, border=0). They guarantee our encoder stays
// bit-for-bit compatible with a battle-tested implementation.
const REFERENCES = [
  { text: "http://a.b/m", version: 1, mask: 0, size: 21, sha256: "1a340ad68af4c39dc8d827ef16a463e2ba1003008bb68751e648023492f4e2a1" },
  { text: "http://192.168.1.9:3000/m", version: 3, mask: 5, size: 29, sha256: "a72b861cb7425c07278a91d7096450eae56780fa8fb9435298095276005cbbee" },
  { text: "http://192.168.1.9:3000/m?x=" + "a".repeat(50), version: 6, mask: 3, size: 41, sha256: "9c1ad10ad27cac0a28f56189eeb948384c69fd834d74c11a3ced14a729af294d" },
  { text: "http://192.168.1.9:3000/m?x=" + "b".repeat(180), version: 10, mask: 7, size: 57, sha256: "a2341b018d02634d61c70c5116c6d3cfe48e300ae9d9552aa0cc07b2fea20bcd" },
];

function matrixRows(qr) {
  const rows = [];
  for (let y = 0; y < qr.size; y++) {
    let row = "";
    for (let x = 0; x < qr.size; x++) row += qr.modules[y * qr.size + x] ? "1" : "0";
    rows.push(row);
  }
  return rows;
}

function matrixHash(qr) {
  return createHash("sha256").update(matrixRows(qr).join("\n")).digest("hex");
}

test("matches reference QR matrices (versions 1, 3, 6 and 10)", () => {
  for (const reference of REFERENCES) {
    const qr = createQr(reference.text, { version: reference.version, mask: reference.mask });
    assert.equal(qr.size, reference.size, `size for version ${reference.version}`);
    assert.equal(qr.mask, reference.mask);
    assert.equal(matrixHash(qr), reference.sha256, `matrix for version ${reference.version}`);
  }
});

test("picks the smallest version that fits", () => {
  assert.equal(createQr("http://a.b/m").version, 1);
  // 25 bytes: version 1-M holds 14 bytes, version 2-M holds 26.
  assert.equal(createQr("http://192.168.1.9:3000/m").version, 2);
  // 78 bytes: version 4-M holds 62 bytes, version 5-M holds 84.
  assert.equal(createQr("http://192.168.1.9:3000/m?x=" + "a".repeat(50)).version, 5);
  // 208 bytes: version 10-M holds 213 bytes.
  assert.equal(createQr("http://192.168.1.9:3000/m?x=" + "b".repeat(180)).version, 10);
});

test("auto mask selection produces a valid mask index and stable matrix", () => {
  const text = "http://192.168.1.9:3000/m";
  const qr = createQr(text);
  assert.ok(qr.mask >= 0 && qr.mask <= 7);
  const forced = createQr(text, { version: qr.version, mask: qr.mask });
  assert.deepEqual(Array.from(qr.modules), Array.from(forced.modules));
});

test("rejects payloads that are too long", () => {
  assert.throws(() => createQr("x".repeat(MAX_QR_BYTES + 1)), /too long/);
  assert.throws(() => createQr("http://example.com/" + "x".repeat(200), { version: 1 }), /does not fit/);
  assert.throws(() => createQr("hi", { version: 99 }), /unsupported/);
  assert.throws(() => createQr("hi", { mask: 9 }), /mask/);
});

test("qrSvg renders an SVG with a quiet zone and crisp edges", () => {
  const svg = qrSvg("http://192.168.1.9:3000/m");
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(svg, /fill="#ffffff"/);
  assert.match(svg, /aria-label="QR code"/);
  const qr = createQr("http://192.168.1.9:3000/m");
  const expectedSize = (qr.size + 8) * 4;
  assert.match(svg, new RegExp(`width="${expectedSize}" height="${expectedSize}"`));
});
