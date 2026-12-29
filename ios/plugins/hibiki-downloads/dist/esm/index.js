import { registerPlugin } from "@capacitor/core";

// The native side registers this name (HibikiDownloadsPlugin.jsName). There is no web fallback:
// the iOS platform adapter is the only caller.
const HibikiDownloads = registerPlugin("HibikiDownloads");

export { HibikiDownloads };
