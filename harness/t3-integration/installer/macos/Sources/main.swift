import AppKit
import Foundation

private func printJSON(_ object: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
       let str = String(data: data, encoding: .utf8) {
        print(str)
        fflush(stdout)
    }
}

private func runHeadlessMode(config: InstallerConfig, l10n: L10n) -> Int32 {
    let semaphore = DispatchSemaphore(value: 0)
    var exitCode: Int32 = 0

    Task {
        defer { semaphore.signal() }
        switch config.mode {
        case .checkArch:
            let arch = SystemArchitecture.detect(override: config.simulateArch)
            printJSON([
                "architecture": arch.rawValue,
                "supported": arch.isSupported,
                "title": arch.isSupported ? l10n.appHeading : l10n.intelUnsupportedTitle,
                "message": arch.isSupported ? l10n.subtitle : l10n.intelUnsupportedMessage,
            ])
            exitCode = arch.isSupported ? 0 : 3

        case .parseFeedFile(let filePath):
            do {
                let text = try String(contentsOfFile: filePath, encoding: .utf8)
                let feed = try FeedParser.parseLatestMacYml(text)
                var obj: [String: Any] = [
                    "version": feed.version,
                    "path": feed.path,
                    "sha512": feed.sha512,
                    "filesCount": feed.files.count,
                ]
                if let size = feed.size { obj["size"] = size }
                if let date = feed.releaseDate { obj["releaseDate"] = date }
                printJSON(obj)
                exitCode = 0
            } catch {
                fputs("ERROR: \(error.localizedDescription)\n", stderr)
                exitCode = 1
            }

        case .verifySha512(let filePath, let expected):
            do {
                let url = URL(fileURLWithPath: filePath)
                try IntegrityVerifier.verify(fileAt: url, expectedBase64: expected)
                printJSON(["ok": true, "file": filePath])
                exitCode = 0
            } catch InstallerError.checksumMismatch(let exp, let actual) {
                printJSON(["ok": false, "expected": exp, "actual": actual])
                exitCode = 2
            } catch {
                fputs("ERROR: \(error.localizedDescription)\n", stderr)
                exitCode = 1
            }

        case .checkFeed:
            do {
                guard let feedURL = URL(string: config.feedURLString) else {
                    throw InstallerError.invalidPayloadURL("malformed feed URL '\(config.feedURLString)'")
                }
                let client = FeedClient()
                let fetched = try await client.fetch(feedURL: feedURL)
                var obj: [String: Any] = [
                    "version": fetched.feed.version,
                    "path": fetched.feed.path,
                    "sha512": fetched.feed.sha512,
                    "payloadUrl": fetched.payloadURL.absoluteString,
                    "redirectChain": fetched.redirectChain.map(\.absoluteString),
                ]
                if let size = fetched.feed.size { obj["size"] = size }
                printJSON(obj)
                exitCode = 0
            } catch {
                fputs("ERROR: \(error.localizedDescription)\n", stderr)
                exitCode = 1
            }

        case .headlessInstall:
            do {
                let engine = InstallerEngine(config: config)
                var lastReportedPct = -1
                let result = try await engine.run(
                    onStage: { stage in
                        switch stage {
                        case .checking:
                            printJSON(["stage": "checking"])
                        case .downloading(let version, let written, let total):
                            let pct = total > 0 ? Int((Double(written) / Double(total) * 100.0).rounded()) : -1
                            if pct != lastReportedPct && (pct == 0 || pct == 100 || pct - lastReportedPct >= 25 || total <= 0) {
                                lastReportedPct = pct
                                printJSON(["stage": "downloading", "version": version, "written": written, "total": total])
                            }
                        case .verifying(let version):
                            printJSON(["stage": "verifying", "version": version])
                        case .closingRunningApp(let version):
                            printJSON(["stage": "closing", "version": version])
                        case .installing(let version):
                            printJSON(["stage": "installing", "version": version])
                        case .launching(let version):
                            printJSON(["stage": "launching", "version": version])
                        case .completed(let version, let path):
                            printJSON(["stage": "completed", "version": version, "installedPath": path])
                        }
                    },
                    confirmQuitRunningApp: {
                        return true
                    }
                )
                printJSON([
                    "ok": true,
                    "version": result.version,
                    "payloadUrl": result.payloadURL.absoluteString,
                    "installedAppPath": result.installedAppURL.path,
                    "launched": result.launched,
                ])
                exitCode = 0
            } catch InstallerError.unsupportedArchitecture(let arch) {
                printJSON([
                    "ok": false,
                    "error": "unsupportedArchitecture",
                    "architecture": arch,
                    "title": l10n.intelUnsupportedTitle,
                    "message": l10n.intelUnsupportedMessage,
                ])
                exitCode = 3
            } catch InstallerError.checksumMismatch(let expected, let actual) {
                printJSON([
                    "ok": false,
                    "error": "checksumMismatch",
                    "expected": expected,
                    "actual": actual,
                ])
                exitCode = 2
            } catch {
                fputs("ERROR: \(error.localizedDescription)\n", stderr)
                exitCode = 1
            }

        case .gui:
            exitCode = 0
        }
    }

    semaphore.wait()
    return exitCode
}

let config = InstallerConfig.parse()
let lang = InstallerLanguage.resolve(cliOverride: config.langOverride)
let l10n = L10n(lang: lang)

if config.mode != .gui {
    exit(runHeadlessMode(config: config, l10n: l10n))
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = InstallerAppDelegate(config: config, l10n: l10n)
    app.delegate = delegate
    withExtendedLifetime(delegate) {
        app.run()
    }
}
