import test from "node:test";
import assert from "node:assert/strict";
import {
  detectArch,
  detectBrowser,
  detectModel,
  detectOs,
  isReducedAndroidUa,
} from "../public/assets/mobile-detect.js";
import { formatNetworkInfo } from "../public/assets/util.js";

const REDUCED_ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36";

test("reduced Android UA is not labelled Android 10 or a Linux PC", () => {
  assert.equal(isReducedAndroidUa(REDUCED_ANDROID_UA), true);
  assert.equal(detectOs(REDUCED_ANDROID_UA, null, 5), "Android");
  assert.equal(detectModel(REDUCED_ANDROID_UA, null, 5), "");
  assert.equal(detectBrowser(REDUCED_ANDROID_UA, null), "Chrome 158");
});

test("high-entropy client hints recover real Android version and model", () => {
  const he = {
    platform: "Android",
    platformVersion: "14.0.0",
    model: "Pixel 8",
    architecture: "arm",
    bitness: "64",
    fullVersionList: [{ brand: "Google Chrome", version: "158.0.1.2" }],
  };
  assert.equal(detectOs(REDUCED_ANDROID_UA, he, 5), "Android 14");
  assert.equal(detectModel(REDUCED_ANDROID_UA, he, 5), "Pixel 8");
  assert.equal(detectBrowser(REDUCED_ANDROID_UA, he), "Google Chrome 158");
  assert.equal(detectArch(he), "arm64");
});

test("full mobile user agents still expose model and version", () => {
  const ua =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Mobile Safari/537.36";
  assert.equal(isReducedAndroidUa(ua), false);
  assert.equal(detectOs(ua, null, 5), "Android 14");
  assert.equal(detectModel(ua, null, 5), "Pixel 8");
});

test("desktop and Apple user agents keep their labels", () => {
  const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146.0.0.0 Safari/537.36";
  assert.equal(detectOs(windows, null, 0), "Windows 10/11");
  assert.equal(detectModel(windows, null, 0), "Windows PC");

  const linux = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/146.0.0.0 Safari/537.36";
  assert.equal(detectOs(linux, null, 0), "Linux");
  assert.equal(detectModel(linux, null, 0), "Linux PC");

  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1";
  assert.equal(detectOs(iphone, null, 5), "iOS 17.5");
  assert.equal(detectModel(iphone, null, 5), "iPhone");

  const ipadDesktopUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15";
  assert.equal(detectOs(ipadDesktopUa, null, 5), "iPadOS");
  assert.equal(detectModel(ipadDesktopUa, null, 5), "iPad");
  assert.equal(detectOs(ipadDesktopUa, null, 0), "macOS 10.15.7");
  assert.equal(detectModel(ipadDesktopUa, null, 0), "Mac");
});

test("network info keeps transport separate from effective connection type", () => {
  assert.equal(
    formatNetworkInfo({ type: "wifi", effective_type: "4g", downlink_mbps: 5.3, rtt_ms: 100 }),
    "Wi-Fi · efektif 4G · ± 5.3 Mbps · 100 ms RTT",
  );
  assert.equal(formatNetworkInfo({ effective_type: "3g" }), "efektif 3G");
  assert.equal(formatNetworkInfo(null), "");
});
