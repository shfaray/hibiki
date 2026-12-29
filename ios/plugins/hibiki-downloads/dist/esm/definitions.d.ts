import type { PluginListenerHandle } from "@capacitor/core";

export interface HibikiDownloadsOpenOptions {
  id: string;
  url: string;
  headers?: Record<string, string>;
}

export interface HibikiDownloadsOpenResult {
  status: number;
  /** Lowercase header names, one entry per value (set-cookie keeps its separate values). */
  headers: Record<string, string[]>;
  contentLength: number;
}

export interface HibikiDownloadsPipeOptions {
  id: string;
  filePath: string;
  append: boolean;
  buffered: boolean;
}

export interface HibikiDownloadsPipeResult {
  bytesWritten: number;
}

export interface HibikiDownloadsProgress {
  id: string;
  received: number;
  contentLength?: number;
}

export interface HibikiDownloadsPlugin {
  open(options: HibikiDownloadsOpenOptions): Promise<HibikiDownloadsOpenResult>;
  pipe(options: HibikiDownloadsPipeOptions): Promise<HibikiDownloadsPipeResult>;
  cancel(options: { id: string }): Promise<void>;
  documentsPath(): Promise<{ path: string }>;
  addListener(eventName: "progress", listener: (event: HibikiDownloadsProgress) => void): Promise<PluginListenerHandle>;
}

export declare const HibikiDownloads: HibikiDownloadsPlugin;
export default HibikiDownloads;
