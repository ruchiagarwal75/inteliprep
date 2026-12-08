import { afterEach, expect, it, vi } from "vitest";
import { supportedVoiceBrowser, checkVoiceDevices } from "./browser";
import {
  pageContentSecurityPolicy,
  securityHeaders,
} from "@/lib/security-headers";
afterEach(() => vi.unstubAllGlobals());
it("accepts desktop Chrome, Edge and Safari and rejects mobile, iPad desktop mode and Firefox", () => {
  for (const ua of [
    "Mozilla Chrome/145.0 Safari/537.36",
    "Mozilla Chrome/145.0 Safari/537.36 Edg/145.0",
    "Mozilla Macintosh Version/18.0 Safari/605.1",
  ])
    expect(supportedVoiceBrowser(ua)).toBe(true);
  for (const ua of [
    "Mozilla Firefox/140.0",
    "Chrome/145.0 Mobile",
    "iPad Version/18.0 Safari/605.1",
    "Chrome/145.0 OPR/99",
  ])
    expect(supportedVoiceBrowser(ua)).toBe(false);
  expect(
    supportedVoiceBrowser("Mozilla Macintosh Version/18.0 Safari/605.1", 5),
  ).toBe(false);
});
it("cannot proceed past blocked microphone permission and creates no peer or provider request", async () => {
  const peer = vi.fn(),
    network = vi.fn();
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("RTCPeerConnection", peer);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi
        .fn()
        .mockRejectedValue(new DOMException("Blocked", "NotAllowedError")),
    },
  });
  await expect(checkVoiceDevices()).rejects.toThrow("Blocked");
  expect(peer).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
});
it("releases the microphone if WebRTC initialization fails", async () => {
  const stop = vi.fn();
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
    },
  });
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      constructor() {
        throw Error("WebRTC unavailable");
      }
    },
  );
  await expect(checkVoiceDevices()).rejects.toThrow("WebRTC unavailable");
  expect(stop).toHaveBeenCalledOnce();
});
it("keeps existing microphone and media policy unless voice is explicitly enabled", () => {
  expect(
    securityHeaders().find((h) => h.key === "Permissions-Policy")?.value,
  ).toContain("microphone=()");
  expect(pageContentSecurityPolicy("nonce")).toContain("media-src 'none'");
  expect(
    securityHeaders(true).find((h) => h.key === "Permissions-Policy")?.value,
  ).toContain("microphone=(self)");
  expect(pageContentSecurityPolicy("nonce", true)).toContain(
    "media-src 'self' blob:",
  );
});
