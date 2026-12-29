// Brings the backend up inside the iOS WebView and exposes it as `window.hibiki` - the same object
// the desktop preload exposes over IPC and the Android bootstrap answers in-process. Runs before
// the renderer's own modules load (see src/renderer/ios-entry.ts), because lib/hibiki.ts reads
// window.hibiki once at import time.
import type { HibikiApi } from "@shared/hibikiApi";
import { IPC } from "@shared/ipc";
import type { DownloadProgress, TrackerId, TrackerImportProgress, UpdateDownloadProgress } from "@shared/types";
import { createCoreApi } from "../../core/api";
import { ExtensionRuntime } from "../../core/extensions/runtime";
import { forgetAllClearances } from "../../core/extensions/cloudflare";
import { clearHttpCache, httpCacheSize } from "../../core/extensions/httpCache";
import { clearTitleSnapshots, titleSnapshotsSize } from "../../core/extensions/titleSnapshots";
import { dataBytesThisSession, setNetworkConfig } from "../../core/networkConfig";
import { log, recentEntries, renderLog } from "../../core/logger";
import { installPlatform } from "../../core/platform";
import { trafficBreakdown } from "../../core/traffic";
import { createSyncClientApi } from "../../core/api/sync";
import { iosDownloadFileUrl, iosPlaylistUrl } from "./downloads";
import { createIosPlatform } from "./index";

declare const __APP_VERSION__: string;

export async function installIosHibiki(): Promise<void> {
  const version = __APP_VERSION__;
  const { platform, events, migrate } = await createIosPlatform(version);
  installPlatform(platform);
  const applied = await migrate();
  log("info", "app", `--- session start (ios ${version}) ---`);
  if (applied > 0) log("info", "db", `applied ${applied} migration(s)`);

  const runtime = new ExtensionRuntime(platform.paths.extensions);
  await runtime.reload();
  const core = createCoreApi(runtime);
  const nothing = () => () => {};
  const api: HibikiApi = {
    ...core,
    newEpisodes: {
      ...core.newEpisodes,
      // The WebView cannot raise system notices while the app is closed; the bell still fills.
      notify: async () => false,
      ensurePermission: async () => false,
      openNotificationSettings: async () => {},
    },
    sources: { ...core.sources, onChanged: (callback) => events.on(IPC.sourcesChanged, () => callback()) },
    sync: {
      ...createSyncClientApi(),
      onChanged: (callback) => events.on(IPC.syncChanged, (payload) => callback((payload as { what: "devices" | "data" | "pairing" }).what)),
    },
    tracking: {
      ...core.tracking,
      onChanged: (callback) => events.on(IPC.trackingChanged, (tracker) => callback(tracker as TrackerId)),
      onImportProgress: (callback) => events.on(IPC.trackingImportProgress, (progress) => callback(progress as TrackerImportProgress)),
    },
    downloads: {
      ...core.downloads,
      onProgress: (callback) => events.on(IPC.downloadsProgress, (progress) => callback(progress as DownloadProgress)),
      // The same Documents directory the native transport writes into, served by the WebView's
      // own capacitor:// file handler (with Range for seeking).
      fileUrl: iosDownloadFileUrl,
      // iOS cannot load a data: HLS playlist reliably; the generated playlist is a cache file
      // whose segment URLs are already absolute capacitor:// URLs.
      playlistUrl: iosPlaylistUrl,
    },
    player: {
      registerHeaders: (url, headers) => platform.player.registerHeaders(url, headers),
      registerHeaderOrigin: async (sessionId, url) => platform.player.registerHeaderOrigin(sessionId, url),
      unregisterHeaders: async (sessionId) => platform.player.unregisterHeaders(sessionId),
      resolveStreamUrl: (url, headers) => platform.player.resolveFinalUrl(url, headers),
      captureFrame: async () => null,
      preconnect: () => {},
    },
    // Desktop-only surfaces: present so the renderer's calls are harmless, hidden from the UI by
    // platform.capabilities and the mobile layout.
    discord: { setEnabled: async () => {}, updatePresence: async () => {}, setIdlePresence: async () => {}, clearPresence: async () => {} },
    window: { unmaximizeForDrag() {}, minimize() {}, toggleMaximize() {}, close() {}, isMaximized: async () => false, onMaximizedChanged: nothing, isFullScreen: async () => false, onFullScreenChanged: nothing },
    updates: {
      // iOS updates are the App Store's; there is nothing for the app itself to install.
      check: async () => null,
      downloadAndInstall: async () => {},
      releaseNotes: async () => null,
      openRelease: (url) => platform.app.openExternal(url),
      onProgress: (callback) => events.on(IPC.updatesProgress, (progress) => callback(progress as UpdateDownloadProgress)),
      installPermission: { granted: async () => false, request: async () => false },
    },
    zoom: { set() {}, get: () => 1 },
    profile: { ...core.profile },
    platform: "ios",
    app: {
      getVersion: async () => version,
      relaunch: () => platform.app.relaunch(),
      getHardwareAcceleration: async () => true,
      setHardwareAcceleration: async () => {},
      getRememberWindow: async () => false,
      setRememberWindow: async () => {},
      onDeepLinkWatch: () => nothing(),
    },
    network: {
      configure: async (config) => {
        setNetworkConfig(config);
      },
      resetCloudflare: async () => forgetAllClearances(),
      traffic: async () => ({ data: dataBytesThisSession(), images: 0, breakdown: trafficBreakdown() }),
      sourceCacheSize: async () => (await httpCacheSize()) + (await titleSnapshotsSize()),
      clearSourceCache: async () => {
        await clearHttpCache();
        await clearTitleSnapshots();
      },
      onMeteredChange: (callback) => {
        const connection = (navigator as Navigator & { connection?: { type?: string; addEventListener?: (type: string, listener: () => void) => void; removeEventListener?: (type: string, listener: () => void) => void } }).connection;
        if (!connection) {
          callback(false);
          return () => {};
        }
        const update = () => callback(connection.type === "cellular");
        update();
        connection.addEventListener?.("change", update);
        return () => connection.removeEventListener?.("change", update);
      },
    },
    logs: {
      export: async () => {
        const sources = await core.sources.list().then((list) => list.map((source) => source.id).join(", ")).catch(() => "?");
        const text = renderLog({
          app: `hibiki ${version} (ios)`,
          webview: navigator.userAgent,
          exportedAt: new Date().toISOString(),
          sources: sources || "none",
        });
        const now = new Date();
        const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[T:]/g, "-");
        const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `hibiki-log-${stamp}.txt`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        return null;
      },
      recent: async (limit) => recentEntries(limit ?? 300),
      openFolder() {},
      memory: async () => ({ time: Date.now(), processes: [], totalMb: 0, mainHeapUsedMb: 0, rendererCount: 0 }),
      append: (level, scope, message) => log(level, `ui:${scope}`, String(message).slice(0, 4000)),
    },
    backup: { create: async () => null, restore: async () => null },
  };

  window.hibiki = api;
}
