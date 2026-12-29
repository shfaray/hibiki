import { describe, expect, it } from "vitest";
import { iosHttpUrl } from "./url";

describe("iosHttpUrl", () => {
  it("adds HTTPS to protocol-relative media URLs", () => {
    expect(iosHttpUrl("//cdn.example/video.m3u8?token=abc")).toBe("https://cdn.example/video.m3u8?token=abc");
  });

  it("preserves absolute HTTP(S) URLs", () => {
    expect(iosHttpUrl("https://cdn.example/video.mp4?token=abc")).toBe("https://cdn.example/video.mp4?token=abc");
    expect(iosHttpUrl("http://cdn.example/video.mp4")).toBe("http://cdn.example/video.mp4");
  });

  it.each(["blob:https://cdn.example/video", "data:video/mp4,abc", "not a URL", "https://"]) (
    "rejects a URL URLSession cannot fetch: %s",
    (url) => expect(() => iosHttpUrl(url)).toThrow("absolute HTTP(S) address"),
  );
});
