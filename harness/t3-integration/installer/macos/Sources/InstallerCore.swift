import AppKit
import CryptoKit
import Darwin
import Foundation

let kDefaultFeedURLString = "https://github.com/keepitmello/Rubato/releases/latest/download/latest-mac.yml"
let kDefaultInstallDir = "/Applications"
let kRubatoBundleIdentifier = "app.rubato.t3"
let kRubatoAppName = "Rubato.app"
let kInstallerUserAgent = "Rubato-Installer/1.0 (macOS)"

enum InstallerError: Error, LocalizedError {
    case unsupportedArchitecture(String)
    case cancelled
    case networkError(String)
    case httpError(statusCode: Int, url: String)
    case invalidFeed(String)
    case invalidPayloadURL(String)
    case checksumMismatch(expected: String, actual: String)
    case runningAppNotClosed
    case extractionFailed(String)
    case appBundleNotFound
    case permissionDenied(String)
    case installFailed(String)
    case launchFailed(String)

    var errorDescription: String? {
        switch self {
        case .unsupportedArchitecture(let arch):
            return "Unsupported architecture: \(arch) (Apple Silicon required)"
        case .cancelled:
            return "Installation cancelled"
        case .networkError(let detail):
            return "Network error: \(detail)"
        case .httpError(let status, let url):
            return "HTTP \(status) for \(url)"
        case .invalidFeed(let reason):
            return "Invalid feed: \(reason)"
        case .invalidPayloadURL(let reason):
            return "Invalid payload URL: \(reason)"
        case .checksumMismatch(let expected, let actual):
            return "SHA-512 mismatch (expected \(expected), got \(actual))"
        case .runningAppNotClosed:
            return "Running Rubato.app did not close"
        case .extractionFailed(let detail):
            return "Extraction failed: \(detail)"
        case .appBundleNotFound:
            return "Rubato.app not found in archive"
        case .permissionDenied(let path):
            return "Permission denied for \(path)"
        case .installFailed(let detail):
            return "Install failed: \(detail)"
        case .launchFailed(let detail):
            return "Launch failed: \(detail)"
        }
    }
}

enum InstallerMode: Equatable {
    case gui
    case headlessInstall
    case checkFeed
    case parseFeedFile(String)
    case verifySha512(filePath: String, expectedBase64: String)
    case checkArch
}

struct InstallerConfig {
    var mode: InstallerMode = .gui
    var feedURLString: String = kDefaultFeedURLString
    var installDir: String = kDefaultInstallDir
    var noLaunch: Bool = false
    var simulateArch: String? = nil
    var langOverride: String? = nil
    var previewState: String? = nil
    var allowAdminPrompt: Bool = true

    var isDefaultInstallDir: Bool {
        URL(fileURLWithPath: installDir).standardizedFileURL.path == URL(fileURLWithPath: kDefaultInstallDir).standardizedFileURL.path
    }

    var destinationAppURL: URL {
        URL(fileURLWithPath: installDir, isDirectory: true)
            .standardizedFileURL
            .appendingPathComponent(kRubatoAppName, isDirectory: true)
    }

    static func parse(
        arguments: [String] = CommandLine.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> InstallerConfig {
        var cfg = InstallerConfig()

        if let envFeed = environment["RUBATO_INSTALLER_FEED_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines), !envFeed.isEmpty {
            cfg.feedURLString = envFeed
        }
        if let envDest = environment["RUBATO_INSTALLER_DEST_DIR"]?.trimmingCharacters(in: .whitespacesAndNewlines), !envDest.isEmpty {
            cfg.installDir = envDest
        }
        if let envNoLaunch = environment["RUBATO_INSTALLER_NO_LAUNCH"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           envNoLaunch == "1" || envNoLaunch == "true" || envNoLaunch == "yes" {
            cfg.noLaunch = true
        }
        if let envArch = environment["RUBATO_INSTALLER_SIMULATE_ARCH"]?.trimmingCharacters(in: .whitespacesAndNewlines), !envArch.isEmpty {
            cfg.simulateArch = envArch
        }
        if let envLang = environment["RUBATO_INSTALLER_LANG"]?.trimmingCharacters(in: .whitespacesAndNewlines), !envLang.isEmpty {
            cfg.langOverride = envLang
        }
        if let envPreview = environment["RUBATO_INSTALLER_PREVIEW_STATE"]?.trimmingCharacters(in: .whitespacesAndNewlines), !envPreview.isEmpty {
            cfg.previewState = envPreview
        }

        var i = 1
        while i < arguments.count {
            let arg = arguments[i]
            if arg == "--headless" || arg == "--self-test" {
                cfg.mode = .headlessInstall
                cfg.allowAdminPrompt = false
            } else if arg == "--check-feed" {
                cfg.mode = .checkFeed
            } else if arg == "--check-arch" {
                cfg.mode = .checkArch
            } else if arg == "--parse-feed", i + 1 < arguments.count {
                i += 1
                cfg.mode = .parseFeedFile(arguments[i])
            } else if arg == "--verify-sha512", i + 2 < arguments.count {
                let filePath = arguments[i + 1]
                let expected = arguments[i + 2]
                i += 2
                cfg.mode = .verifySha512(filePath: filePath, expectedBase64: expected)
            } else if arg == "--feed-url", i + 1 < arguments.count {
                i += 1
                cfg.feedURLString = arguments[i]
            } else if arg.hasPrefix("--feed-url=") {
                cfg.feedURLString = String(arg.dropFirst("--feed-url=".count))
            } else if arg == "--install-dir", i + 1 < arguments.count {
                i += 1
                cfg.installDir = arguments[i]
            } else if arg.hasPrefix("--install-dir=") {
                cfg.installDir = String(arg.dropFirst("--install-dir=".count))
            } else if arg == "--no-launch" {
                cfg.noLaunch = true
            } else if arg == "--simulate-arch", i + 1 < arguments.count {
                i += 1
                cfg.simulateArch = arguments[i]
            } else if arg.hasPrefix("--simulate-arch=") {
                cfg.simulateArch = String(arg.dropFirst("--simulate-arch=".count))
            } else if arg == "--lang", i + 1 < arguments.count {
                i += 1
                cfg.langOverride = arguments[i]
            } else if arg.hasPrefix("--lang=") {
                cfg.langOverride = String(arg.dropFirst("--lang=".count))
            } else if arg == "--preview-state", i + 1 < arguments.count {
                i += 1
                cfg.previewState = arguments[i]
            } else if arg.hasPrefix("--preview-state=") {
                cfg.previewState = String(arg.dropFirst("--preview-state=".count))
            }
            i += 1
        }

        return cfg
    }
}

// MARK: - Architecture Detection

enum HostArchitecture: String {
    case arm64
    case intel

    var isSupported: Bool {
        self == .arm64
    }
}

enum SystemArchitecture {
    private static func sysctlInt32(_ name: String) -> Int32? {
        var value: Int32 = 0
        var size = MemoryLayout<Int32>.size
        let rc = sysctlbyname(name, &value, &size, nil, 0)
        return rc == 0 ? value : nil
    }

    static func detect(override: String? = nil) -> HostArchitecture {
        if let raw = override?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !raw.isEmpty {
            if raw == "intel" || raw == "x86_64" || raw == "x64" {
                return .intel
            }
            if raw == "arm64" || raw == "apple-silicon" || raw == "aarch64" {
                return .arm64
            }
        }
        #if arch(arm64)
        return .arm64
        #else
        // Running x86_64 slice: distinguish Rosetta on Apple Silicon from genuine Intel hardware.
        if sysctlInt32("sysctl.proc_translated") == 1 || sysctlInt32("hw.optional.arm64") == 1 {
            return .arm64
        }
        return .intel
        #endif
    }
}

// MARK: - Feed Model & YAML Parser

struct ReleaseFileEntry: Equatable {
    var url: String
    var sha512: String?
    var size: Int64?
}

struct ReleaseFeed: Equatable {
    let version: String
    let path: String
    let sha512: String
    let size: Int64?
    let releaseDate: String?
    let files: [ReleaseFileEntry]
}

enum FeedParser {
    private static func unquote(_ value: String) -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.count >= 2 {
            if (trimmed.hasPrefix("'") && trimmed.hasSuffix("'")) ||
                (trimmed.hasPrefix("\"") && trimmed.hasSuffix("\"")) {
                return String(trimmed.dropFirst().dropLast())
            }
        }
        return trimmed
    }

    private static func splitKeyValue(_ line: String) -> (key: String, value: String)? {
        guard let colonIdx = line.firstIndex(of: ":") else { return nil }
        let key = line[..<colonIdx].trimmingCharacters(in: .whitespaces)
        guard !key.isEmpty else { return nil }
        let rest = line[line.index(after: colonIdx)...]
        return (key, unquote(String(rest)))
    }

    static func parseLatestMacYml(_ text: String) throws -> ReleaseFeed {
        var version: String?
        var topPath: String?
        var topSha512: String?
        var releaseDate: String?
        var files: [ReleaseFileEntry] = []

        var inFilesBlock = false
        var currentEntry: ReleaseFileEntry?

        func flushCurrentEntry() {
            if let entry = currentEntry, !entry.url.isEmpty {
                files.append(entry)
            }
            currentEntry = nil
        }

        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        for rawLine in normalized.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(rawLine)
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || trimmed.hasPrefix("#") {
                continue
            }

            let indentCount = line.prefix(while: { $0 == " " || $0 == "\t" }).count

            if indentCount == 0 {
                flushCurrentEntry()
                inFilesBlock = false
                guard let (key, value) = splitKeyValue(trimmed) else { continue }
                switch key {
                case "version":
                    version = value
                case "path":
                    topPath = value
                case "sha512":
                    topSha512 = value
                case "releaseDate":
                    releaseDate = value
                case "files":
                    inFilesBlock = true
                default:
                    break
                }
            } else if inFilesBlock {
                if trimmed.hasPrefix("- ") {
                    flushCurrentEntry()
                    let afterDash = String(trimmed.dropFirst(2)).trimmingCharacters(in: .whitespaces)
                    if let (key, value) = splitKeyValue(afterDash), key == "url" {
                        currentEntry = ReleaseFileEntry(url: value, sha512: nil, size: nil)
                    } else {
                        currentEntry = ReleaseFileEntry(url: "", sha512: nil, size: nil)
                    }
                } else if currentEntry != nil, let (key, value) = splitKeyValue(trimmed) {
                    switch key {
                    case "url":
                        currentEntry?.url = value
                    case "sha512":
                        currentEntry?.sha512 = value
                    case "size":
                        if let parsed = Int64(value) {
                            currentEntry?.size = parsed
                        }
                    default:
                        break
                    }
                }
            }
        }
        flushCurrentEntry()

        guard let resolvedVersion = version, !resolvedVersion.isEmpty else {
            throw InstallerError.invalidFeed("missing 'version' field")
        }

        let resolvedPath: String
        if let p = topPath, !p.isEmpty {
            resolvedPath = p
        } else if let zipEntry = files.first(where: { $0.url.lowercased().hasSuffix(".zip") }) {
            resolvedPath = zipEntry.url
        } else {
            throw InstallerError.invalidFeed("missing 'path' (.zip) field")
        }

        if !resolvedPath.lowercased().hasSuffix(".zip") {
            throw InstallerError.invalidFeed("expected .zip payload path, got '\(resolvedPath)'")
        }

        let matchedFile = files.first(where: { $0.url == resolvedPath })
        let resolvedSha512 = (topSha512?.isEmpty == false ? topSha512 : nil) ?? matchedFile?.sha512
        guard let finalSha512 = resolvedSha512, !finalSha512.isEmpty else {
            throw InstallerError.invalidFeed("missing 'sha512' field")
        }

        guard let decoded = Data(base64Encoded: finalSha512), decoded.count == 64 else {
            throw InstallerError.invalidFeed("invalid base64 sha512 length (must decode to 64 bytes)")
        }

        return ReleaseFeed(
            version: resolvedVersion,
            path: resolvedPath,
            sha512: finalSha512,
            size: matchedFile?.size,
            releaseDate: releaseDate,
            files: files
        )
    }
}

// MARK: - Redirect-Aware Payload URL Resolution

enum URLResolver {
    private static let blobAssetHosts: Set<String> = [
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
        "github-releases.githubusercontent.com"
    ]

    private static func isBlobAssetHost(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased() else { return false }
        if blobAssetHosts.contains(host) { return true }
        return host.hasSuffix(".blob.core.windows.net")
    }

    private static func isFeedMetadataFilename(_ name: String, originalFilename: String) -> Bool {
        let lower = name.lowercased()
        if lower == originalFilename.lowercased() && !lower.isEmpty {
            return true
        }
        return lower.hasSuffix(".yml") || lower.hasSuffix(".yaml")
    }

    /// Resolves `payloadPath` against the release-tag-pinned feed directory in `redirectChain`.
    /// GitHub Releases performs a two-hop redirect:
    ///   1. /releases/latest/download/latest-mac.yml -> /releases/download/vX.Y.Z/latest-mac.yml (tag-pinned directory)
    ///   2. /releases/download/vX.Y.Z/latest-mac.yml -> release-assets.githubusercontent.com/.../<uuid>?... (signed blob)
    /// Anchoring to hop 1 guarantees the payload comes from the exact same release tag as the feed
    /// without mistakenly appending a filename to an opaque per-asset CDN blob URL.
    static func resolvePayloadURL(
        feedURL: URL,
        redirectChain: [URL],
        payloadPath: String
    ) throws -> URL {
        let trimmedPath = payloadPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedPath.isEmpty else {
            throw InstallerError.invalidPayloadURL("empty payload path")
        }

        let requireHTTPS = feedURL.scheme?.lowercased() == "https"

        // Direct absolute URL in feed
        if trimmedPath.lowercased().hasPrefix("https://") || trimmedPath.lowercased().hasPrefix("http://") {
            guard let absURL = URL(string: trimmedPath) else {
                throw InstallerError.invalidPayloadURL("malformed URL '\(trimmedPath)'")
            }
            if requireHTTPS && absURL.scheme?.lowercased() != "https" {
                throw InstallerError.invalidPayloadURL("refusing non-HTTPS payload URL '\(trimmedPath)'")
            }
            return absURL
        }

        // Reject traversal or absolute filesystem-style paths
        if trimmedPath.hasPrefix("/") || trimmedPath.contains("\\") {
            throw InstallerError.invalidPayloadURL("unsafe relative path '\(trimmedPath)'")
        }
        let segments = trimmedPath.split(separator: "/").map(String.init)
        if segments.contains("..") || segments.contains(".") || segments.isEmpty {
            throw InstallerError.invalidPayloadURL("path traversal rejected in '\(trimmedPath)'")
        }

        let originalName = feedURL.lastPathComponent
        var anchor = feedURL
        for hop in redirectChain {
            if isBlobAssetHost(hop) {
                continue
            }
            if isFeedMetadataFilename(hop.lastPathComponent, originalFilename: originalName) {
                anchor = hop
            }
        }

        guard var components = URLComponents(url: anchor.deletingLastPathComponent(), resolvingAgainstBaseURL: true) else {
            throw InstallerError.invalidPayloadURL("could not construct base URL from '\(anchor.absoluteString)'")
        }
        components.query = nil
        components.fragment = nil

        guard let baseDirURL = components.url else {
            throw InstallerError.invalidPayloadURL("could not construct base directory URL")
        }

        var finalURL = baseDirURL
        for seg in segments {
            finalURL.appendPathComponent(seg, isDirectory: false)
        }

        if requireHTTPS && finalURL.scheme?.lowercased() != "https" {
            throw InstallerError.invalidPayloadURL("refusing HTTP downgrade to '\(finalURL.absoluteString)'")
        }
        return finalURL
    }
}

// MARK: - Feed Fetching (with Redirect Recording)

struct FetchedFeed {
    let feed: ReleaseFeed
    let initialURL: URL
    let redirectChain: [URL]
    let payloadURL: URL
}

final class FeedClient: NSObject, URLSessionTaskDelegate {
    private let lock = NSLock()
    private var recordedRedirects: [URL] = []

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        if let url = request.url {
            lock.lock()
            recordedRedirects.append(url)
            lock.unlock()
        }
        completionHandler(request)
    }

    func fetch(feedURL: URL) async throws -> FetchedFeed {
        lock.withLock {
            recordedRedirects = []
        }

        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        config.httpAdditionalHeaders = ["User-Agent": kInstallerUserAgent]

        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        var request = URLRequest(url: feedURL)
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.setValue(kInstallerUserAgent, forHTTPHeaderField: "User-Agent")

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let err as URLError where err.code == .cancelled {
            throw InstallerError.cancelled
        } catch {
            throw InstallerError.networkError(error.localizedDescription)
        }

        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw InstallerError.httpError(statusCode: http.statusCode, url: feedURL.absoluteString)
        }

        guard let text = String(data: data, encoding: .utf8) else {
            throw InstallerError.invalidFeed("feed response is not valid UTF-8")
        }

        let feed = try FeedParser.parseLatestMacYml(text)
        let redirects = lock.withLock { recordedRedirects }

        let payloadURL = try URLResolver.resolvePayloadURL(
            feedURL: feedURL,
            redirectChain: redirects,
            payloadPath: feed.path
        )

        return FetchedFeed(
            feed: feed,
            initialURL: feedURL,
            redirectChain: redirects,
            payloadURL: payloadURL
        )
    }
}

// MARK: - Streaming Downloader

final class StreamDownloader: NSObject, URLSessionDownloadDelegate {
    private let expectedSizeFallback: Int64
    private let destinationURL: URL
    private let onProgress: (Int64, Int64) -> Void

    private let lock = NSLock()
    private var continuation: CheckedContinuation<URL, Error>?
    private var downloadTask: URLSessionDownloadTask?
    private var session: URLSession?
    private var isCancelled = false

    init(
        expectedSizeFallback: Int64,
        destinationURL: URL,
        onProgress: @escaping (Int64, Int64) -> Void
    ) {
        self.expectedSizeFallback = expectedSizeFallback
        self.destinationURL = destinationURL
        self.onProgress = onProgress
        super.init()
    }

    func cancel() {
        lock.lock()
        isCancelled = true
        let task = downloadTask
        lock.unlock()
        task?.cancel()
    }

    func download(from url: URL) async throws -> URL {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 3600
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        config.httpAdditionalHeaders = ["User-Agent": kInstallerUserAgent]

        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        self.session = session

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<URL, Error>) in
                lock.lock()
                if isCancelled {
                    lock.unlock()
                    session.invalidateAndCancel()
                    cont.resume(throwing: InstallerError.cancelled)
                    return
                }
                self.continuation = cont
                var req = URLRequest(url: url)
                req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
                req.setValue(kInstallerUserAgent, forHTTPHeaderField: "User-Agent")
                let task = session.downloadTask(with: req)
                self.downloadTask = task
                lock.unlock()
                task.resume()
            }
        } onCancel: { [weak self] in
            self?.cancel()
        }
    }

    private func finish(_ result: Result<URL, Error>) {
        lock.lock()
        let cont = continuation
        continuation = nil
        let sess = session
        session = nil
        downloadTask = nil
        lock.unlock()

        sess?.finishTasksAndInvalidate()
        guard let cont = cont else { return }
        switch result {
        case .success(let url):
            cont.resume(returning: url)
        case .failure(let err):
            cont.resume(throwing: err)
        }
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        let total = totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : expectedSizeFallback
        onProgress(totalBytesWritten, total)
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        if let http = downloadTask.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            let urlStr = downloadTask.originalRequest?.url?.absoluteString ?? ""
            finish(.failure(InstallerError.httpError(statusCode: http.statusCode, url: urlStr)))
            return
        }

        let fm = FileManager.default
        do {
            if fm.fileExists(atPath: destinationURL.path) {
                try fm.removeItem(at: destinationURL)
            }
            try fm.moveItem(at: location, to: destinationURL)
            finish(.success(destinationURL))
        } catch {
            finish(.failure(InstallerError.installFailed("Failed to store downloaded archive: \(error.localizedDescription)")))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error = error else { return }
        if let urlErr = error as? URLError, urlErr.code == .cancelled {
            finish(.failure(InstallerError.cancelled))
            return
        }
        finish(.failure(InstallerError.networkError(error.localizedDescription)))
    }
}

// MARK: - SHA-512 Verification

enum IntegrityVerifier {
    static func sha512Base64(ofFileAt url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }

        var hasher = SHA512()
        let chunkSize = 1024 * 1024 // 1 MB streaming buffer
        while true {
            let chunk: Data
            if let data = try handle.read(upToCount: chunkSize) {
                chunk = data
            } else {
                break
            }
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        let digest = hasher.finalize()
        return Data(digest).base64EncodedString()
    }

    static func verify(fileAt url: URL, expectedBase64: String) throws {
        let actual = try sha512Base64(ofFileAt: url)
        let expected = expectedBase64.trimmingCharacters(in: .whitespacesAndNewlines)
        guard actual == expected else {
            throw InstallerError.checksumMismatch(expected: expected, actual: actual)
        }
    }
}

// MARK: - Running App Management

enum RunningAppManager {
    static func findRunningRubato(for destinationAppURL: URL, isDefaultInstallDir: Bool) -> [NSRunningApplication] {
        let targetPath = destinationAppURL.standardizedFileURL.path
        var matches: [NSRunningApplication] = []
        var seenPids = Set<pid_t>()

        if isDefaultInstallDir {
            for app in NSRunningApplication.runningApplications(withBundleIdentifier: kRubatoBundleIdentifier) {
                if !app.isTerminated && seenPids.insert(app.processIdentifier).inserted {
                    matches.append(app)
                }
            }
        }

        for app in NSWorkspace.shared.runningApplications {
            guard !app.isTerminated else { continue }
            if let bundlePath = app.bundleURL?.standardizedFileURL.path, bundlePath == targetPath {
                if seenPids.insert(app.processIdentifier).inserted {
                    matches.append(app)
                }
            }
        }
        return matches
    }

    static func terminateGracefully(_ apps: [NSRunningApplication], timeoutSeconds: TimeInterval = 10.0) async throws {
        if apps.isEmpty { return }
        for app in apps {
            app.terminate()
        }
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            if apps.allSatisfy({ $0.isTerminated }) {
                return
            }
            try await Task.sleep(nanoseconds: 150_000_000)
        }
        // Force terminate stragglers after graceful window expires
        for app in apps where !app.isTerminated {
            app.forceTerminate()
        }
        let forceDeadline = Date().addingTimeInterval(3.0)
        while Date() < forceDeadline {
            if apps.allSatisfy({ $0.isTerminated }) {
                return
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        if !apps.allSatisfy({ $0.isTerminated }) {
            throw InstallerError.runningAppNotClosed
        }
    }
}

// MARK: - Subprocess Helper & Extraction / Installation

enum ProcessRunner {
    struct Output {
        let exitCode: Int32
        let stdout: String
        let stderr: String
    }

    private final class DataBox: @unchecked Sendable {
        var data = Data()
    }

    static func run(_ executablePath: String, arguments: [String]) throws -> Output {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: executablePath)
        proc.arguments = arguments
        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe
        try proc.run()

        try? outPipe.fileHandleForWriting.close()
        try? errPipe.fileHandleForWriting.close()

        let group = DispatchGroup()
        let outBox = DataBox()
        let errBox = DataBox()

        group.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            outBox.data = outPipe.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }

        group.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            errBox.data = errPipe.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }

        proc.waitUntilExit()
        group.wait()
        return Output(
            exitCode: proc.terminationStatus,
            stdout: String(data: outBox.data, encoding: .utf8) ?? "",
            stderr: String(data: errBox.data, encoding: .utf8) ?? ""
        )
    }
}

enum AppInstaller {
    static func extractZip(_ zipURL: URL, to extractDir: URL) throws -> URL {
        let fm = FileManager.default
        try fm.createDirectory(at: extractDir, withIntermediateDirectories: true)

        // Use /usr/bin/ditto -xk to preserve macOS code signatures, symlinks, xattrs, and permissions.
        let res = try ProcessRunner.run("/usr/bin/ditto", arguments: ["-xk", zipURL.path, extractDir.path])
        guard res.exitCode == 0 else {
            let detail = res.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
            throw InstallerError.extractionFailed(detail.isEmpty ? "ditto exited with code \(res.exitCode)" : detail)
        }

        let directApp = extractDir.appendingPathComponent(kRubatoAppName, isDirectory: true)
        if fm.fileExists(atPath: directApp.appendingPathComponent("Contents/Info.plist").path) {
            return directApp
        }

        let contents = (try? fm.contentsOfDirectory(at: extractDir, includingPropertiesForKeys: nil)) ?? []
        if let found = contents.first(where: {
            $0.pathExtension.lowercased() == "app" &&
            fm.fileExists(atPath: $0.appendingPathComponent("Contents/Info.plist").path)
        }) {
            return found
        }

        throw InstallerError.appBundleNotFound
    }

    static func clearQuarantine(at url: URL) {
        _ = try? ProcessRunner.run("/usr/bin/xattr", arguments: ["-dr", "com.apple.quarantine", url.path])
    }

    private static func shellSingleQuote(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private static func canWriteDestination(installDir: URL, destApp: URL) -> Bool {
        let fm = FileManager.default
        guard fm.isWritableFile(atPath: installDir.path) else {
            return false
        }
        if fm.fileExists(atPath: destApp.path) && !fm.isWritableFile(atPath: destApp.path) {
            return false
        }
        return true
    }

    static func installAppBundle(
        from extractedAppURL: URL,
        into installDir: URL,
        allowAdminPrompt: Bool
    ) throws -> URL {
        let fm = FileManager.default
        if !fm.fileExists(atPath: installDir.path) {
            try fm.createDirectory(at: installDir, withIntermediateDirectories: true)
        }

        clearQuarantine(at: extractedAppURL)

        let destAppURL = installDir.appendingPathComponent(kRubatoAppName, isDirectory: true)
        let uuid = UUID().uuidString
        let stagingURL = installDir.appendingPathComponent(".\(kRubatoAppName).installing-\(uuid)", isDirectory: true)
        let backupURL = installDir.appendingPathComponent(".\(kRubatoAppName).backup-\(uuid)", isDirectory: true)

        if canWriteDestination(installDir: installDir, destApp: destAppURL) {
            do {
                // Stage onto the same directory/volume first so final swap is atomic rename(2).
                do {
                    try fm.moveItem(at: extractedAppURL, to: stagingURL)
                } catch {
                    // Cross-volume fallback via ditto to preserve signatures & symlinks.
                    let res = try ProcessRunner.run("/usr/bin/ditto", arguments: [extractedAppURL.path, stagingURL.path])
                    guard res.exitCode == 0 else {
                        throw InstallerError.installFailed(res.stderr.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                }
                clearQuarantine(at: stagingURL)

                var backedUp = false
                if fm.fileExists(atPath: destAppURL.path) {
                    try fm.moveItem(at: destAppURL, to: backupURL)
                    backedUp = true
                }

                do {
                    try fm.moveItem(at: stagingURL, to: destAppURL)
                } catch {
                    if backedUp {
                        try? fm.moveItem(at: backupURL, to: destAppURL)
                    }
                    try? fm.removeItem(at: stagingURL)
                    throw error
                }

                if backedUp {
                    try? fm.removeItem(at: backupURL)
                }
                return destAppURL
            } catch let err as InstallerError {
                throw err
            } catch {
                try? fm.removeItem(at: stagingURL)
                throw InstallerError.installFailed(error.localizedDescription)
            }
        }

        // Non-writable destination (e.g. standard user installing to /Applications)
        guard allowAdminPrompt else {
            throw InstallerError.permissionDenied(installDir.path)
        }

        try installWithAdministratorPrivileges(
            extractedAppURL: extractedAppURL,
            stagingURL: stagingURL,
            backupURL: backupURL,
            destAppURL: destAppURL
        )
        return destAppURL
    }

    private static func installWithAdministratorPrivileges(
        extractedAppURL: URL,
        stagingURL: URL,
        backupURL: URL,
        destAppURL: URL
    ) throws {
        let src = shellSingleQuote(extractedAppURL.path)
        let stage = shellSingleQuote(stagingURL.path)
        let backup = shellSingleQuote(backupURL.path)
        let dest = shellSingleQuote(destAppURL.path)

        let shellScript = """
        set -e
        /usr/bin/ditto \(src) \(stage)
        /usr/bin/xattr -dr com.apple.quarantine \(stage) >/dev/null 2>&1 || true
        if [ -e \(dest) ]; then
          /bin/mv \(dest) \(backup)
          if ! /bin/mv \(stage) \(dest); then
            /bin/mv \(backup) \(dest) || true
            /bin/rm -rf \(stage) || true
            exit 1
          fi
          /bin/rm -rf \(backup)
        else
          /bin/mv \(stage) \(dest)
        fi
        """

        let escapedForAppleScript = shellScript
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let appleScriptSource = "do shell script \"\(escapedForAppleScript)\" with administrator privileges"

        guard let script = NSAppleScript(source: appleScriptSource) else {
            throw InstallerError.permissionDenied(destAppURL.deletingLastPathComponent().path)
        }
        var errDict: NSDictionary?
        script.executeAndReturnError(&errDict)
        if let errDict = errDict {
            let errNum = (errDict[NSAppleScript.errorNumber] as? Int) ?? 0
            if errNum == -128 {
                throw InstallerError.cancelled
            }
            let msg = (errDict[NSAppleScript.errorMessage] as? String) ?? "Administrator authorization failed"
            throw InstallerError.installFailed(msg)
        }
    }

    static func launchApp(at appURL: URL) async throws {
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        do {
            _ = try await NSWorkspace.shared.openApplication(at: appURL, configuration: config)
        } catch {
            throw InstallerError.launchFailed(error.localizedDescription)
        }
    }
}

// MARK: - End-to-End Orchestrator

enum InstallerStage: Equatable {
    case checking
    case downloading(version: String, written: Int64, total: Int64)
    case verifying(version: String)
    case closingRunningApp(version: String)
    case installing(version: String)
    case launching(version: String)
    case completed(version: String, installedPath: String)
}

struct InstallResult {
    let version: String
    let payloadURL: URL
    let installedAppURL: URL
    let launched: Bool
}

final class InstallerEngine {
    private let config: InstallerConfig
    private let lock = NSLock()
    private var activeDownloader: StreamDownloader?
    private var cancelled = false

    init(config: InstallerConfig) {
        self.config = config
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let dl = activeDownloader
        lock.unlock()
        dl?.cancel()
    }

    private func checkCancelled() throws {
        lock.lock()
        let isCancelled = cancelled
        lock.unlock()
        if isCancelled || Task.isCancelled {
            throw InstallerError.cancelled
        }
    }

    func run(
        onStage: @escaping (InstallerStage) -> Void,
        confirmQuitRunningApp: @escaping () async -> Bool
    ) async throws -> InstallResult {
        lock.withLock {
            cancelled = false
        }

        let arch = SystemArchitecture.detect(override: config.simulateArch)
        guard arch.isSupported else {
            throw InstallerError.unsupportedArchitecture(arch.rawValue)
        }

        guard let feedURL = URL(string: config.feedURLString) else {
            throw InstallerError.invalidPayloadURL("malformed feed URL '\(config.feedURLString)'")
        }

        // 1. Fetch & parse latest-mac.yml
        onStage(.checking)
        try checkCancelled()
        let feedClient = FeedClient()
        let fetched = try await feedClient.fetch(feedURL: feedURL)
        let feed = fetched.feed
        try checkCancelled()

        // Prepare isolated temporary workspace
        let tempWorkspace = FileManager.default.temporaryDirectory
            .appendingPathComponent("rubato-installer-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempWorkspace, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: tempWorkspace)
        }

        // 2. Stream-download payload zip
        let zipDest = tempWorkspace.appendingPathComponent("payload.zip")
        let expectedSize = feed.size ?? -1
        onStage(.downloading(version: feed.version, written: 0, total: expectedSize))

        let downloader = StreamDownloader(
            expectedSizeFallback: expectedSize,
            destinationURL: zipDest,
            onProgress: { written, total in
                onStage(.downloading(version: feed.version, written: written, total: total))
            }
        )
        lock.withLock {
            activeDownloader = downloader
        }
        defer {
            lock.withLock {
                activeDownloader = nil
            }
        }

        let downloadedZip = try await downloader.download(from: fetched.payloadURL)
        try checkCancelled()

        // 3. Verify SHA-512 strictly before extraction
        onStage(.verifying(version: feed.version))
        try IntegrityVerifier.verify(fileAt: downloadedZip, expectedBase64: feed.sha512)
        try checkCancelled()

        // 4. If Rubato.app is running at destination, prompt / gracefully quit
        let running = RunningAppManager.findRunningRubato(
            for: config.destinationAppURL,
            isDefaultInstallDir: config.isDefaultInstallDir
        )
        if !running.isEmpty {
            let allowed = await confirmQuitRunningApp()
            if !allowed {
                throw InstallerError.cancelled
            }
            onStage(.closingRunningApp(version: feed.version))
            try await RunningAppManager.terminateGracefully(running)
        }
        try checkCancelled()

        // 5. Extract with ditto and atomically install
        onStage(.installing(version: feed.version))
        let extractDir = tempWorkspace.appendingPathComponent("extracted", isDirectory: true)
        let extractedApp = try AppInstaller.extractZip(downloadedZip, to: extractDir)
        let installDirURL = URL(fileURLWithPath: config.installDir, isDirectory: true).standardizedFileURL
        let installedApp = try AppInstaller.installAppBundle(
            from: extractedApp,
            into: installDirURL,
            allowAdminPrompt: config.allowAdminPrompt
        )

        // 6. Launch Rubato unless --no-launch
        var launched = false
        if !config.noLaunch {
            onStage(.launching(version: feed.version))
            try await AppInstaller.launchApp(at: installedApp)
            launched = true
        }

        onStage(.completed(version: feed.version, installedPath: installedApp.path))
        return InstallResult(
            version: feed.version,
            payloadURL: fetched.payloadURL,
            installedAppURL: installedApp,
            launched: launched
        )
    }
}
