import Capacitor
import Foundation

/// The iOS `DownloadTransferPort`: the same open -> pipe -> cancel split as the Android plugin so
/// the shared downloader can look at a response (status, headers) before deciding whether a resumed
/// transfer appends or replaces. URLSession streams a body to disk through its delegate, so a large
/// MP4 never passes through JavaScript as one base64 string.
@objc(HibikiDownloadsPlugin)
public class HibikiDownloadsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HibikiDownloadsPlugin"
    public let jsName = "HibikiDownloads"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pipe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "documentsPath", returnType: CAPPluginReturnPromise)
    ]

    private let stateQueue = DispatchQueue(label: "org.akkirrai.hibiki.downloads.state")
    private var sessions: [String: DownloadSession] = [:]

    @objc func open(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let urlString = call.getString("url") else {
            call.reject("id and url are required")
            return
        }
        let trimmedUrl = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        let absoluteUrl = trimmedUrl.hasPrefix("//") ? "https:\(trimmedUrl)" : trimmedUrl
        guard let url = URL(string: absoluteUrl),
              let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              url.host != nil else {
            call.reject("Unsupported URL: expected an absolute HTTP(S) address")
            return
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 60
        let headers = call.getObject("headers") ?? [:]
        for (name, value) in headers {
            request.setValue(String(describing: value), forHTTPHeaderField: name)
        }
        let session = DownloadSession(id: id, request: request, plugin: self)
        session.setOpenCall(call)
        stateQueue.sync {
            sessions[id] = session
        }
        session.start()
    }

    @objc func pipe(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let filePath = call.getString("filePath") else {
            call.reject("id and filePath are required")
            return
        }
        let session = stateQueue.sync { sessions[id] }
        guard let session else {
            call.reject("no open response \(id)")
            return
        }
        session.attachPipe(
            call: call,
            filePath: filePath,
            append: call.getBool("append") ?? false,
            buffered: call.getBool("buffered") ?? false
        )
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.resolve()
            return
        }
        let session = stateQueue.sync { sessions.removeValue(forKey: id) }
        session?.cancel()
        call.resolve()
    }

    @objc func documentsPath(_ call: CAPPluginCall) {
        guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            call.reject("Documents directory is unavailable")
            return
        }
        call.resolve(["path": documents.path])
    }

    fileprivate func remove(id: String, session: DownloadSession) {
        stateQueue.sync {
            if sessions[id] === session {
                sessions.removeValue(forKey: id)
            }
        }
    }

    fileprivate func emitProgress(id: String, received: Int, total: Int) {
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("progress", data: [
                "id": id,
                "received": received,
                "contentLength": total
            ])
        }
    }

    /// Maps the app's shared `/hibiki/...` paths onto the app's Documents directory. The native
    /// Filesystem plugin uses the same root, so the database rows and the files agree.
    fileprivate func resolve(path: String) -> URL? {
        guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return nil
        }
        if path.hasPrefix("file://") {
            guard let url = URL(string: path) else { return nil }
            return inDocuments(url, documents) ? url : nil
        }
        let relative: String
        if path.hasPrefix("/hibiki/") {
            relative = String(path.dropFirst("/hibiki/".count))
        } else if path.hasPrefix("/") {
            relative = String(path.dropFirst())
        } else {
            relative = path
        }
        let url = documents.appendingPathComponent(relative)
        return inDocuments(url, documents) ? url : nil
    }

    private func inDocuments(_ url: URL, _ documents: URL) -> Bool {
        let root = documents.standardizedFileURL.path
        let target = url.standardizedFileURL.path
        return target == root || target.hasPrefix(root + "/")
    }
}

/// One URLSession response. `open` resolves as soon as the response headers arrive; until `pipe`
/// attaches, the body is held in memory. The port calls pipe immediately, so that window is short;
/// keeping it makes the two-step contract safe even when a tiny body finishes before the bridge
/// delivers the pipe call.
final class DownloadSession: NSObject, URLSessionDataDelegate {
    private let id: String
    private let request: URLRequest
    private weak var plugin: HibikiDownloadsPlugin?
    private let stateQueue = DispatchQueue(label: "org.akkirrai.hibiki.downloads.session")
    private var urlSession: URLSession?
    private var task: URLSessionDataTask?
    private var openCall: CAPPluginCall?
    private var pipeCall: CAPPluginCall?
    private var fileURL: URL?
    private var fileHandle: FileHandle?
    private var startingFileSize: UInt64 = 0
    private var append = false
    private var buffered = false
    private var pending = Data()
    private var bufferedBody = Data()
    private var bytesWritten = 0
    /// The last byte count a progress event carried. On cancel the file is truncated back to it,
    /// so a resume Range starts exactly where the JS downloader believes the file ends.
    private var lastReportedBytes = 0
    private var expectedLength: Int64 = -1
    private var responseStatus = 0
    private var responseHeaders: [String: [String]] = [:]
    private var openResolved = false
    private var finished = false
    private var cancelled = false
    private var lastProgressAt = Date.distantPast

    init(id: String, request: URLRequest, plugin: HibikiDownloadsPlugin) {
        self.id = id
        self.request = request
        self.plugin = plugin
        super.init()
    }

    func setOpenCall(_ call: CAPPluginCall) {
        openCall = call
    }

    func start() {
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 60
        configuration.timeoutIntervalForResource = 3600
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
        urlSession = session
        let task = session.dataTask(with: request)
        self.task = task
        task.resume()
    }

    func attachPipe(call: CAPPluginCall, filePath: String, append: Bool, buffered: Bool) {
        stateQueue.sync {
            if cancelled {
                reject(call, "CANCELED", "The download was cancelled")
                return
            }
            guard let fileURL = plugin?.resolve(path: filePath) else {
                reject(call, "INVALID_PATH", "The download path is outside Documents")
                return
            }
            self.pipeCall = call
            self.fileURL = fileURL
            self.append = append
            self.buffered = buffered
            do {
                try FileManager.default.createDirectory(
                    at: fileURL.deletingLastPathComponent(),
                    withIntermediateDirectories: true
                )
            } catch {
                reject(call, nil, "Could not create the download directory: \(error.localizedDescription)")
                return
            }
            if buffered {
                // Nothing is written until the whole body arrives; an abort then leaves the file alone.
                if finished {
                    finishPipe()
                }
                return
            }
            do {
                fileHandle = try openHandle(fileURL, append: append)
                startingFileSize = append ? (try fileHandle?.seekToEnd() ?? 0) : 0
                if !pending.isEmpty {
                    try fileHandle?.write(contentsOf: pending)
                    bytesWritten += pending.count
                    pending.removeAll(keepingCapacity: false)
                }
            } catch {
                reject(call, nil, "Could not open the download file: \(error.localizedDescription)")
                return
            }
            if finished {
                finishPipe()
            }
        }
    }

    func cancel() {
        stateQueue.sync {
            cancelled = true
            task?.cancel()
            task = nil
            if !openResolved, let call = openCall {
                openCall = nil
                openResolved = true
                reject(call, "CANCELED", "The download was cancelled")
            }
            if let call = pipeCall {
                pipeCall = nil
                reject(call, "CANCELED", "The download was cancelled")
            }
            // A progressive MP4 may be paused and resumed with a Range. Drop the tail written after
            // the last progress event so the file ends exactly where the JS downloader resumes.
            if !buffered, fileHandle != nil {
                try? fileHandle?.truncate(atOffset: startingFileSize + UInt64(lastReportedBytes))
            }
            closeHandle()
            urlSession?.invalidateAndCancel()
            urlSession = nil
        }
    }

    // MARK: - URLSessionDataDelegate

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        stateQueue.sync {
            let http = response as? HTTPURLResponse
            responseStatus = http?.statusCode ?? 0
            expectedLength = response.expectedContentLength
            responseHeaders = normalizedHeaders(http?.allHeaderFields ?? [:])
            if !openResolved, let call = openCall {
                openResolved = true
                openCall = nil
                let result: [String: Any] = [
                    "status": responseStatus,
                    "headers": responseHeaders,
                    "contentLength": expectedLength
                ]
                DispatchQueue.main.async { call.resolve(result) }
            }
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        stateQueue.sync {
            guard !cancelled else { return }
            if pipeCall == nil {
                pending.append(data)
                return
            }
            if buffered {
                bufferedBody.append(data)
                return
            }
            do {
                try fileHandle?.write(contentsOf: data)
                bytesWritten += data.count
                reportProgress(force: false)
            } catch {
                // Stop the transfer; didComplete will reject the pipe call.
                task?.cancel()
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        stateQueue.sync {
            if let error, !cancelled {
                if !openResolved, let call = openCall {
                    openResolved = true
                    openCall = nil
                    reject(call, nil, error.localizedDescription)
                }
                if let call = pipeCall {
                    pipeCall = nil
                    reject(call, nil, error.localizedDescription)
                }
                closeHandle()
                finished = true
                cleanup()
                return
            }
            finished = true
            if pipeCall != nil {
                finishPipe()
            } else if !openResolved, let call = openCall {
                // A response was expected before any body; no response means the request never
                // reached the server.
                openResolved = true
                openCall = nil
                reject(call, nil, "The server returned no response")
                cleanup()
            }
            // Otherwise keep the session until pipe attaches (or cancel removes it): a tiny body
            // can finish before the bridge delivers the pipe call, and pipe still has to write it.
        }
    }

    // MARK: - State

    private func finishPipe() {
        guard let call = pipeCall else { return }
        pipeCall = nil
        if buffered {
            do {
                let body = pending + bufferedBody
                pending.removeAll(keepingCapacity: false)
                bufferedBody.removeAll(keepingCapacity: false)
                let handle = try openHandle(fileURL!, append: append)
                try handle.write(contentsOf: body)
                try handle.close()
                bytesWritten = body.count
                reportProgress(force: true)
                let written = bytesWritten
                DispatchQueue.main.async { call.resolve(["bytesWritten": written]) }
            } catch {
                reject(call, nil, "Could not write the download: \(error.localizedDescription)")
            }
        } else {
            closeHandle()
            reportProgress(force: true)
            let written = bytesWritten
            DispatchQueue.main.async { call.resolve(["bytesWritten": written]) }
        }
        cleanup()
    }

    private func openHandle(_ url: URL, append: Bool) throws -> FileHandle {
        if !FileManager.default.fileExists(atPath: url.path) {
            _ = FileManager.default.createFile(atPath: url.path, contents: nil)
        }
        let handle = try FileHandle(forWritingTo: url)
        if append {
            _ = try handle.seekToEnd()
        } else {
            try handle.truncate(atOffset: 0)
        }
        return handle
    }

    private func closeHandle() {
        try? fileHandle?.close()
        fileHandle = nil
    }

    private func reportProgress(force: Bool) {
        let now = Date()
        if !force && now.timeIntervalSince(lastProgressAt) < 0.2 { return }
        lastProgressAt = now
        lastReportedBytes = bytesWritten
        plugin?.emitProgress(id: id, received: bytesWritten, total: Int(clamping: expectedLength))
    }

    private func cleanup() {
        closeHandle()
        task = nil
        urlSession?.finishTasksAndInvalidate()
        urlSession = nil
        plugin?.remove(id: id, session: self)
    }

    private func reject(_ call: CAPPluginCall, _ code: String?, _ message: String) {
        DispatchQueue.main.async {
            call.reject(message, code)
        }
    }

    private func normalizedHeaders(_ raw: [AnyHashable: Any]) -> [String: [String]] {
        var headers: [String: [String]] = [:]
        for (name, value) in raw {
            let key = String(describing: name).lowercased()
            if let values = value as? [String] {
                headers[key] = values
            } else {
                headers[key] = [String(describing: value)]
            }
        }
        return headers
    }
}
