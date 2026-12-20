import test from "node:test";
import assert from "node:assert/strict";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  generateToken,
  hashPassword,
  hashToken,
  isValidTokenFormat,
  parseCookies,
  validatePassword,
  validateUsername,
  verifyPassword,
} from "../src/auth.js";

test("password hashes are salted and verifiable", () => {
  const first = hashPassword("rahasia123");
  const second = hashPassword("rahasia123");
  assert.notEqual(first, second);
  assert.match(first, /^scrypt\$16384\$8\$1\$/);
  assert.equal(first.includes("rahasia123"), false);
  assert.equal(verifyPassword("rahasia123", first), true);
  assert.equal(verifyPassword("rahasia123", second), true);
  assert.equal(verifyPassword("salah123", first), false);
  assert.equal(verifyPassword("rahasia123", "not-a-hash"), false);
});

test("username and password validation rules", () => {
  assert.equal(validateUsername("rafi"), "");
  assert.equal(validateUsername("rafi_01.test-dev"), "");
  assert.equal(validateUsername("ab"), "Username must be 3-32 characters of letters, digits, dot, dash or underscore (start with a letter or digit)");
  assert.notEqual(validateUsername("bad name"), "");
  assert.equal(validatePassword("12345678"), "");
  assert.notEqual(validatePassword("short"), "");
  assert.notEqual(validatePassword("x".repeat(129)), "");
});

test("tokens, cookie helpers and parsing", () => {
  const token = generateToken(24);
  assert.equal(token.length, 32);
  assert.equal(isValidTokenFormat(token), true);
  assert.equal(isValidTokenFormat("short"), false);
  assert.equal(hashToken(token).length, 64);

  const cookie = buildSessionCookie(token, { secure: true });
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /; Secure$/);
  assert.match(buildClearSessionCookie(), /Max-Age=0/);

  assert.deepEqual(parseCookies("a=1; speclens_session=abc%20def; b=x=y"), {
    a: "1",
    speclens_session: "abc def",
    b: "x=y",
  });
});
