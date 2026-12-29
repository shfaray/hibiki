// HTTP on iOS: Capacitor's native bridge (URLSession) rather than the WebView's fetch, so a source's
// requests are not subject to CORS and can carry Referer/Cookie/User-Agent. In a plain browser
// (the local web check) the same code falls back to fetch.
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import type { HttpPort, HttpRequest, HttpResponse } from "../types";
import { iosHttpUrl } from "./url";

function headerValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (value === null || value === undefined) return [];
  return [String(value)];
}

function normalizeHeaders(raw: Record<string, unknown> | null | undefined): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(raw ?? {})) {
    const key = name.toLowerCase();
    merged[key] = [...(merged[key] ?? []), ...headerValues(value)];
  }
  return merged;
}

function bodyOf(data: unknown): string {
  if (data === null || data === undefined) return "";
  if (typeof data === "string") return data;
  if (typeof data === "object") return JSON.stringify(data);
  return String(data);
}

function timeoutError(): Error {
  return Object.assign(new Error("The request timed out"), { name: "TimeoutError" });
}

export const iosHttp: HttpPort = {
  async request(request: HttpRequest): Promise<HttpResponse> {
    if (request.signal?.aborted) throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    const url = iosHttpUrl(request.url);

    let timer: ReturnType<typeof setTimeout> | null = null;
    let rejectAbort: ((error: Error) => void) | null = null;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    const onAbort = () => rejectAbort?.(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
    request.signal?.addEventListener("abort", onAbort, { once: true });
    if (request.timeoutMs && request.timeoutMs > 0) {
      timer = setTimeout(() => rejectAbort?.(timeoutError()), request.timeoutMs);
    }

    const run = async (): Promise<HttpResponse> => {
      if (Capacitor.isNativePlatform()) {
        const response = await CapacitorHttp.request({
          url,
          method: (request.method ?? "GET").toUpperCase(),
          headers: request.headers,
          data: request.body,
          responseType: "text",
          disableRedirects: request.redirect === "manual",
          readTimeout: request.timeoutMs && request.timeoutMs > 0 ? request.timeoutMs : undefined,
          connectTimeout: 30_000,
        });
        return {
          status: response.status,
          url: response.url || url,
          headers: normalizeHeaders(response.headers as unknown as Record<string, unknown>),
          body: bodyOf(response.data),
        };
      }

      const response = await fetch(url, {
        method: request.method ?? "GET",
        headers: request.headers,
        body: request.body,
        redirect: request.redirect === "manual" ? "manual" : "follow",
      });
      const headers: Record<string, string[]> = {};
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = [value];
      });
      return { status: response.status, url: response.url, headers, body: await response.text() };
    };

    try {
      return await Promise.race([run(), aborted]);
    } catch (error) {
      if ((error as { name?: string }).name === "AbortError") throw error;
      if ((error as { name?: string }).name === "TimeoutError") throw error;
      throw new Error(`network error: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (timer !== null) clearTimeout(timer);
      request.signal?.removeEventListener("abort", onAbort);
    }
  },
};
