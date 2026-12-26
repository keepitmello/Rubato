import AVFoundation
import CoreMedia
import Foundation
import Speech

// MARK: - Thread-safe NDJSON stdout writer

final class JsonLineWriter: @unchecked Sendable {
    private let lock = NSLock()

    func emit(_ object: [String: Any]) {
        lock.lock()
        defer { lock.unlock() }
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object, options: []),
              var line = String(data: data, encoding: .utf8) else {
            return
        }
        line.append("\n")
        if let bytes = line.data(using: .utf8) {
            FileHandle.standardOutput.write(bytes)
        }
    }
}

let writer = JsonLineWriter()

final class ResultBox<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) { self.value = value }
}

func logStderr(_ message: String) {
    if let data = "[rubato-macos-stt] \(message)\n".data(using: .utf8) {
        FileHandle.standardError.write(data)
    }
}

func authorizationStatusName(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch status {
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .authorized: return "authorized"
    @unknown default: return "unknown"
    }
}

// MARK: - CLI arguments

struct CliOptions {
    var mode: String = "stream" // "version" | "probe" | "stream"
    var localeId: String = Locale.current.identifier
    var sampleRate: Double = 16000
    var backend: String = "auto" // "auto" | "speech-analyzer" | "sfspeech"
    var listLocales: Bool = false
}

func parseArgs() -> CliOptions {
    var opts = CliOptions()
    let args = CommandLine.arguments
    var idx = 1
    while idx < args.count {
        let arg = args[idx]
        switch arg {
        case "--version", "-v":
            opts.mode = "version"
        case "--probe":
            opts.mode = "probe"
        case "--stream":
            opts.mode = "stream"
        case "--locale":
            if idx + 1 < args.count {
                idx += 1
                opts.localeId = args[idx]
            }
        case "--sample-rate":
            if idx + 1 < args.count {
                idx += 1
                if let rate = Double(args[idx]), rate >= 8000, rate <= 96000 {
                    opts.sampleRate = rate
                }
            }
        case "--backend":
            if idx + 1 < args.count {
                idx += 1
                opts.backend = args[idx].lowercased()
            }
        case "--list-locales":
            opts.listLocales = true
        default:
            break
        }
        idx += 1
    }
    return opts
}

// MARK: - PCM buffer conversion

func makeInt16MonoFormat(sampleRate: Double) -> AVAudioFormat? {
    AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true)
}

func makePcmBuffer(from data: Data, format: AVAudioFormat) -> AVAudioPCMBuffer? {
    let bytesPerFrame = Int(format.streamDescription.pointee.mBytesPerFrame)
    guard bytesPerFrame > 0 else { return nil }
    let frameCount = data.count / bytesPerFrame
    guard frameCount > 0 else { return nil }
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frameCount)) else {
        return nil
    }
    buffer.frameLength = AVAudioFrameCount(frameCount)
    guard let channelData = buffer.int16ChannelData else { return nil }
    data.withUnsafeBytes { rawBuf in
        if let src = rawBuf.baseAddress {
            memcpy(channelData[0], src, frameCount * bytesPerFrame)
        }
    }
    return buffer
}

func convertPcmBuffer(_ input: AVAudioPCMBuffer, to targetFormat: AVAudioFormat, converter: inout AVAudioConverter?) -> AVAudioPCMBuffer? {
    if input.format.isEqual(targetFormat) {
        return input
    }
    if converter == nil || !converter!.inputFormat.isEqual(input.format) || !converter!.outputFormat.isEqual(targetFormat) {
        converter = AVAudioConverter(from: input.format, to: targetFormat)
    }
    guard let conv = converter else { return nil }
    let ratio = targetFormat.sampleRate / input.format.sampleRate
    let outCapacity = max(AVAudioFrameCount(ceil(Double(input.frameLength) * ratio)) + 16, 64)
    guard let output = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
        return nil
    }
    var provided = false
    var convError: NSError?
    let status = conv.convert(to: output, error: &convError) { _, outStatus in
        if provided {
            outStatus.pointee = .noDataNow
            return nil
        }
        provided = true
        outStatus.pointee = .haveData
        return input
    }
    if status == .error || convError != nil || output.frameLength == 0 {
        return nil
    }
    return output
}

// MARK: - Stdin NDJSON command parsing

enum StreamCommand {
    case audio(Data)
    case hints([String])
    case commit
    case finish
}

func parseCommand(line: String) -> StreamCommand? {
    guard let data = line.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let type = obj["type"] as? String else {
        return nil
    }
    switch type {
    case "audio":
        guard let b64 = obj["pcm"] as? String,
              let pcm = Data(base64Encoded: b64),
              !pcm.isEmpty else {
            return nil
        }
        return .audio(pcm)
    case "hints":
        let terms = (obj["terms"] as? [String]) ?? []
        return .hints(terms)
    case "commit":
        return .commit
    case "finish":
        return .finish
    default:
        return nil
    }
}

// MARK: - Backend 1: Official macOS 26+ SpeechAnalyzer / SpeechTranscriber

#if MACOS_SPEECH_ANALYZER
@available(macOS 26.0, *)
struct SpeechAnalyzerProbe {
    let available: Bool
    let localeId: String
    let installedLocales: [String]
    let reason: String?
}

@available(macOS 26.0, *)
func isSpeechAnalyzerLocaleInstalled(_ supported: Locale, transcriber: SpeechTranscriber) async -> (Bool, [String]) {
    let installed = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }.sorted()
    let targetId = supported.identifier(.bcp47)
    if installed.contains(where: { $0.caseInsensitiveCompare(targetId) == .orderedSame }) {
        return (true, installed)
    }
    let status = await AssetInventory.status(forModules: [transcriber])
    return (status == .installed, installed)
}

@available(macOS 26.0, *)
func probeSpeechAnalyzer(requestedLocaleId: String) async -> SpeechAnalyzerProbe {
    guard SpeechTranscriber.isAvailable else {
        return SpeechAnalyzerProbe(available: false, localeId: requestedLocaleId, installedLocales: [], reason: "SpeechTranscriber is unavailable on this Mac")
    }
    let requested = Locale(identifier: requestedLocaleId)
    guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: requested) else {
        let installed = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }.sorted()
        return SpeechAnalyzerProbe(available: false, localeId: requestedLocaleId, installedLocales: installed, reason: "SpeechTranscriber does not support locale \(requestedLocaleId)")
    }
    let transcriber = SpeechTranscriber(
        locale: supported,
        transcriptionOptions: [],
        reportingOptions: [.volatileResults, .fastResults],
        attributeOptions: []
    )
    let (isInstalled, installed) = await isSpeechAnalyzerLocaleInstalled(supported, transcriber: transcriber)
    guard isInstalled else {
        return SpeechAnalyzerProbe(
            available: false,
            localeId: supported.identifier(.bcp47),
            installedLocales: installed,
            reason: "On-device SpeechAnalyzer asset for \(supported.identifier(.bcp47)) is not installed"
        )
    }
    return SpeechAnalyzerProbe(available: true, localeId: supported.identifier(.bcp47), installedLocales: installed, reason: nil)
}

@available(macOS 26.0, *)
actor SpeechAnalyzerSegmentState {
    var lastInterim: String = ""
    var commitReason: String = "engine"

    func setCommitReason(_ reason: String) {
        commitReason = reason
    }

    func consumeFinalReason() -> String {
        lastInterim = ""
        return commitReason
    }

    func updateInterim(_ text: String) -> Bool {
        guard text != lastInterim else { return false }
        lastInterim = text
        return true
    }

    func takeTrailingInterim() -> String {
        let trailing = lastInterim
        lastInterim = ""
        return trailing
    }
}

@available(macOS 26.0, *)
final class SpeechAnalyzerSegment: @unchecked Sendable {
    let id: Int
    let transcriber: SpeechTranscriber
    let analyzer: SpeechAnalyzer
    let inputBuilder: AsyncStream<AnalyzerInput>.Continuation
    let resultsTask: Task<Void, Never>
    let state: SpeechAnalyzerSegmentState
    var hasAudio: Bool = false

    init(id: Int, locale: Locale, targetFormat: AVAudioFormat) async throws {
        self.id = id
        let transcriber = SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults],
            attributeOptions: []
        )
        let options = SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .processLifetime)
        let analyzer = SpeechAnalyzer(modules: [transcriber], options: options)
        try await analyzer.prepareToAnalyze(in: targetFormat)
        let (inputSequence, inputBuilder) = AsyncStream<AnalyzerInput>.makeStream()
        try await analyzer.start(inputSequence: inputSequence)

        self.transcriber = transcriber
        self.analyzer = analyzer
        self.inputBuilder = inputBuilder
        let state = SpeechAnalyzerSegmentState()
        self.state = state

        let segId = id
        self.resultsTask = Task {
            do {
                for try await result in transcriber.results {
                    let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if result.isFinal {
                        let reason = await state.consumeFinalReason()
                        if !text.isEmpty {
                            writer.emit([
                                "type": "final",
                                "text": text,
                                "segmentId": segId,
                                "reason": reason,
                            ])
                        }
                    } else if !text.isEmpty {
                        if await state.updateInterim(text) {
                            writer.emit([
                                "type": "interim",
                                "text": text,
                                "segmentId": segId,
                            ])
                        }
                    }
                }
            } catch {
                if !Task.isCancelled {
                    logStderr("SpeechAnalyzer segment \(segId) error: \(error.localizedDescription)")
                }
            }
        }
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        hasAudio = true
        inputBuilder.yield(AnalyzerInput(buffer: buffer))
    }

    func finish(reason: String) async {
        if !hasAudio {
            inputBuilder.finish()
            await analyzer.cancelAndFinishNow()
            resultsTask.cancel()
            _ = await resultsTask.result
            return
        }
        await state.setCommitReason(reason)
        inputBuilder.finish()
        do {
            try await analyzer.finalizeAndFinishThroughEndOfInput()
        } catch {
            await analyzer.cancelAndFinishNow()
        }
        _ = await resultsTask.result
        let trailing = await state.takeTrailingInterim()
        if !trailing.isEmpty {
            writer.emit([
                "type": "final",
                "text": trailing,
                "segmentId": id,
                "reason": reason,
            ])
        }
    }
}

@available(macOS 26.0, *)
func runSpeechAnalyzerStream(localeId: String, sampleRate: Double) async -> Int32 {
    let requested = Locale(identifier: localeId)
    guard SpeechTranscriber.isAvailable,
          let supported = await SpeechTranscriber.supportedLocale(equivalentTo: requested) else {
        writer.emit([
            "type": "error",
            "code": "unsupported-locale",
            "message": "SpeechAnalyzer does not support locale \(localeId)",
            "fatal": true,
        ])
        return 1
    }
    let probeTranscriber = SpeechTranscriber(
        locale: supported,
        transcriptionOptions: [],
        reportingOptions: [.volatileResults, .fastResults],
        attributeOptions: []
    )
    let (isInstalled, _) = await isSpeechAnalyzerLocaleInstalled(supported, transcriber: probeTranscriber)
    guard isInstalled else {
        writer.emit([
            "type": "error",
            "code": "on-device-unavailable",
            "message": "On-device SpeechAnalyzer asset for \(supported.identifier(.bcp47)) is not installed",
            "fatal": true,
        ])
        return 1
    }
    guard let inputFormat = makeInt16MonoFormat(sampleRate: sampleRate) else {
        writer.emit(["type": "error", "code": "invalid-arguments", "message": "Invalid audio sample rate", "fatal": true])
        return 1
    }

    let targetFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [probeTranscriber], considering: inputFormat) ?? inputFormat

    var nextSegmentId = 1
    var activeSegment: SpeechAnalyzerSegment? = nil
    do {
        // Pre-warm the first segment so modelRetention (.processLifetime) loads the model before audio arrives.
        activeSegment = try await SpeechAnalyzerSegment(id: nextSegmentId, locale: supported, targetFormat: targetFormat)
        nextSegmentId += 1
    } catch {
        writer.emit(["type": "error", "code": "prepare-failed", "message": error.localizedDescription, "fatal": true])
        return 1
    }

    let resolvedLocale = supported.identifier(.bcp47)
    writer.emit([
        "type": "ready",
        "backend": "speech-analyzer",
        "locale": resolvedLocale,
        "onDevice": true,
    ])

    var converter: AVAudioConverter? = nil

    let commandStream = AsyncStream<StreamCommand> { continuation in
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine(strippingNewline: true) {
                if let cmd = parseCommand(line: line) {
                    continuation.yield(cmd)
                    if case .finish = cmd {
                        break
                    }
                }
            }
            continuation.finish()
        }
    }

    for await cmd in commandStream {
        switch cmd {
        case .audio(let pcm):
            guard let inBuf = makePcmBuffer(from: pcm, format: inputFormat),
                  let outBuf = convertPcmBuffer(inBuf, to: targetFormat, converter: &converter) else {
                continue
            }
            if activeSegment == nil {
                do {
                    activeSegment = try await SpeechAnalyzerSegment(id: nextSegmentId, locale: supported, targetFormat: targetFormat)
                    nextSegmentId += 1
                } catch {
                    writer.emit(["type": "error", "code": "prepare-failed", "message": error.localizedDescription, "fatal": true])
                    return 1
                }
            }
            activeSegment?.append(outBuf)
        case .hints:
            // SpeechAnalyzer contextual biasing uses SFSpeechLanguageModel; ignored for lightweight live calls.
            break
        case .commit:
            if let seg = activeSegment, seg.hasAudio {
                await seg.finish(reason: "commit")
                activeSegment = nil
            }
        case .finish:
            break
        }
    }

    if let seg = activeSegment {
        await seg.finish(reason: "finish")
        activeSegment = nil
    }
    writer.emit(["type": "done"])
    return 0
}
#endif

// MARK: - Backend 2: Official SFSpeechRecognizer (on-device, macOS 13.5+)

func resolveSFSpeechRecognizer(localeId: String) -> (SFSpeechRecognizer?, String) {
    let requested = Locale(identifier: localeId)
    if let direct = SFSpeechRecognizer(locale: requested), direct.supportsOnDeviceRecognition {
        return (direct, direct.locale.identifier.replacingOccurrences(of: "_", with: "-"))
    }
    let langCode = requested.language.languageCode?.identifier.lowercased() ?? localeId.split(separator: "-").first.map(String.init)?.lowercased() ?? ""
    if !langCode.isEmpty {
        for candidate in SFSpeechRecognizer.supportedLocales() {
            if candidate.language.languageCode?.identifier.lowercased() == langCode,
               let rec = SFSpeechRecognizer(locale: candidate),
               rec.supportsOnDeviceRecognition {
                return (rec, rec.locale.identifier.replacingOccurrences(of: "_", with: "-"))
            }
        }
    }
    return (nil, localeId)
}

func installedSFSpeechOnDeviceLocales() -> [String] {
    SFSpeechRecognizer.supportedLocales()
        .compactMap { locale -> String? in
            guard let rec = SFSpeechRecognizer(locale: locale), rec.supportsOnDeviceRecognition else { return nil }
            return locale.identifier.replacingOccurrences(of: "_", with: "-")
        }
        .sorted()
}

final class SFSpeechSegment: @unchecked Sendable {
    let id: Int
    let request: SFSpeechAudioBufferRecognitionRequest
    var task: SFSpeechRecognitionTask?
    var lastText: String = ""
    var hasAudio: Bool = false
    var finalized: Bool = false
    var commitReason: String = "engine"
    private let doneSemaphore = DispatchSemaphore(value: 0)
    private let lock = NSLock()

    init(id: Int, hints: [String]) {
        self.id = id
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = true
        if #available(macOS 13.0, *) {
            req.addsPunctuation = true
        }
        if !hints.isEmpty {
            req.contextualStrings = hints
        }
        self.request = req
    }

    func markHasAudio() {
        lock.lock()
        hasAudio = true
        lock.unlock()
    }

    func start(with recognizer: SFSpeechRecognizer, onFinal: @escaping (Int, String, String) -> Void, onInterim: @escaping (Int, String) -> Void, onError: @escaping (Int, Error) -> Void) {
        self.task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self = self else { return }
            self.lock.lock()
            if self.finalized {
                self.lock.unlock()
                return
            }
            if let res = result {
                let text = res.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty && text != self.lastText {
                    self.lastText = text
                    if !res.isFinal {
                        self.lock.unlock()
                        onInterim(self.id, text)
                        return
                    }
                }
                if res.isFinal {
                    let finalText = text.isEmpty ? self.lastText : text
                    let reason = self.commitReason
                    self.finalized = true
                    self.lock.unlock()
                    if !finalText.isEmpty {
                        onFinal(self.id, finalText, reason)
                    }
                    self.doneSemaphore.signal()
                    return
                }
            }
            if let err = error {
                let fallbackText = self.lastText
                let reason = self.commitReason
                self.finalized = true
                self.lock.unlock()
                if !fallbackText.isEmpty {
                    onFinal(self.id, fallbackText, reason)
                } else {
                    onError(self.id, err)
                }
                self.doneSemaphore.signal()
                return
            }
            self.lock.unlock()
        }
    }

    func finishAndWait(reason: String, timeoutSec: Double = 3.0) {
        lock.lock()
        let audioSent = hasAudio
        let alreadyFinal = finalized
        commitReason = reason
        lock.unlock()

        if !audioSent {
            task?.cancel()
            lock.lock()
            finalized = true
            lock.unlock()
            return
        }
        if alreadyFinal {
            return
        }
        request.endAudio()
        let waited = doneSemaphore.wait(timeout: .now() + timeoutSec)
        if waited == .timedOut {
            lock.lock()
            let shouldEmit = !finalized
            let fallbackText = lastText
            finalized = true
            lock.unlock()
            task?.cancel()
            if shouldEmit && !fallbackText.isEmpty {
                writer.emit([
                    "type": "final",
                    "text": fallbackText,
                    "segmentId": id,
                    "reason": reason,
                ])
            }
        }
    }
}

func isBenignSFSpeechError(_ error: Error) -> Bool {
    let nsErr = error as NSError
    // Common SFSpeechRecognizer silence / cancellation codes (e.g. kAFAssistantErrorDomain 203, 216, 1110).
    let benignCodes: Set<Int> = [203, 209, 216, 1101, 1107, 1110]
    if benignCodes.contains(nsErr.code) {
        return true
    }
    let desc = nsErr.localizedDescription.lowercased()
    return desc.contains("no speech") || desc.contains("canceled") || desc.contains("cancelled")
}

func runSFSpeechStream(localeId: String, sampleRate: Double) -> Int32 {
    let authStatus = SFSpeechRecognizer.authorizationStatus()
    if authStatus == .denied || authStatus == .restricted {
        writer.emit([
            "type": "error",
            "code": "not-authorized",
            "message": "Speech recognition authorization is \(authorizationStatusName(authStatus))",
            "fatal": true,
        ])
        return 1
    }
    let (maybeRecognizer, resolvedLocale) = resolveSFSpeechRecognizer(localeId: localeId)
    guard let recognizer = maybeRecognizer else {
        writer.emit([
            "type": "error",
            "code": "on-device-unavailable",
            "message": "On-device SFSpeechRecognizer is unavailable for locale \(localeId)",
            "fatal": true,
        ])
        return 1
    }
    guard let inputFormat = makeInt16MonoFormat(sampleRate: sampleRate) else {
        writer.emit(["type": "error", "code": "invalid-arguments", "message": "Invalid audio sample rate", "fatal": true])
        return 1
    }

    writer.emit([
        "type": "ready",
        "backend": "sfspeech",
        "locale": resolvedLocale,
        "onDevice": true,
    ])

    var nextSegmentId = 1
    var currentHints: [String] = []
    var activeSegment: SFSpeechSegment? = nil
    var finished = false

    func ensureSegment() -> SFSpeechSegment {
        if let seg = activeSegment, !seg.finalized {
            return seg
        }
        let seg = SFSpeechSegment(id: nextSegmentId, hints: currentHints)
        nextSegmentId += 1
        seg.start(
            with: recognizer,
            onFinal: { id, text, reason in
                writer.emit([
                    "type": "final",
                    "text": text,
                    "segmentId": id,
                    "reason": reason,
                ])
            },
            onInterim: { id, text in
                writer.emit([
                    "type": "interim",
                    "text": text,
                    "segmentId": id,
                ])
            },
            onError: { _, err in
                if !isBenignSFSpeechError(err) {
                    logStderr("SFSpeechRecognizer segment error: \(err.localizedDescription)")
                }
            }
        )
        activeSegment = seg
        return seg
    }

    DispatchQueue.global(qos: .userInitiated).async {
        while let line = readLine(strippingNewline: true) {
            guard let cmd = parseCommand(line: line) else { continue }
            switch cmd {
            case .hints(let terms):
                currentHints = terms
            case .audio(let pcm):
                guard let buf = makePcmBuffer(from: pcm, format: inputFormat) else { continue }
                let seg = ensureSegment()
                seg.markHasAudio()
                seg.request.append(buf)
            case .commit:
                if let seg = activeSegment {
                    seg.finishAndWait(reason: "commit")
                    activeSegment = nil
                }
            case .finish:
                if let seg = activeSegment {
                    seg.finishAndWait(reason: "finish")
                    activeSegment = nil
                }
                finished = true
                return
            }
        }
        if let seg = activeSegment {
            seg.finishAndWait(reason: "finish")
            activeSegment = nil
        }
        finished = true
    }

    while !finished {
        RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02))
    }
    writer.emit(["type": "done"])
    return 0
}

// MARK: - Probe & Entrypoint

func runProbe(opts: CliOptions) async -> Int32 {
    let auth = SFSpeechRecognizer.authorizationStatus()
    let authName = authorizationStatusName(auth)
    #if MACOS_SPEECH_ANALYZER
    let compiledSpeechAnalyzer = true
    #else
    let compiledSpeechAnalyzer = false
    #endif

    if auth == .denied || auth == .restricted {
        writer.emit([
            "available": false,
            "backend": NSNull(),
            "compiledSpeechAnalyzer": compiledSpeechAnalyzer,
            "locale": opts.localeId,
            "installedLocales": [],
            "authorizationStatus": authName,
            "reason": "Speech recognition authorization is \(authName)",
        ])
        return 0
    }

    #if MACOS_SPEECH_ANALYZER
    if opts.backend != "sfspeech" {
        if #available(macOS 26.0, *) {
            let sa = await probeSpeechAnalyzer(requestedLocaleId: opts.localeId)
            if sa.available {
                writer.emit([
                    "available": true,
                    "backend": "speech-analyzer",
                    "compiledSpeechAnalyzer": true,
                    "locale": sa.localeId,
                    "installedLocales": sa.installedLocales,
                    "authorizationStatus": authName,
                    "reason": NSNull(),
                ])
                return 0
            }
            if opts.backend == "speech-analyzer" {
                writer.emit([
                    "available": false,
                    "backend": NSNull(),
                    "compiledSpeechAnalyzer": true,
                    "locale": sa.localeId,
                    "installedLocales": sa.installedLocales,
                    "authorizationStatus": authName,
                    "reason": sa.reason ?? "SpeechAnalyzer unavailable",
                ])
                return 0
            }
        } else if opts.backend == "speech-analyzer" {
            writer.emit([
                "available": false,
                "backend": NSNull(),
                "compiledSpeechAnalyzer": true,
                "locale": opts.localeId,
                "installedLocales": [],
                "authorizationStatus": authName,
                "reason": "SpeechAnalyzer requires macOS 26.0 or newer",
            ])
            return 0
        }
    }
    #else
    if opts.backend == "speech-analyzer" {
        let (fallbackRec, fallbackLocale) = resolveSFSpeechRecognizer(localeId: opts.localeId)
        writer.emit([
            "available": false,
            "backend": NSNull(),
            "compiledSpeechAnalyzer": false,
            "locale": opts.localeId,
            "installedLocales": opts.listLocales ? installedSFSpeechOnDeviceLocales() : (fallbackRec != nil ? [fallbackLocale] : []),
            "authorizationStatus": authName,
            "reason": "This helper binary was compiled without the macOS 26 SDK; rebuild with Xcode 26 / CLT 26 for SpeechAnalyzer",
        ])
        return 0
    }
    #endif

    let (rec, resolvedLocale) = resolveSFSpeechRecognizer(localeId: opts.localeId)
    let installed = opts.listLocales
        ? installedSFSpeechOnDeviceLocales()
        : (rec != nil ? [resolvedLocale] : [])
    if rec != nil {
        writer.emit([
            "available": true,
            "backend": "sfspeech",
            "compiledSpeechAnalyzer": compiledSpeechAnalyzer,
            "locale": resolvedLocale,
            "installedLocales": installed,
            "authorizationStatus": authName,
            "reason": NSNull(),
        ])
    } else {
        writer.emit([
            "available": false,
            "backend": NSNull(),
            "compiledSpeechAnalyzer": compiledSpeechAnalyzer,
            "locale": opts.localeId,
            "installedLocales": installed,
            "authorizationStatus": authName,
            "reason": "On-device speech recognition is unavailable for locale \(opts.localeId)",
        ])
    }
    return 0
}

let opts = parseArgs()

switch opts.mode {
case "version":
    #if MACOS_SPEECH_ANALYZER
    print("rubato-macos-stt 1.0.0 (speech-analyzer=yes, sfspeech=yes)")
    #else
    print("rubato-macos-stt 1.0.0 (speech-analyzer=no, sfspeech=yes)")
    #endif
    exit(0)

case "probe":
    let semaphore = DispatchSemaphore(value: 0)
    let exitBox = ResultBox<Int32>(0)
    Task {
        exitBox.value = await runProbe(opts: opts)
        semaphore.signal()
    }
    semaphore.wait()
    exit(exitBox.value)

default:
    #if MACOS_SPEECH_ANALYZER
    if opts.backend != "sfspeech" {
        if #available(macOS 26.0, *) {
            let semaphore = DispatchSemaphore(value: 0)
            let availableBox = ResultBox<Bool>(false)
            Task {
                let probe = await probeSpeechAnalyzer(requestedLocaleId: opts.localeId)
                availableBox.value = probe.available
                semaphore.signal()
            }
            semaphore.wait()
            if availableBox.value || opts.backend == "speech-analyzer" {
                let runSem = DispatchSemaphore(value: 0)
                let exitBox = ResultBox<Int32>(0)
                Task {
                    exitBox.value = await runSpeechAnalyzerStream(localeId: opts.localeId, sampleRate: opts.sampleRate)
                    runSem.signal()
                }
                runSem.wait()
                exit(exitBox.value)
            }
        } else if opts.backend == "speech-analyzer" {
            writer.emit([
                "type": "error",
                "code": "on-device-unavailable",
                "message": "SpeechAnalyzer requires macOS 26.0 or newer",
                "fatal": true,
            ])
            exit(1)
        }
    }
    #else
    if opts.backend == "speech-analyzer" {
        writer.emit([
            "type": "error",
            "code": "on-device-unavailable",
            "message": "This helper binary was compiled without the macOS 26 SDK; rebuild with Xcode 26 / CLT 26 for SpeechAnalyzer",
            "fatal": true,
        ])
        exit(1)
    }
    #endif
    exit(runSFSpeechStream(localeId: opts.localeId, sampleRate: opts.sampleRate))
}
