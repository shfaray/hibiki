import { WebPlugin } from "@capacitor/core";

export class HibikiProbeWeb extends WebPlugin {
  async ping(options = {}) {
    return {
      pong: true,
      message: options.message ?? "ping",
      plugin: "HibikiProbeWeb",
      timestamp: new Date().toISOString(),
    };
  }

  async info() {
    return {
      systemName: "web",
      systemVersion: navigator.userAgent,
      model: "browser",
      name: "browser",
      identifierForVendor: "",
      lowPowerMode: false,
      thermalState: "unknown",
      processorCount: navigator.hardwareConcurrency ?? 0,
      physicalMemoryMb: Math.round((navigator.deviceMemory ?? 0) * 1024),
      displayScale: window.devicePixelRatio,
      displayWidth: window.innerWidth,
      displayHeight: window.innerHeight,
      backgroundModes: [],
    };
  }

  async setAudioSession() {
    throw this.unimplemented("AVAudioSession is only available on iOS");
  }

  async download() {
    throw this.unimplemented("HibikiProbe.download is only available on iOS");
  }
}
