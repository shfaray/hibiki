export interface HibikiProbePingResult {
  pong: boolean;
  message: string;
  plugin: string;
  timestamp: string;
}

export interface HibikiProbeInfo {
  systemName: string;
  systemVersion: string;
  model: string;
  name: string;
  identifierForVendor: string;
  lowPowerMode: boolean;
  thermalState: string;
  processorCount: number;
  physicalMemoryMb: number;
  displayScale: number;
  displayWidth: number;
  displayHeight: number;
  backgroundModes: string[];
}

export interface HibikiProbeAudioSessionOptions {
  active?: boolean;
  category?: "ambient" | "soloAmbient" | "playback" | "playAndRecord" | "multiRoute" | "record";
  mode?: "default" | "spokenAudio" | "voiceChat" | "videoChat" | "gameChat" | "measurement" | "moviePlayback" | "videoRecording" | "voicePrompt";
  mixWithOthers?: boolean;
  duckOthers?: boolean;
}

export interface HibikiProbeAudioSessionResult {
  active: boolean;
  category: string;
  mode: string;
  sampleRate: number;
  outputChannels: number;
  outputRoute: string;
  backgroundModes: string[];
}

export interface HibikiProbeDownloadOptions {
  url: string;
  /** Relative to the app's Documents directory. Defaults to a unique name under probe/. */
  path?: string;
}

export interface HibikiProbeDownloadResult {
  uri: string;
  path: string;
  bytes: number;
  status: number;
}

export interface HibikiProbePlugin {
  ping(options?: { message?: string }): Promise<HibikiProbePingResult>;
  info(): Promise<HibikiProbeInfo>;
  setAudioSession(options: HibikiProbeAudioSessionOptions): Promise<HibikiProbeAudioSessionResult>;
  download(options: HibikiProbeDownloadOptions): Promise<HibikiProbeDownloadResult>;
}

export declare const HibikiProbe: HibikiProbePlugin;
export default HibikiProbe;
