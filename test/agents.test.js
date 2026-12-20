import test from "node:test";
import assert from "node:assert/strict";
import { mobileBaseFor, oneLiners } from "../src/agents.js";

test("mobileBaseFor swaps loopback hosts for a LAN IP and keeps the port", () => {
  assert.equal(mobileBaseFor("http://localhost:3000", ["192.168.1.9"]), "http://192.168.1.9:3000");
  assert.equal(mobileBaseFor("http://127.0.0.1:8080", ["10.0.0.7"]), "http://10.0.0.7:8080");
  assert.equal(mobileBaseFor("http://[::1]:3000", ["192.168.1.9"]), "http://192.168.1.9:3000");
  assert.equal(mobileBaseFor("http://localhost", ["192.168.1.9"]), "http://192.168.1.9");
});

test("mobileBaseFor keeps reachable or configured hosts untouched", () => {
  assert.equal(mobileBaseFor("http://192.168.1.50:3000", ["10.0.0.7"]), "http://192.168.1.50:3000");
  assert.equal(mobileBaseFor("https://spec.example.com", ["192.168.1.9"]), "https://spec.example.com");
  assert.equal(mobileBaseFor("http://localhost:3000", []), "http://localhost:3000");
});

test("mobileBaseFor prefers private LAN ranges over link-local addresses", () => {
  assert.equal(
    mobileBaseFor("http://localhost:3000", ["169.254.10.20", "192.168.1.9"]),
    "http://192.168.1.9:3000",
  );
});

test("oneLiners embeds the account token and uses the mobile base for mobile", () => {
  const token = "abcdefghijklmnopqrstuvwxyz012345";
  const commands = oneLiners("https://spec.example.com", "https://spec.example.com", token);
  assert.equal(
    commands.unix,
    `curl -fsSL "https://spec.example.com/install.sh?token=${token}" | bash`,
  );
  assert.equal(
    commands.windows,
    `irm "https://spec.example.com/install.ps1?token=${token}" | iex`,
  );
  assert.equal(commands.mobile, `https://spec.example.com/mobile#t=${token}`);
  assert.match(commands.unix_dry, /--dry-run$/);
  assert.match(commands.windows_dry, /^\$env:SPECLENS_DRY_RUN='1'; irm /);

  const local = oneLiners("http://localhost:3000", "http://192.168.1.9:3000", token);
  assert.equal(local.mobile, `http://192.168.1.9:3000/mobile#t=${token}`);

  const noToken = oneLiners("http://localhost:3000", "http://192.168.1.9:3000");
  assert.equal(noToken.unix, 'curl -fsSL "http://localhost:3000/install.sh" | bash');
  assert.equal(noToken.mobile, "http://192.168.1.9:3000/mobile");
});

test("oneLiners strips unsafe token characters", () => {
  const commands = oneLiners("https://spec.example.com", "https://spec.example.com", 'abc"$(x)');
  assert.equal(commands.unix, 'curl -fsSL "https://spec.example.com/install.sh?token=abcx" | bash');
});
