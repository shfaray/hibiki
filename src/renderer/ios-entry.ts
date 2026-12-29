// The iOS build's entry point (vite.android.config.ts swaps it in for src/main.tsx when
// HIBIKI_MOBILE_TARGET=ios): the backend has to be up and window.hibiki set before any renderer
// module reads it.
import { installIosHibiki } from "../platform/ios/bootstrap";

try {
  await installIosHibiki();
  await import("./src/main");
} catch (error) {
  document.getElementById("root")!.textContent = `hibiki could not start: ${error instanceof Error ? error.message : String(error)}`;
  throw error;
}
