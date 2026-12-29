import AVFoundation
import Capacitor
import Foundation
import UIKit

/// The first local Swift plugin in the app. Its job in P0 is narrow: prove that a plugin kept in
/// this repository is picked up by Capacitor's SPM project and callable from the WebView without
/// opening Xcode, and expose the few native answers the player/download spikes need.
@objc(HibikiProbePlugin)
public class HibikiProbePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HibikiProbePlugin"
    public let jsName = "HibikiProbe"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "ping", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAudioSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "download", returnType: CAPPluginReturnPromise)
    ]

    @objc func ping(_ call: CAPPluginCall) {
        let message = call.getString("message") ?? "ping"
        NSLog("[HibikiProbe] ping: %@", message)
        call.resolve([
            "pong": true,
            "message": message,
            "plugin": identifier,
            "timestamp": ISO8601DateFormatter().string(from: Date())
        ])
    }

    @objc func info(_ call: CAPPluginCall) {
        let device = UIDevice.current
        let process = ProcessInfo.processInfo
        let screen = UIScreen.main
        call.resolve([
            "systemName": device.systemName,
            "systemVersion": device.systemVersion,
            "model": device.model,
            "name": device.name,
            "identifierForVendor": device.identifierForVendor?.uuidString ?? "",
            "lowPowerMode": process.isLowPowerModeEnabled,
            "thermalState": thermalStateName(process.thermalState),
            "processorCount": process.processorCount,
            "physicalMemoryMb": Int(process.physicalMemory / 1_048_576),
            "displayScale": screen.scale,
            "displayWidth": screen.bounds.width,
            "displayHeight": screen.bounds.height,
            "backgroundModes": Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] ?? []
        ])
    }

    /// Puts the app's audio session into a category that should keep `<video>` audio alive when the
    /// screen locks. The W8 spike needs to know whether WKWebView honours it without a native player.
    @objc func setAudioSession(_ call: CAPPluginCall) {
        let active = call.getBool("active") ?? true
        let category = audioCategory(call.getString("category") ?? "playback")
        let mode = audioMode(call.getString("mode") ?? "moviePlayback")
        var options: AVAudioSession.CategoryOptions = []
        if call.getBool("mixWithOthers") == true {
            options.insert(.mixWithOthers)
        }
        if call.getBool("duckOthers") == true {
            options.insert(.duckOthers)
        }

        do {
            let session = AVAudioSession.sharedInstance()
            if active {
                try session.setCategory(category, mode: mode, options: options)
                try session.setActive(true)
            } else {
                try session.setActive(false, options: .notifyOthersOnDeactivation)
            }
            let route = session.currentRoute.outputs
                .map { "\($0.portType.rawValue):\($0.portName)" }
                .joined(separator: ",")
            call.resolve([
                "active": active,
                "category": session.category.rawValue,
                "mode": session.mode.rawValue,
                "sampleRate": session.sampleRate,
                "outputChannels": session.outputNumberOfChannels,
                "outputRoute": route,
                "backgroundModes": Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] ?? []
            ])
        } catch {
            call.reject("AVAudioSession failed: \(error.localizedDescription)", nil, error)
        }
    }

    /// A one-shot download used by the lab to put a real stream on disk before the offline playback
    /// test. It is deliberately not the production download transport (that is W5's own port).
    @objc func download(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"), let url = URL(string: urlString) else {
            call.reject("url is required")
            return
        }
        let relative = call.getString("path") ?? "probe/download-\(UUID().uuidString)"
        guard !relative.components(separatedBy: "/").contains("..") else {
            call.reject("path must stay inside the app's Documents directory")
            return
        }
        guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            call.reject("Documents directory is unavailable")
            return
        }
        let destination = documents.appendingPathComponent(relative)

        let task = URLSession.shared.dataTask(with: url) { data, response, error in
            if let error {
                DispatchQueue.main.async {
                    call.reject("download failed: \(error.localizedDescription)", nil, error)
                }
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(status) else {
                DispatchQueue.main.async {
                    call.reject("download failed with HTTP \(status)")
                }
                return
            }
            guard let data else {
                DispatchQueue.main.async {
                    call.reject("download returned no data")
                }
                return
            }
            do {
                try FileManager.default.createDirectory(
                    at: destination.deletingLastPathComponent(),
                    withIntermediateDirectories: true
                )
                try data.write(to: destination, options: .atomic)
                let size = (try? destination.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? data.count
                DispatchQueue.main.async {
                    call.resolve([
                        "uri": destination.absoluteString,
                        "path": destination.path,
                        "bytes": size,
                        "status": status
                    ])
                }
            } catch {
                DispatchQueue.main.async {
                    call.reject("could not save the download: \(error.localizedDescription)", nil, error)
                }
            }
        }
        task.resume()
    }

    private func audioCategory(_ name: String) -> AVAudioSession.Category {
        switch name {
        case "ambient": return .ambient
        case "soloAmbient": return .soloAmbient
        case "playAndRecord": return .playAndRecord
        case "multiRoute": return .multiRoute
        case "record": return .record
        default: return .playback
        }
    }

    private func audioMode(_ name: String) -> AVAudioSession.Mode {
        switch name {
        case "default": return .default
        case "spokenAudio": return .spokenAudio
        case "voiceChat": return .voiceChat
        case "videoChat": return .videoChat
        case "gameChat": return .gameChat
        case "measurement": return .measurement
        case "moviePlayback": return .moviePlayback
        case "videoRecording": return .videoRecording
        case "voicePrompt": return .voicePrompt
        default: return .moviePlayback
        }
    }

    private func thermalStateName(_ state: ProcessInfo.ThermalState) -> String {
        switch state {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
    }
}
