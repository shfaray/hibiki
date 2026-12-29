// The P0 device lab. It exists to answer four questions with one signed build instead of four:
// whether a local Swift plugin is callable, whether a downloaded HLS playlist plays through the
// capacitor:// file scheme, whether WKWebView keeps audio/PiP alive in the background, and whether
// ManagedMediaSource is usable by dash.js. Everything it learns is printed on screen and copied to
// the app log, because without a Mac there is no debugger attached to the phone.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { FlaskConical, Trash2 } from "lucide-react";
import { HibikiProbe } from "hibiki-probe";
import type { MediaPlayerClass } from "dashjs";
import { cn } from "@/lib/cn";
import { hibiki } from "@/lib/hibiki";
import { SettingsRow, SettingsSection } from "./primitives";

type Tone = "ok" | "err" | "info";
type Line = { id: number; at: string; tone: Tone; text: string };
type HlsKind = "ts" | "fmp4";
type SegmentMode = "relative" | "absolute";

const SAMPLE_MP4 = "probe/sample.mp4";
const HLS_DIRS: Record<HlsKind, string> = { ts: "probe/hls-ts", fmp4: "probe/hls-fmp4" };
const REMOTE_MPD = "https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd";
const CODEC_PROBE = 'video/mp4; codecs="avc1.42E01E"';

interface WebKitVideoElement extends HTMLVideoElement {
  webkitSetPresentationMode?: (mode: "inline" | "fullscreen" | "picture-in-picture") => void;
  webkitSupportsPresentationMode?: (mode: "inline" | "fullscreen" | "picture-in-picture") => boolean;
  webkitPresentationMode?: "inline" | "fullscreen" | "picture-in-picture";
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function bytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function writeBytes(path: string, bytes: Uint8Array): Promise<void> {
  await Filesystem.writeFile({ path, directory: Directory.Data, data: base64(bytes), recursive: true });
}

async function writeText(path: string, text: string): Promise<void> {
  await Filesystem.writeFile({ path, directory: Directory.Data, data: text, encoding: Encoding.UTF8, recursive: true });
}

async function fileUrl(path: string): Promise<string> {
  const { uri } = await Filesystem.getUri({ path, directory: Directory.Data });
  return Capacitor.convertFileSrc(uri);
}

interface FetchedBody {
  body: Uint8Array;
  contentType: string;
  status: number;
}

// Capacitor's scheme handler answers media extensions (mp4, m4a, ...) with a plain URLResponse
// instead of an HTTPURLResponse, so fetch sees status 0 even though the body is complete. Treat
// that as success and let the body length decide; a real network error throws before this point.
async function fetchBody(url: string): Promise<FetchedBody> {
  const response = await fetch(url);
  if (!response.ok && response.status !== 0) throw new Error(`${url}: HTTP ${response.status}`);
  const body = new Uint8Array(await response.arrayBuffer());
  if (body.length === 0) throw new Error(`${url}: empty response`);
  return { body, contentType: response.headers.get("content-type") ?? "no content-type", status: response.status };
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  return (await fetchBody(url)).body;
}

/** Copies one bundled HLS stream into Documents and rewrites its playlist for the local scheme. */
async function prepareHls(kind: HlsKind, mode: SegmentMode, step: (text: string) => void): Promise<{ url: string; files: number; bytes: number }> {
  const source = kind === "fmp4" ? "hls-fmp4" : "hls-ts";
  const target = HLS_DIRS[kind];
  const response = await fetch(`/probe/${source}/index.m3u8`);
  if (!response.ok) throw new Error(`playlist: HTTP ${response.status}`);
  step(`playlist: ${response.headers.get("content-type") ?? "no content-type"}`);
  const lines = (await response.text()).split(/\r?\n/);

  const names = new Set<string>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) names.add(trimmed);
    const map = /^#EXT-X-MAP:URI="([^"]+)"/.exec(trimmed);
    if (map) names.add(map[1]);
  }

  let bytes = 0;
  for (const name of names) {
    const segment = await fetchBody(`/probe/${source}/${name}`);
    await writeBytes(`${target}/${name}`, segment.body);
    bytes += segment.body.length;
    step(`${name}: ${bytesLabel(segment.body.length)}, ${segment.contentType}, status ${segment.status}`);
  }

  const local = async (name: string): Promise<string> => {
    if (mode === "relative") return name;
    return fileUrl(`${target}/${name}`);
  };

  const rewritten: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const map = /^#EXT-X-MAP:URI="([^"]+)"/.exec(trimmed);
    if (map) {
      rewritten.push(`#EXT-X-MAP:URI="${await local(map[1])}"`);
    } else if (trimmed && !trimmed.startsWith("#")) {
      rewritten.push(await local(trimmed));
    } else {
      rewritten.push(line);
    }
  }

  const playlist = `${target}/local-${mode}.m3u8`;
  await writeText(playlist, rewritten.join("\n"));
  return { url: await fileUrl(playlist), files: names.size, bytes };
}

export function IosProbeSection() {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const lastUrlRef = useRef<string | null>(null);
  const dashRef = useRef<MediaPlayerClass | null>(null);
  const backgroundRef = useRef<{ position: number; startedAt: number } | null>(null);
  const lineId = useRef(0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [playback, setPlayback] = useState<{ url: string; token: number } | null>(null);
  const [absolute, setAbsolute] = useState(false);

  const log = useCallback((tone: Tone, text: string) => {
    const entry = { id: ++lineId.current, at: new Date().toLocaleTimeString(), tone, text };
    setLines((previous) => [...previous.slice(-199), entry]);
    hibiki.logs.append(tone === "err" ? "error" : "info", "ios-probe", text);
  }, []);

  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    setBusy(label);
    try {
      await task();
    } catch (error) {
      log("err", `${label}: ${messageOf(error)}`);
    } finally {
      setBusy(null);
    }
  }, [log]);

  // A new src is assigned imperatively: React may otherwise leave the previous native HLS item
  // attached when only the query part of the state changes.
  useEffect(() => {
    if (!open || !playback) return;
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    dashRef.current?.reset();
    dashRef.current = null;
    video.removeAttribute("src");
    video.src = playback.url;
    video.load();
    const started = video.play();
    if (started) started.catch((error) => log("err", `play(): ${messageOf(error)}`));
  }, [playback, open, log]);

  useEffect(() => {
    if (!open) videoRef.current?.pause();
  }, [open]);

  // The webkit PiP transition is asynchronous and does not throw when it declines; the event is
  // the only reliable place to see whether the presentation mode actually changed.
  useEffect(() => {
    const video = videoRef.current as WebKitVideoElement | null;
    if (!open || !video) return;
    const changed = () => log("info", `presentationMode changed to ${video.webkitPresentationMode ?? "?"}`);
    const entered = () => log("ok", "entered Picture-in-Picture");
    const left = () => log("info", "left Picture-in-Picture");
    video.addEventListener("webkitpresentationmodechanged", changed);
    video.addEventListener("enterpictureinpicture", entered);
    video.addEventListener("leavepictureinpicture", left);
    return () => {
      video.removeEventListener("webkitpresentationmodechanged", changed);
      video.removeEventListener("enterpictureinpicture", entered);
      video.removeEventListener("leavepictureinpicture", left);
    };
  }, [open, log]);

  useEffect(() => {
    outputRef.current?.scrollTo({ top: outputRef.current.scrollHeight });
  }, [lines]);

  useEffect(() => () => dashRef.current?.reset(), []);

  // Locking the screen may suspend this JavaScript. On return, the wall clock and the media clock
  // together say whether audio actually kept playing in the background.
  useEffect(() => {
    const onVisibility = () => {
      const video = videoRef.current;
      const armed = backgroundRef.current;
      if (document.visibilityState === "hidden") {
        log("info", `hidden; video ${video?.paused ? "paused" : "playing"} at ${(video?.currentTime ?? 0).toFixed(1)}s`);
        return;
      }
      if (!armed || !video) return;
      const wall = Math.round((Date.now() - armed.startedAt) / 1000);
      const delta = video.currentTime - armed.position;
      log(video.paused ? "err" : "ok", `visible; video ${video.paused ? "paused" : "playing"}, position ${video.currentTime.toFixed(1)}s (+${delta.toFixed(1)}s in ${wall}s)`);
      backgroundRef.current = null;
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [log]);

  const play = (url: string) => {
    lastUrlRef.current = url;
    setPlayback({ url, token: Date.now() });
  };

  const replay = () => {
    if (!lastUrlRef.current) {
      log("err", "prepare an MP4 or HLS stream first");
      return;
    }
    play(lastUrlRef.current);
  };

  const ping = () => run("ping", async () => {
    const result = await HibikiProbe.ping({ message: "P0" });
    log("ok", `ping -> ${result.plugin} @ ${result.timestamp}`);
    const info = await HibikiProbe.info();
    log("info", JSON.stringify(info));
    log("info", `backgroundModes=${JSON.stringify(info.backgroundModes)}`);
  });

  const prepareMp4 = () => run("mp4", async () => {
    const body = await fetchBytes("/probe/sample.mp4");
    await writeBytes(SAMPLE_MP4, body);
    const url = await fileUrl(SAMPLE_MP4);
    log("ok", `MP4 ${bytesLabel(body.length)} -> ${url}`);
    play(url);
  });

  const prepare = (kind: HlsKind) => run(`hls-${kind}`, async () => {
    const mode: SegmentMode = absolute ? "absolute" : "relative";
    const result = await prepareHls(kind, mode, (step) => log("info", step));
    log("ok", `HLS ${kind}/${mode}: ${result.files} files, ${bytesLabel(result.bytes)} -> ${result.url}`);
    play(result.url);
  });

  const seek = () => {
    const video = videoRef.current;
    if (!video) {
      log("err", "no video element");
      return;
    }
    const duration = Number.isFinite(video.duration) ? video.duration : 4;
    const target = Math.min(2, Math.max(0, duration - 0.25));
    video.currentTime = target;
    const ranges: string[] = [];
    for (let index = 0; index < video.seekable.length; index++) {
      ranges.push(`${video.seekable.start(index).toFixed(2)}-${video.seekable.end(index).toFixed(2)}`);
    }
    log("info", `seek to ${target.toFixed(2)}s; seekable=${ranges.join(",") || "empty"}`);
  };

  const audioSession = () => run("audio", async () => {
    const result = await HibikiProbe.setAudioSession({ active: true, category: "playback", mode: "moviePlayback" });
    log("ok", `audio ${result.category}/${result.mode}, ${result.sampleRate} Hz, ${result.outputChannels} ch, route=${result.outputRoute}`);
    log("info", `backgroundModes=${JSON.stringify(result.backgroundModes)}`);
  });

  const background = () => run("background", async () => {
    const video = videoRef.current;
    if (!video) {
      log("err", "no video element");
      return;
    }
    if (!video.currentSrc) {
      log("err", "prepare an MP4 or HLS stream first");
      return;
    }
    const result = await HibikiProbe.setAudioSession({ active: true, category: "playback", mode: "moviePlayback" });
    log("ok", `audio ${result.category}/${result.mode}, route=${result.outputRoute}`);
    video.loop = true;
    try {
      await video.play();
    } catch (error) {
      log("err", `play(): ${messageOf(error)}`);
      return;
    }
    backgroundRef.current = { position: video.currentTime, startedAt: Date.now() };
    log("info", `armed at ${video.currentTime.toFixed(1)}s; lock the screen for ~15 s, then unlock`);
  });

  const pictureInPicture = () => run("pip", async () => {
    const video = videoRef.current;
    if (!video) {
      log("err", "no video element");
      return;
    }
    if (!video.currentSrc) {
      log("err", "prepare an MP4 or HLS stream first");
      return;
    }
    const webkit = video as WebKitVideoElement;
    const supports = webkit.webkitSupportsPresentationMode?.("picture-in-picture") ?? false;
    log("info", `PiP: document=${document.pictureInPictureEnabled}, webkitSet=${typeof webkit.webkitSetPresentationMode === "function"}, webkitSupports=${supports}, mode=${webkit.webkitPresentationMode ?? "?"}`);
    if (video.paused) {
      await video.play().catch((error) => log("err", `play before PiP: ${messageOf(error)}`));
    }
    if (typeof webkit.webkitSetPresentationMode === "function") {
      const target = webkit.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture";
      webkit.webkitSetPresentationMode(target);
      log("info", `requested ${target}; waiting for presentationmodechanged`);
    } else if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
      await video.requestPictureInPicture();
      log("ok", "requestPictureInPicture resolved");
    } else {
      log("err", "no Picture-in-Picture API");
    }
  });

  const dashFeatures = () => {
    const probe = window as unknown as {
      ManagedMediaSource?: { isTypeSupported?: (type: string) => boolean };
      MediaSource?: { isTypeSupported?: (type: string) => boolean };
      WebKitMediaSource?: { isTypeSupported?: (type: string) => boolean };
    };
    const managed = typeof probe.ManagedMediaSource !== "undefined";
    const media = typeof probe.MediaSource !== "undefined";
    const webkit = typeof probe.WebKitMediaSource !== "undefined";
    log("info", `ManagedMediaSource=${managed} MediaSource=${media} WebKitMediaSource=${webkit}`);
    log("info", `MMS ${CODEC_PROBE}=${probe.ManagedMediaSource?.isTypeSupported?.(CODEC_PROBE) ?? "n/a"}, MS=${probe.MediaSource?.isTypeSupported?.(CODEC_PROBE) ?? "n/a"}`);
    const element = document.createElement("video");
    log("info", `canPlayType HLS=${element.canPlayType("application/vnd.apple.mpegurl") || "no"}, DASH=${element.canPlayType("application/dash+xml") || "no"}`);
  };

  const dashPlay = () => run("dash", async () => {
    const video = videoRef.current;
    if (!video) {
      log("err", "no video element");
      return;
    }
    setPlayback(null);
    video.pause();
    dashRef.current?.reset();
    video.removeAttribute("src");
    video.load();
    const module = await import("dashjs");
    // The ESM bundle ships a default namespace while the typings describe named exports only.
    const dashjs = (module as unknown as { default?: typeof module }).default ?? module;
    const supported = dashjs.supportsMediaSource();
    log("info", `dash supportsMediaSource=${supported}`);
    if (!supported) {
      log("err", "dash.js has no MediaSource implementation on this WebView");
      return;
    }
    const player = dashjs.MediaPlayer().create();
    dashRef.current = player;
    player.on("error", (event: unknown) => {
      const detail = event as { error?: { code?: number; message?: string } | string; message?: string };
      const text = typeof detail.error === "string" ? detail.error : detail.error?.message ?? detail.message ?? messageOf(event);
      log("err", `dash: ${text}`);
    });
    player.initialize(video, REMOTE_MPD, true);
    log("ok", `dash.js ${typeof dashjs.Version === "function" ? dashjs.Version() : "?"} initialized: ${REMOTE_MPD}`);
  });

  const button = (label: string, action: () => void, key = label) => (
    <button
      key={key}
      onClick={action}
      disabled={busy !== null}
      className="rounded-lg bg-text/8 px-3 py-1.5 text-sm font-semibold text-text transition-colors hover:bg-text/[.14] disabled:opacity-50"
    >
      {busy === key ? "…" : label}
    </button>
  );

  return (
    <SettingsSection>
      <SettingsRow icon={<FlaskConical className="h-[18px] w-[18px]" strokeWidth={2} />}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-text">{t("settings.diagnostics.lab")}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">{t("settings.diagnostics.labHint")}</p>
          </div>
          <button
            onClick={() => setOpen((value) => !value)}
            className="shrink-0 rounded-lg bg-text/8 px-3 py-1.5 text-sm font-semibold text-text transition-colors hover:bg-text/[.14]"
          >
            {open ? t("settings.diagnostics.labClose") : t("settings.diagnostics.labOpen")}
          </button>
        </div>

        {open && (
          <div className="mt-4 space-y-4">
            <div>
              <p className="mb-2 text-[13px] font-semibold text-text">W0 · {t("settings.diagnostics.labNative")}</p>
              <div className="flex flex-wrap gap-2">
                {button(t("settings.diagnostics.labPing"), ping, "ping")}
              </div>
            </div>

            <div className="border-t border-border pt-4">
              <p className="mb-2 text-[13px] font-semibold text-text">W5 · {t("settings.diagnostics.labOffline")}</p>
              <label className="mb-2 flex items-center gap-2 text-xs text-muted">
                <input type="checkbox" checked={absolute} onChange={(event) => setAbsolute(event.target.checked)} />
                {t("settings.diagnostics.labAbsolute")}
              </label>
              <div className="flex flex-wrap gap-2">
                {button(t("settings.diagnostics.labMp4"), prepareMp4, "mp4")}
                {button("HLS TS", () => prepare("ts"), "hls-ts")}
                {button("HLS fMP4", () => prepare("fmp4"), "hls-fmp4")}
                {button(t("settings.diagnostics.labPlay"), replay, "replay")}
                {button(t("settings.diagnostics.labSeek"), seek, "seek")}
              </div>
            </div>

            <video
              ref={videoRef}
              className="aspect-video w-full rounded-lg bg-black"
              controls
              playsInline
              loop
              onLoadedMetadata={() => {
                const video = videoRef.current;
                if (video) log("info", `metadata: ${video.duration.toFixed(2)}s, ${video.videoWidth}x${video.videoHeight}`);
              }}
              onCanPlay={() => log("ok", "canplay")}
              onPlaying={() => log("ok", "playing")}
              onLoadedData={() => log("info", `loadeddata: ${videoRef.current?.videoWidth ?? 0}x${videoRef.current?.videoHeight ?? 0}`)}
              onResize={() => log("info", `video size: ${videoRef.current?.videoWidth ?? 0}x${videoRef.current?.videoHeight ?? 0}`)}
              onPause={() => log("info", "pause")}
              onSeeked={() => log("ok", `seeked to ${(videoRef.current?.currentTime ?? 0).toFixed(2)}s`)}
              onError={() => {
                const error = videoRef.current?.error;
                log("err", `video error ${error?.code ?? "?"}: ${error?.message ?? ""}`);
              }}
            />

            <div className="border-t border-border pt-4">
              <p className="mb-2 text-[13px] font-semibold text-text">W8 · {t("settings.diagnostics.labBackground")}</p>
              <div className="flex flex-wrap gap-2">
                {button(t("settings.diagnostics.labAudioSession"), audioSession, "audio")}
                {button(t("settings.diagnostics.labPip"), pictureInPicture, "pip")}
                {button(t("settings.diagnostics.labBackgroundTest"), background, "background")}
              </div>
            </div>

            <div className="border-t border-border pt-4">
              <p className="mb-2 text-[13px] font-semibold text-text">W9 · DASH</p>
              <div className="flex flex-wrap gap-2">
                {button(t("settings.diagnostics.labDash"), dashFeatures, "dash-info")}
                {button(t("settings.diagnostics.labDashPlay"), dashPlay, "dash")}
              </div>
            </div>

            <div className="border-t border-border pt-4">
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="text-[13px] font-semibold text-text">{t("settings.diagnostics.labOutput")}</p>
                <button
                  onClick={() => setLines([])}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-muted transition-colors hover:bg-text/6"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={2} />
                  {t("settings.diagnostics.labClear")}
                </button>
              </div>
              <div ref={outputRef} className="max-h-80 select-text overflow-auto rounded-lg border border-border bg-text/3 p-2 font-mono text-[11px] leading-relaxed">
                {lines.length === 0
                  ? <p className="text-muted">{t("settings.diagnostics.labEmpty")}</p>
                  : lines.map((line) => (
                      <p key={line.id} className={cn("whitespace-pre-wrap break-all", line.tone === "err" ? "text-rose-500" : line.tone === "ok" ? "text-emerald-500" : "text-muted")}>
                        {line.at} {line.text}
                      </p>
                    ))}
              </div>
            </div>
          </div>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
