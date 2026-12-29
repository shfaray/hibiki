// Resolvers for the built-in sources' player pages that need no Aniyomi extension: the same
// Kodik/VK/Aksor pages the Android build opens through an APK are opened here over plain HTTP.
// Only used where the platform has no APK sources (iOS); Android and desktop keep the extension.
import type { PlayerLink, VideoSegment } from "@shared/types";
import type { HttpPort } from "../../platform/types";
import { getPlatform } from "../platform";
import { logger } from "../logger";

export interface BuiltInResolver {
  /** The `player` field of a PlayerLink's resolver (`kodik`, `vk`, ...). */
  player: string;
  resolve(link: PlayerLink, http: HttpPort): Promise<PlayerLink[]>;
}

function originOf(url: string): string {
  const match = /^(https?:\/\/[^/]+)/i.exec(url);
  if (!match) throw new Error(`Not an HTTP address: ${url}`);
  return match[1];
}

function mergeHeaders(base: Record<string, string> | null | undefined, extra: Record<string, string>): Record<string, string> {
  return { ...(base ?? {}), ...extra };
}

function cookieHeader(headers: Record<string, string[]>): string | null {
  const values = headers["set-cookie"];
  if (!values?.length) return null;
  return values.map((value) => value.split(";")[0]).join("; ");
}

function parseTimecodeMs(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length === 0 || parts.length > 3) return null;
  let multiplier = 1000;
  let total = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const value = parseInt(parts[i], 10);
    if (Number.isNaN(value)) return null;
    total += value * multiplier;
    multiplier *= 60;
  }
  return total;
}

function parseSkipSegments(html: string): VideoSegment[] {
  const regex = /parseSkipButton\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']\s*\)/g;
  const segments: VideoSegment[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const [start, end] = match[1].split("-");
    if (!start || !end) continue;
    const startMs = parseTimecodeMs(start);
    const endMs = parseTimecodeMs(end);
    if (startMs === null || endMs === null || endMs <= startMs) continue;
    const kind = match[2].trim().toLowerCase();
    const type: VideoSegment["type"] = kind === "opening" || kind === "op" || kind === "intro" ? "OPENING" : kind === "ending" || kind === "ed" || kind === "outro" ? "ENDING" : "UNKNOWN";
    const key = `${type}:${startMs}:${endMs}`;
    if (seen.has(key)) continue;
    seen.add(key);
    segments.push({ type, startMs, endMs });
  }
  return segments;
}

/** Kodik obfuscates the stream addresses with a Caesar shift applied to the base64 text itself. */
export function decodeShifted(raw: string): string {
  if (raw.includes("//")) return raw;
  let shifted = "";
  for (const ch of raw) {
    if (!/[A-Za-z]/.test(ch)) {
      shifted += ch;
      continue;
    }
    const base = ch >= "A" && ch <= "Z" ? 65 : 97;
    shifted += String.fromCharCode(((ch.charCodeAt(0) - base + 18) % 26) + base);
  }
  const padded = shifted + "=".repeat((4 - (shifted.length % 4)) % 4);
  try {
    return atob(padded);
  } catch {
    return raw;
  }
}

interface KodikPage {
  videoId: string;
  type: string;
  hash: string;
  urlParams: Record<string, string>;
}

function parsePage(html: string): KodikPage {
  const params = /\burlParams\s*=\s*'([^']+)'/.exec(html)?.[1];
  const videoId = /\b(?:var\s+videoId|(?:videoInfo|vInfo)\.id)\s*=\s*["']([^"']+)["']/.exec(html)?.[1];
  const type = /\b(?:var\s+type|(?:videoInfo|vInfo)\.type)\s*=\s*["']([^"']+)["']/.exec(html)?.[1];
  const hash = /\b(?:vInfo|videoInfo)\.hash\s*=\s*["']([^"']+)["']/.exec(html)?.[1];
  if (!params) throw new Error("Kodik could not read urlParams from the embed page");
  if (!videoId) throw new Error("Kodik could not read videoId from the embed page");
  if (!type) throw new Error("Kodik could not read type from the embed page");
  if (!hash) throw new Error("Kodik could not read hash from the embed page");
  const raw = JSON.parse(params) as Record<string, unknown>;
  const urlParams: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const text = value === null || value === undefined ? "" : String(value);
    if (key === "ref" && (text.includes("%") || text.includes("+"))) {
      try {
        urlParams[key] = decodeURIComponent(text.replace(/\+/g, " "));
      } catch {
        urlParams[key] = text;
      }
    } else {
      urlParams[key] = text;
    }
  }
  return { videoId, type, hash, urlParams };
}

const REQUIRED = ["d", "d_sign", "pd", "pd_sign", "ref", "ref_sign"];

function formOf(page: KodikPage): URLSearchParams {
  const form = new URLSearchParams();
  for (const key of REQUIRED) form.set(key, page.urlParams[key] ?? "");
  form.set("bad_user", "false");
  form.set("cdn_is_working", "false");
  form.set("type", page.type);
  form.set("hash", page.hash);
  form.set("id", page.videoId);
  form.set("info", "{}");
  return form;
}

function streamTypeOf(type: string, url: string): PlayerLink["type"] {
  const clean = url.split("?")[0].split("#")[0].toLowerCase();
  const lowerType = type.toLowerCase();
  if (lowerType.includes("mpegurl") || lowerType.includes("m3u8") || clean.endsWith(".m3u8")) return "DIRECT_HLS";
  if (lowerType.includes("mpd") || clean.endsWith(".mpd")) return "DIRECT_DASH";
  return "DIRECT_MP4";
}

function qualityOf(key: string, url: string): string {
  const manifest = /\/(\d+)\.mp4:hls:manifest\.m3u8(?=$|[?#])/.exec(url)?.[1];
  const digits = manifest ?? /\d{3,4}/.exec(key)?.[0];
  return digits ? `${digits}p` : "auto";
}

function numericQuality(quality: string): number {
  const digits = /\d{3,4}/.exec(quality)?.[0];
  return digits ? parseInt(digits, 10) : 0;
}

function linksFrom(payload: { links?: Record<string, Array<{ src?: string; type?: string }>> }, pageUrl: string, segments: VideoSegment[]): PlayerLink[] {
  const seen = new Set<string>();
  const result: PlayerLink[] = [];
  for (const [key, items] of Object.entries(payload.links ?? {})) {
    for (const item of items ?? []) {
      if (!item.src) continue;
      const url = decodeShifted(item.src);
      const quality = qualityOf(key, url);
      const id = `${quality}|${url}`;
      if (seen.has(id)) continue;
      seen.add(id);
      result.push({
        url,
        type: streamTypeOf(item.type ?? "", url),
        quality,
        headers: { Referer: pageUrl },
        segments,
      });
    }
  }
  result.sort((a, b) => numericQuality(b.quality ?? "") - numericQuality(a.quality ?? ""));
  return result;
}

async function postFtor(http: HttpPort, endpoint: string, form: URLSearchParams, pageUrl: string, pageOrigin: string, headers: Record<string, string> | null | undefined, cookie: string | null) {
  const response = await http.request({
    url: endpoint,
    method: "POST",
    headers: mergeHeaders(headers, {
      Accept: "application/json, text/javascript, */*; q=0.01",
      Origin: pageOrigin,
      Referer: pageUrl,
      "X-Requested-With": "XMLHttpRequest",
      "Content-Type": "application/x-www-form-urlencoded",
      ...(cookie ? { Cookie: cookie } : {}),
    }),
    body: form.toString(),
    timeoutMs: 30_000,
  });
  if (response.status < 200 || response.status >= 300) return null;
  try {
    return JSON.parse(response.body) as { links?: Record<string, Array<{ src?: string; type?: string }>> };
  } catch {
    return null;
  }
}

/** A moved `/ftor` alias hides as an atob() literal in the per-episode player script. */
async function aliasEndpoint(http: HttpPort, html: string, pageUrl: string, pageOrigin: string, headers: Record<string, string> | null | undefined): Promise<string> {
  const source = /src=["']((?:\/\/[^"']+)?\/assets\/js\/app\.player_single[^"']+)["']/i.exec(html)?.[1];
  if (!source) return `${pageOrigin}/ftor`;
  const scope = /^\/assets\/js\/app\.player_single/.test(source)
    ? /^(https?:\/\/[^/]+)/i.exec(pageUrl)?.[1] ?? pageOrigin
    : pageOrigin;
  const url = source.startsWith("//") ? `https:${source}` : source.startsWith("/") ? scope + source : source;
  const response = await http.request({ url, headers: mergeHeaders(headers, { Referer: pageUrl, Accept: "*/*" }), timeoutMs: 30_000 }).catch(() => null);
  if (!response || response.status < 200 || response.status >= 300) return `${pageOrigin}/ftor`;
  const regex = /atob\("([A-Za-z0-9+/=]+)"\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(response.body)) !== null) {
    try {
      const decoded = atob(match[1]);
      if (decoded.startsWith("/") && !decoded.startsWith("//") && decoded.length <= 16) return pageOrigin + decoded;
    } catch {
      // Not base64 after all.
    }
  }
  return `${pageOrigin}/ftor`;
}

export const kodikResolver: BuiltInResolver = {
  player: "kodik",
  async resolve(link, http) {
    const pageUrl = link.url.startsWith("//") ? `https:${link.url}` : link.url;
    const pageOrigin = originOf(pageUrl);
    const pageHeaders = link.headers ?? {};
    const response = await http.request({
      url: pageUrl,
      headers: mergeHeaders(pageHeaders, { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }),
      timeoutMs: 30_000,
    });
    if (response.status < 200 || response.status >= 300) throw new Error(`Kodik returned HTTP ${response.status}`);
    const page = parsePage(response.body);
    const segments = parseSkipSegments(response.body);
    const form = formOf(page);
    const cookie = cookieHeader(response.headers);
    let payload = await postFtor(http, `${pageOrigin}/ftor`, form, pageUrl, pageOrigin, pageHeaders, cookie);
    if (!payload) {
      const alias = await aliasEndpoint(http, response.body, pageUrl, pageOrigin, pageHeaders);
      if (alias !== `${pageOrigin}/ftor`) payload = await postFtor(http, alias, form, pageUrl, pageOrigin, pageHeaders, cookie);
    }
    if (!payload) throw new Error("Kodik rejected its /ftor request");
    const links = linksFrom(payload, pageUrl, segments);
    if (links.length === 0) throw new Error("Kodik returned no playable qualities");
    logger.info("resolve", `kodik: ${links.length} stream(s) [${links.map((stream) => stream.quality).join(", ")}]`);
    return links;
  },
};

function qualityFromKey(key: string): number {
  const value = key.replace(/^q/, "").replace(/p$/, "").toLowerCase();
  if (value === "2k") return 1440;
  if (value === "4k") return 2160;
  const digits = parseInt(value, 10);
  return Number.isNaN(digits) ? 0 : digits;
}

function streamOf(url: string, quality: string, headers: Record<string, string>): PlayerLink {
  const clean = url.split("?")[0].toLowerCase();
  return {
    url,
    type: clean.endsWith(".mpd") ? "DIRECT_DASH" : clean.endsWith(".m3u8") ? "DIRECT_HLS" : "DIRECT_MP4",
    quality,
    headers,
  };
}

/** Aksor's page holds either a `/api/video/{id}` endpoint or a single `video_url` meta. */
export const aksorResolver: BuiltInResolver = {
  player: "aksor",
  async resolve(link, http) {
    const pageUrl = link.url.startsWith("//") ? `https:${link.url}` : link.url;
    const pageOrigin = originOf(pageUrl);
    const id = /\/video\/([^/?#]+)/.exec(pageUrl)?.[1];
    if (!id) throw new Error("Aksor: no video id in the player address");
    const headers = mergeHeaders(link.headers, { Referer: pageUrl, "User-Agent": "Mozilla/5.0" });

    const fromApi = async (url: string): Promise<PlayerLink[]> => {
      const response = await http.request({ url, headers: mergeHeaders(headers, { Accept: "application/json" }), timeoutMs: 30_000 }).catch(() => null);
      if (!response || response.status < 200 || response.status >= 300) return [];
      try {
        const parsed = JSON.parse(response.body) as { qualities?: Record<string, string> };
        return Object.entries(parsed.qualities ?? {})
          .filter(([, value]) => !!value)
          .map(([key, value]) => streamOf(value, `${qualityFromKey(key)}p`, headers))
          .sort((a, b) => numericQuality(b.quality ?? "") - numericQuality(a.quality ?? ""));
      } catch {
        return [];
      }
    };

    let streams = await fromApi(`${pageOrigin}/api/video/${id}`);
    if (streams.length === 0) {
      const page = await http.request({ url: pageUrl, headers: mergeHeaders(headers, { Accept: "text/html,*/*" }), timeoutMs: 30_000 });
      if (page.status < 200 || page.status >= 300) throw new Error(`Aksor returned HTTP ${page.status}`);
      const meta = /<meta[^>]+name=["']video_url["'][^>]+content=["']([^"']+)/i.exec(page.body)?.[1];
      if (meta) {
        streams = [streamOf(meta, qualityOf("", meta), headers)];
      } else {
        const scripts = [...page.body.matchAll(/<script[^>]+src=["']([^"']+)/gi)].map((match) => match[1]);
        for (const source of scripts) {
          const scriptUrl = source.startsWith("//") ? `https:${source}` : source.startsWith("/") ? pageOrigin + source : source;
          const script = await http.request({ url: scriptUrl, headers: mergeHeaders(headers, { Accept: "*/*" }), timeoutMs: 30_000 }).catch(() => null);
          const apiPath = script ? /["']([^"']*\/api)["']/.exec(script.body)?.[1] : undefined;
          if (!apiPath) continue;
          const base = apiPath.startsWith("http") ? apiPath : pageOrigin + (apiPath.startsWith("/") ? "" : "/") + apiPath;
          streams = await fromApi(`${base}/video/${id}`);
          if (streams.length > 0) break;
        }
      }
    }
    if (streams.length === 0) throw new Error("Aksor returned no qualities");
    logger.info("resolve", `aksor: ${streams.length} stream(s) [${streams.map((stream) => stream.quality).join(", ")}]`);
    return streams;
  },
};

const RESOLVERS: BuiltInResolver[] = [kodikResolver, aksorResolver];

/** The platform's own resolver for this player, where it has one and runs no APK extensions. */
export function builtInResolverOf(player: string | undefined | null): BuiltInResolver | null {
  if (!player || getPlatform().apkSources) return null;
  return RESOLVERS.find((resolver) => resolver.player === player) ?? null;
}
