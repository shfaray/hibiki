import { registerPlugin } from "@capacitor/core";

// The native side registers this name (HibikiProbePlugin.jsName). The web implementation only
// exists so the diagnostics component can be opened in a browser while developing; the real
// methods live in ios/Sources.
const HibikiProbe = registerPlugin("HibikiProbe", {
  web: () => import("./web.js").then((module) => new module.HibikiProbeWeb()),
});

export { HibikiProbe };
