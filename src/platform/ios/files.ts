// Files on iOS: Capacitor's native Filesystem (the app's Documents directory), not the WebView's
// custom-scheme storage - a `capacitor://` page is not a secure context, so OPFS and WebCrypto are
// unavailable there. The app's absolute-looking paths ("/hibiki/downloads/...") map onto the Data
// directory one-to-one, so shared code and the mobile adapters above this see ordinary paths.
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import type { FilesPort } from "../types";

/** Where the app's data lives, as the rest of the code sees it. */
export const IOS_DATA_DIR = "/hibiki";

const ROOT_PREFIX = IOS_DATA_DIR.slice(1);

function relative(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0 && part !== ".");
  if (parts[0] !== ROOT_PREFIX) throw new Error(`Path outside the app's storage: ${path}`);
  const rest = parts.slice(1);
  if (rest.some((part) => part === "..")) throw new Error(`Path outside the app's storage: ${path}`);
  return rest.join("/");
}

function isMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
  return /not exist|no such file|ENOENT|NOT_FOUND|does not exist/i.test(message);
}

function toBase64(data: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

type Stat = { type: string; size?: number; mtime?: number };

async function statOf(path: string): Promise<Stat | null> {
  const rel = relative(path);
  if (rel === "") return { type: "directory", size: 0, mtime: 0 };
  try {
    return await Filesystem.stat({ path: rel, directory: Directory.Data });
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function removePath(path: string): Promise<void> {
  const stat = await statOf(path);
  if (!stat) return;
  if (stat.type === "directory") {
    await Filesystem.rmdir({ path: relative(path), directory: Directory.Data, recursive: true });
  } else {
    await Filesystem.deleteFile({ path: relative(path), directory: Directory.Data });
  }
}

export const iosFiles: FilesPort = {
  join: (...parts) => parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1"),
  async exists(path) {
    return (await statOf(path)) !== null;
  },
  async stat(path) {
    const stat = await statOf(path);
    if (!stat) return null;
    return { size: stat.size ?? 0, mtimeMs: stat.mtime ?? 0, isDirectory: stat.type === "directory" };
  },
  async list(path) {
    const rel = relative(path);
    if (rel === "") return [];
    try {
      const { files } = await Filesystem.readdir({ path: rel, directory: Directory.Data });
      return files.map((entry) => entry.name).sort();
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  },
  async readText(path) {
    const { data } = await Filesystem.readFile({ path: relative(path), directory: Directory.Data, encoding: Encoding.UTF8 });
    return typeof data === "string" ? data : await data.text();
  },
  async writeText(path, text) {
    await Filesystem.writeFile({ path: relative(path), directory: Directory.Data, data: text, encoding: Encoding.UTF8, recursive: true });
  },
  async readBytes(path) {
    const { data } = await Filesystem.readFile({ path: relative(path), directory: Directory.Data });
    if (typeof data === "string") return fromBase64(data);
    return new Uint8Array(await data.arrayBuffer());
  },
  async writeBytes(path, data) {
    if (Capacitor.isNativePlatform()) {
      await Filesystem.writeFile({ path: relative(path), directory: Directory.Data, data: toBase64(data), recursive: true });
    } else {
      await Filesystem.writeFile({ path: relative(path), directory: Directory.Data, data: new Blob([data as unknown as BufferSource]), recursive: true });
    }
  },
  async mkdir(path) {
    const rel = relative(path);
    if (rel === "") return;
    await Filesystem.mkdir({ path: rel, directory: Directory.Data, recursive: true }).catch((error) => {
      if (!/exist/i.test(error instanceof Error ? error.message : String(error))) throw error;
    });
  },
  remove: removePath,
  async rename(from, to) {
    await removePath(to);
    await Filesystem.rename({ from: relative(from), to: relative(to), directory: Directory.Data, toDirectory: Directory.Data });
  },
};
