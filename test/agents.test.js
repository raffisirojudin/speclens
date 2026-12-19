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

test("oneLiners uses the mobile base only for the mobile URL", () => {
  const commands = oneLiners("http://localhost:3000", "http://192.168.1.9:3000");
  assert.equal(commands.unix, "curl -fsSL http://localhost:3000/install.sh | bash");
  assert.equal(commands.windows, "irm http://localhost:3000/install.ps1 | iex");
  assert.equal(commands.mobile, "http://192.168.1.9:3000/mobile");
});
