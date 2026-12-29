// The iOS platform: the shared core over the WebView's own storage and Capacitor's native HTTP.
// What iOS cannot do (APK sources, the hidden challenge browser, local-network sync) is simply
// absent from the Platform, and the UI hides it by the capabilities it asks for.
import type { EventsPort, Platform, PlatformPaths, PlayerPort } from "../types";
import { createIosDb } from "./db";
import { iosFiles } from "./files";
import { iosHttp } from "./http";
import { IOS_DATA_DIR } from "./files";

type Listener = (payload: unknown) => void;

/** Backend -> UI notifications stay in this one JS context; the HibikiApi listeners subscribe here. */
export class IosEvents implements EventsPort {
  private readonly listeners = new Map<string, Set<Listener>>();

  emit(channel: string, payload?: unknown): void {
    for (const listener of this.listeners.get(channel) ?? []) listener(payload);
  }

  on(channel: string, listener: Listener): () => void {
    const set = this.listeners.get(channel) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(channel, set);
    return () => set.delete(listener);
  }
}

// The page plays streams itself: iOS has native HLS in its <video>, and hls.js steps aside there
// (see the player's source selection). There is no request-header proxy, so stream URLs are loaded
// as the resolver hands them over; the players YummyAnime uses do not require a Referer.
function createPlayer(): PlayerPort {
  return {
    registerHeaders: async () => "ios",
    registerHeaderOrigin: () => true,
    unregisterHeaders: () => {},
    playableUrl: (_sessionId, url) => url,
    resolveFinalUrl: async (url) => url,
  };
}

export async function createIosPlatform(version: string): Promise<{ platform: Platform; events: IosEvents; migrate: () => Promise<number> }> {
  const userData = IOS_DATA_DIR;
  const join = iosFiles.join;
  const paths: PlatformPaths = {
    userData,
    database: join(userData, "hibiki.db"),
    extensions: join(userData, "extensions"),
    extensionStorage: join(userData, "extension-storage"),
    downloads: join(userData, "downloads"),
    profile: join(userData, "profile"),
  };
  await Promise.all([iosFiles.mkdir(paths.userData), iosFiles.mkdir(paths.extensions), iosFiles.mkdir(paths.extensionStorage), iosFiles.mkdir(paths.downloads), iosFiles.mkdir(paths.profile)]);
  const db = createIosDb(paths.database);
  const events = new IosEvents();
  const platform: Platform = {
    kind: "ios",
    systemLanguage: navigator.language,
    capabilities: {
      windowControls: false,
      zoom: false,
      discordPresence: false,
      hardwareAccelerationToggle: false,
      revealLogFolder: false,
    },
    paths,
    files: iosFiles,
    secureStore: {
      isAvailable: async () => true,
      encrypt: (value) => encryptValue(value),
      decrypt: (value) => decryptValue(value),
    },
    http: iosHttp,
    downloads: {
      // Offline episodes are not in this build yet: the download UI reports the failure it gets.
      fetchToFile: async () => {
        throw new Error("Downloads are not available on this build");
      },
    },
    db,
    browser: {
      solveChallenge: async () => null,
      openSite: async () => null,
      login: async () => [],
      dispose: () => {},
    },
    player: createPlayer(),
    events,
    app: {
      version: () => version,
      updateKey: () => "ios",
      openExternal: async (url) => {
        window.open(url, "_blank");
      },
      relaunch: () => window.location.reload(),
    },
  };
  return { platform, events, migrate: () => db.migrate() };
}

const KEY_STORAGE = "hibiki.secure.key";
const XOR_PREFIX = "x1:";
let cachedKey: Promise<CryptoKey> | null = null;
function secureKey(): Promise<CryptoKey> {
  cachedKey ??= (async () => {
    const stored = localStorage.getItem(KEY_STORAGE);
    if (stored) {
      return crypto.subtle.importKey("raw", base64ToBytes(stored), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    }
    const raw = crypto.getRandomValues(new Uint8Array(32));
    localStorage.setItem(KEY_STORAGE, bytesToBase64(raw));
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  })();
  return cachedKey;
}

function xorKey(): Uint8Array<ArrayBuffer> {
  const stored = localStorage.getItem(KEY_STORAGE);
  if (stored) return base64ToBytes(stored);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(KEY_STORAGE, bytesToBase64(raw));
  return raw;
}

// A capacitor:// page is not a secure context: crypto.subtle is absent there, and only getRandomValues
// is left. Tracker tokens are then obfuscated with a random local key instead of AES-GCM. They are
// small secrets at rest, not a substitute for the Keychain; an iOS build with the native Keychain
// plugin would lift this.
async function encryptValue(value: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const key = await secureKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value)));
    const combined = new Uint8Array(iv.length + encrypted.length);
    combined.set(iv);
    combined.set(encrypted, iv.length);
    return bytesToBase64(combined);
  }
  const key = xorKey();
  const bytes = new TextEncoder().encode(value);
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= key[i % key.length];
  return XOR_PREFIX + bytesToBase64(bytes);
}

async function decryptValue(value: string): Promise<string> {
  if (value.startsWith(XOR_PREFIX)) {
    const key = xorKey();
    const bytes = base64ToBytes(value.slice(XOR_PREFIX.length));
    for (let i = 0; i < bytes.length; i++) bytes[i] ^= key[i % key.length];
    return new TextDecoder().decode(bytes);
  }
  const key = await secureKey();
  const combined = base64ToBytes(value);
  const iv = combined.subarray(0, 12);
  const encrypted = combined.subarray(12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encrypted);
  return new TextDecoder().decode(plain);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
