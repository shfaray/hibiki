// Downloads on iOS: the native URLSession plugin streams a response straight to a file (or appends
// a segment), and the same Documents directory the Filesystem port uses is turned into a
// capacitor:// URL for the player. Nothing large passes through JavaScript as base64.
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import type { PluginListenerHandle } from "@capacitor/core";
import { HibikiDownloads } from "hibiki-downloads";
import type { DownloadTransferPort, FetchToFileRequest } from "../types";
import { iosHttpUrl } from "./url";

let documentsPath: string | null = null;
let nextId = 0;

function abortError(): Error {
  return Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
}

/** Lower-cased names, one joined value per header except set-cookie (one entry per cookie). */
function normalizeHeaders(raw: Record<string, string[]>): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const [name, values] of Object.entries(raw)) {
    const key = name.toLowerCase();
    merged[key] = [...(merged[key] ?? []), ...values];
  }
  for (const [key, values] of Object.entries(merged)) {
    if (key !== "set-cookie") merged[key] = [values.join(", ")];
  }
  return merged;
}

/** Reads the Documents path once, before any download or downloaded file is opened. */
export async function prepareIosDownloads(): Promise<void> {
  try {
    documentsPath = (await HibikiDownloads.documentsPath()).path;
  } catch (error) {
    // The platform still starts without downloads; the download UI will report the failure when
    // it tries to use the port. This keeps a broken plugin from making the whole app unusable.
    documentsPath = null;
    console.warn("iOS downloads are unavailable:", error);
  }
}

/** Maps the app's shared `/hibiki/...` path to the file URL the WKWebView can load. */
export function iosDownloadFileUrl(filePath: string): string {
  if (filePath.startsWith("file://")) return Capacitor.convertFileSrc(filePath);
  if (!documentsPath) throw new Error("iOS downloads are not initialized");
  const relative = filePath.startsWith("/hibiki/") ? filePath.slice("/hibiki/".length) : filePath.replace(/^\/+/, "");
  return Capacitor.convertFileSrc(`${documentsPath}/${relative}`);
}

function hashKey(value: string): string {
  let hash = 0x811c9dc5;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Writes a generated HLS playlist into the cache and returns a capacitor:// URL for it. The
 * playlist's segment URLs are already absolute capacitor:// URLs, so its location only matters for
 * the file itself. A cache file can be regenerated on the next playback if iOS clears it.
 */
export async function iosPlaylistUrl(key: string, text: string): Promise<string> {
  const path = `playlists/${hashKey(key)}.m3u8`;
  await Filesystem.writeFile({
    path,
    directory: Directory.Cache,
    data: text,
    encoding: Encoding.UTF8,
    recursive: true,
  });
  const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
  return Capacitor.convertFileSrc(uri);
}

export const iosDownloadTransfer: DownloadTransferPort = {
  async fetchToFile(request: FetchToFileRequest) {
    if (request.signal?.aborted) throw abortError();
    const id = `d${Date.now().toString(36)}${(nextId++).toString(36)}`;
    let totalBytes: number | null = null;
    let listener: PluginListenerHandle | null = null;
    const onAbort = () => void HibikiDownloads.cancel({ id }).catch(() => undefined);
    const stopIfAborted = () => {
      if (request.signal?.aborted) throw abortError();
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      listener = await HibikiDownloads.addListener("progress", (event) => {
        if (event.id !== id) return;
        const total = totalBytes ?? (event.contentLength && event.contentLength > 0 ? event.contentLength : null);
        request.onProgress?.(event.received, total);
      });
      stopIfAborted();
      const opened = await HibikiDownloads.open({ id, url: iosHttpUrl(request.url), headers: request.headers });
      if (request.signal?.aborted) {
        await HibikiDownloads.cancel({ id }).catch(() => undefined);
        stopIfAborted();
      }
      const headers = normalizeHeaders(opened.headers);
      if (opened.status < 200 || opened.status >= 300) {
        await HibikiDownloads.cancel({ id }).catch(() => undefined);
        throw new Error(`HTTP ${opened.status}`);
      }
      totalBytes = opened.contentLength > 0 ? opened.contentLength : null;
      const append = typeof request.append === "function" ? request.append({ status: opened.status, headers }) : request.append;
      const result = await HibikiDownloads.pipe({
        id,
        filePath: request.filePath,
        append,
        buffered: request.buffered === true,
      });
      return { status: opened.status, headers, bytesWritten: result.bytesWritten };
    } catch (error) {
      if (request.signal?.aborted) throw abortError();
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      request.signal?.removeEventListener("abort", onAbort);
      await listener?.remove();
    }
  },
};
