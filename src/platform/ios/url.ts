/** URLSession needs an absolute HTTP(S) URL. Some resolvers return protocol-relative URLs (`//host/path`),
 * which work in a browser but have no scheme when passed directly to a native request. */
export function iosHttpUrl(value: string): string {
  const input = value.trim();
  const absolute = input.startsWith("//") ? `https:${input}` : input;
  let url: URL;
  try {
    url = new URL(absolute);
  } catch {
    throw new Error("Unsupported URL: expected an absolute HTTP(S) address");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    throw new Error("Unsupported URL: expected an absolute HTTP(S) address");
  }
  // Keep the original escaping and query bytes: media URLs often carry signatures in both.
  return absolute;
}
