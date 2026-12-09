import AppKit
import Foundation

// Rubato's look for the installer window (rubato/DESIGN.md): the app itself leads (icon and name),
// one status line says what is happening, a thin accent bar shows progress, numbers sit under it in
// tabular figures. Colours are the Ocean theme roles (overlay/packages/shared/src/rubatoThemes.ts,
// converted to sRGB) on an opaque canvas, light and dark. Danger colour appears only on failure.
// The Windows installer (installer/windows/src/win/main.cpp) draws the same layout.

private enum Palette {
    static let canvas = dynamic(light: 0xF5F7F8, dark: 0x17212B)
    static let text = dynamic(light: 0x241523, dark: 0xFFFAFF)
    static let muted = dynamic(light: 0x746C75, dark: 0x8D8F97)
    static let accent = dynamic(light: 0x0A6F75, dark: 0x5BD0D6)
    static let onAccent = dynamic(light: 0xFFFAFF, dark: 0x241523)
    static let track = dynamic(light: 0xE4ECF2, dark: 0x293F52)
    static let danger = dynamic(light: 0xC10007, dark: 0xFF6467)

    private static func dynamic(light: UInt32, dark: UInt32) -> NSColor {
        NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            let rgb = isDark ? dark : light
            return NSColor(
                srgbRed: CGFloat((rgb >> 16) & 0xFF) / 255,
                green: CGFloat((rgb >> 8) & 0xFF) / 255,
                blue: CGFloat(rgb & 0xFF) / 255,
                alpha: 1
            )
        }
    }
}

private enum Metrics {
    static let windowSize = NSSize(width: 420, height: 304)
    static let icon: CGFloat = 72
    static let contentWidth: CGFloat = 300
    static let messageWidth: CGFloat = 340
    static let margin: CGFloat = 20
}

/// Opaque Ocean canvas under everything.
private final class CanvasView: NSView {
    override var isOpaque: Bool { true }
    override var mouseDownCanMoveWindow: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        Palette.canvas.setFill()
        dirtyRect.fill()
    }
}

/// A 4pt capsule track with an accent fill. `fraction == nil` slides a short segment (work with
/// no measurable progress); determinate changes ease toward the new value instead of jumping.
private final class ProgressTrack: NSView {
    var fraction: Double? = nil {
        didSet { updateTimer() }
    }
    private var shown: Double = 0
    private var phase: Double = 0
    private var timer: Timer?

    override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: 4) }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        updateTimer()
    }

    override var isHidden: Bool {
        didSet { updateTimer() }
    }

    private func updateTimer() {
        let animating = window != nil && !isHidden && (fraction == nil || abs((fraction ?? 0) - shown) > 0.0005)
        if animating, timer == nil {
            let t = Timer(timeInterval: 1.0 / 60.0, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
            RunLoop.main.add(t, forMode: .common)
            timer = t
        } else if !animating {
            timer?.invalidate()
            timer = nil
        }
        needsDisplay = true
    }

    @objc private func tick() {
        if let target = fraction {
            shown += (target - shown) * 0.18
            if abs(target - shown) < 0.0005 { shown = target }
        } else {
            phase = (phase + 1.0 / 90.0).truncatingRemainder(dividingBy: 1)  // 1.5 s per sweep
        }
        updateTimer()
    }

    /// Jump straight to a value (used when a state is applied without history, e.g. previews).
    func set(_ value: Double?) {
        fraction = value
        if let value { shown = value }
        updateTimer()
    }

    override func draw(_ dirtyRect: NSRect) {
        let r = bounds.height / 2
        Palette.track.setFill()
        NSBezierPath(roundedRect: bounds, xRadius: r, yRadius: r).fill()
        Palette.accent.setFill()
        let fill: NSRect
        if fraction == nil {
            let width = bounds.width * 0.28
            let eased = 0.5 - cos(phase * .pi) / 2  // ease in and out across the track
            fill = NSRect(x: -width + (bounds.width + width) * eased, y: 0, width: width, height: bounds.height)
                .intersection(bounds)
        } else {
            fill = NSRect(x: 0, y: 0, width: bounds.width * CGFloat(min(1, max(0, shown))), height: bounds.height)
        }
        if fill.width > 0 {
            NSBezierPath(roundedRect: fill, xRadius: min(r, fill.width / 2), yRadius: r).fill()
        }
    }
}

@MainActor
final class InstallerWindowController: NSWindowController, NSWindowDelegate {
    private let config: InstallerConfig
    private let l10n: L10n
    private var engine: InstallerEngine?
    private var installTask: Task<Void, Never>?
    private var installedAppURL: URL?
    private var isRunningInstall = false
    /// True while the app bundle is being replaced or launched: closing or quitting then could leave
    /// /Applications without Rubato and skip temp cleanup, so both are refused (Windows does the same).
    private(set) var blocksQuit = false {
        didSet { window?.standardWindowButton(.closeButton)?.isEnabled = !blocksQuit }
    }

    private let iconView = NSImageView()
    private let titleLabel = NSTextField(labelWithString: "Rubato")
    private let statusLabel = NSTextField(labelWithString: "")
    private let progress = ProgressTrack()
    private let detailLabel = NSTextField(wrappingLabelWithString: "")
    private let primaryButton = NSButton(title: "", target: nil, action: nil)
    private let secondaryButton = NSButton(title: "", target: nil, action: nil)

    init(config: InstallerConfig, l10n: L10n) {
        self.config = config
        self.l10n = l10n

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: Metrics.windowSize),
            styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = l10n.windowTitle
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        window.isReleasedWhenClosed = false
        window.backgroundColor = Palette.canvas
        // For screenshots of both looks: RUBATO_INSTALLER_APPEARANCE=light|dark.
        switch ProcessInfo.processInfo.environment["RUBATO_INSTALLER_APPEARANCE"]?.lowercased() {
        case "dark": window.appearance = NSAppearance(named: .darkAqua)
        case "light": window.appearance = NSAppearance(named: .aqua)
        default: break
        }
        window.center()

        super.init(window: window)
        window.delegate = self
        buildUI()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func buildUI() {
        guard let window = self.window else { return }
        let canvas = CanvasView(frame: NSRect(origin: .zero, size: Metrics.windowSize))
        window.contentView = canvas

        iconView.image = NSApp.applicationIconImage ?? NSImage(named: NSImage.applicationIconName)
        iconView.imageScaling = .scaleProportionallyUpOrDown

        titleLabel.font = .systemFont(ofSize: 20, weight: .semibold)
        titleLabel.textColor = Palette.text
        titleLabel.alignment = .center

        statusLabel.font = .systemFont(ofSize: 13)
        statusLabel.textColor = Palette.text
        statusLabel.alignment = .center
        statusLabel.lineBreakMode = .byTruncatingMiddle

        detailLabel.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        detailLabel.textColor = Palette.muted
        detailLabel.alignment = .center
        detailLabel.maximumNumberOfLines = 4
        detailLabel.preferredMaxLayoutWidth = Metrics.messageWidth

        for button in [secondaryButton, primaryButton] {
            button.bezelStyle = .rounded
            button.controlSize = .large
            button.target = self
        }
        secondaryButton.action = #selector(handleSecondaryAction)
        primaryButton.action = #selector(handlePrimaryAction)
        primaryButton.keyEquivalent = "\r"
        primaryButton.bezelColor = Palette.accent

        let stack = NSStackView(views: [iconView, titleLabel, statusLabel, progress, detailLabel])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 0
        stack.setCustomSpacing(14, after: iconView)
        stack.setCustomSpacing(4, after: titleLabel)
        stack.setCustomSpacing(20, after: statusLabel)
        stack.setCustomSpacing(10, after: progress)
        stack.detachesHiddenViews = true

        let buttons = NSStackView(views: [secondaryButton, primaryButton])
        buttons.orientation = .horizontal
        buttons.spacing = 10
        buttons.detachesHiddenViews = true

        for view in [stack, buttons] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            canvas.addSubview(view)
        }
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: canvas.topAnchor, constant: 40),
            stack.centerXAnchor.constraint(equalTo: canvas.centerXAnchor),
            iconView.widthAnchor.constraint(equalToConstant: Metrics.icon),
            iconView.heightAnchor.constraint(equalToConstant: Metrics.icon),
            statusLabel.widthAnchor.constraint(lessThanOrEqualToConstant: Metrics.messageWidth),
            progress.widthAnchor.constraint(equalToConstant: Metrics.contentWidth),
            progress.heightAnchor.constraint(equalToConstant: 4),
            detailLabel.widthAnchor.constraint(lessThanOrEqualToConstant: Metrics.messageWidth),
            buttons.trailingAnchor.constraint(equalTo: canvas.trailingAnchor, constant: -Metrics.margin),
            buttons.bottomAnchor.constraint(equalTo: canvas.bottomAnchor, constant: -Metrics.margin),
        ])
    }

    // MARK: - Presentation

    private enum Tone { case normal, failure }

    private func show(status: String, tone: Tone = .normal, progress value: Double?? = .none, detail: String = "",
                      detailIsMessage: Bool = false) {
        statusLabel.stringValue = status
        statusLabel.textColor = tone == .failure ? Palette.danger : Palette.text
        statusLabel.font = .systemFont(ofSize: 13, weight: tone == .failure ? .semibold : .regular)
        switch value {
        case .none:
            progress.isHidden = true
        case .some(let fraction):
            progress.isHidden = false
            progress.fraction = fraction
        }
        detailLabel.stringValue = detail
        detailLabel.isHidden = detail.isEmpty && progress.isHidden  // keeps the numbers line under a bar
        detailLabel.textColor = detailIsMessage ? Palette.text : Palette.muted
        detailLabel.font = detailIsMessage ? .systemFont(ofSize: 12) : .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    }

    private func setButtons(secondary: String?, primary: String?) {
        secondaryButton.isHidden = secondary == nil
        secondaryButton.title = secondary ?? ""
        secondaryButton.isEnabled = true
        primaryButton.isHidden = primary == nil
        if let primary {
            primaryButton.attributedTitle = NSAttributedString(string: primary, attributes: [
                .foregroundColor: Palette.onAccent,
                .font: NSFont.systemFont(ofSize: NSFont.systemFontSize(for: .large), weight: .medium),
            ])
        }
    }

    func startFlow() {
        if let preview = config.previewState?.lowercased(), !preview.isEmpty {
            applyPreviewState(preview)
            return
        }
        let arch = SystemArchitecture.detect(override: config.simulateArch)
        if !arch.isSupported {
            showIntelUnsupportedState()
            return
        }
        beginInstallation()
    }

    private func applyPreviewState(_ state: String) {
        isRunningInstall = state != "error" && state != "completed" && state != "done" && state != "intel"
        if isRunningInstall { setButtons(secondary: l10n.cancelButton, primary: nil) }
        switch state {
        case "downloading":
            applyStage(.downloading(version: "0.1.43", written: 129_394_278, total: 370_646_402))
            progress.set(129_394_278.0 / 370_646_402.0)
        case "verifying":
            applyStage(.verifying(version: "0.1.43"))
        case "installing":
            applyStage(.installing(version: "0.1.43"))
        case "completed", "done":
            showCompleted(InstallResult(
                version: "0.1.43",
                payloadURL: URL(string: kDefaultFeedURLString)!,
                installedAppURL: config.destinationAppURL,
                launched: false
            ), autoQuit: false)
        case "error":
            showError(InstallerError.checksumMismatch(expected: "abc", actual: "def"))
        case "intel":
            showIntelUnsupportedState()
        default:
            applyStage(.checking)
        }
    }

    private func showIntelUnsupportedState() {
        isRunningInstall = false
        show(status: l10n.intelUnsupportedTitle, tone: .failure, detail: l10n.intelUnsupportedMessage, detailIsMessage: true)
        setButtons(secondary: nil, primary: l10n.okButton)
    }

    private func beginInstallation() {
        installTask?.cancel()
        installedAppURL = nil
        isRunningInstall = true
        progress.set(nil)
        applyStage(.checking)
        setButtons(secondary: l10n.cancelButton, primary: nil)

        let engine = InstallerEngine(config: config)
        self.engine = engine

        installTask = Task { [weak self] in
            guard let self = self else { return }
            do {
                let result = try await engine.run(
                    onStage: { [weak self] stage in
                        Task { @MainActor [weak self] in
                            self?.applyStage(stage)
                        }
                    },
                    confirmQuitRunningApp: { [weak self] in
                        await MainActor.run {
                            self?.promptQuitRunningRubato() ?? false
                        }
                    }
                )
                self.showCompleted(result, autoQuit: true)
            } catch {
                self.showError(error)
            }
        }
    }

    private func applyStage(_ stage: InstallerStage) {
        guard isRunningInstall else { return }  // a late stage update must not repaint a final state
        switch stage {
        case .installing, .launching: blocksQuit = true
        default: blocksQuit = false
        }
        switch stage {
        case .checking:
            show(status: l10n.checkingLatest, progress: .some(nil))
        case .downloading(let version, let written, let total):
            let fraction: Double? = total > 0 ? min(1, max(0, Double(written) / Double(total))) : nil
            show(status: l10n.downloading(version: version), progress: .some(fraction),
                 detail: l10n.downloadProgress(written: written, total: total))
        case .verifying:
            show(status: l10n.verifyingDownload, progress: .some(nil))
        case .closingRunningApp:
            show(status: l10n.quittingRunningApp, progress: .some(nil))
        case .installing:
            show(status: l10n.installingApp, progress: .some(nil))
            secondaryButton.isEnabled = false  // replacing the app bundle is not interruptible
        case .launching:
            show(status: l10n.launchingApp, progress: .some(1))
            secondaryButton.isEnabled = false
        case .completed:
            break
        }
    }

    private func showCompleted(_ result: InstallResult, autoQuit: Bool) {
        isRunningInstall = false
        blocksQuit = false
        installedAppURL = result.installedAppURL
        progress.set(1)
        show(status: l10n.installedTitle(version: result.version), progress: .some(1),
             detail: result.launched ? l10n.installedDetail : l10n.installedDetailNoLaunch)
        if result.launched {
            setButtons(secondary: nil, primary: nil)
        } else {
            setButtons(secondary: l10n.closeButton, primary: l10n.openRubatoButton)
        }
        if result.launched && autoQuit {
            Task {
                try? await Task.sleep(nanoseconds: 1_800_000_000)
                NSApp.terminate(nil)
            }
        }
    }

    private func showError(_ error: Error) {
        isRunningInstall = false
        blocksQuit = false
        if let err = error as? InstallerError, case .unsupportedArchitecture = err {
            showIntelUnsupportedState()
            return
        }
        if let err = error as? InstallerError, case .cancelled = err {
            NSApp.terminate(nil)
            return
        }
        show(status: l10n.errorTitle, tone: .failure, detail: l10n.describe(error), detailIsMessage: true)
        setButtons(secondary: l10n.closeButton, primary: l10n.retryButton)
    }

    private func promptQuitRunningRubato() -> Bool {
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = l10n.runningAppPromptTitle
        alert.informativeText = l10n.runningAppPromptMessage
        alert.addButton(withTitle: l10n.quitAndInstallButton)
        alert.addButton(withTitle: l10n.cancelButton)
        guard let window = self.window else { return alert.runModal() == .alertFirstButtonReturn }
        alert.window.appearance = window.appearance
        return alert.runModal() == .alertFirstButtonReturn
    }

    @objc private func handleSecondaryAction() {
        if isRunningInstall {
            secondaryButton.isEnabled = false
            engine?.cancel()
            installTask?.cancel()
        } else {
            NSApp.terminate(nil)
        }
    }

    @objc private func handlePrimaryAction() {
        if !SystemArchitecture.detect(override: config.simulateArch).isSupported {
            NSApp.terminate(nil)
            return
        }
        if let appURL = installedAppURL {
            Task {
                try? await AppInstaller.launchApp(at: appURL)
                NSApp.terminate(nil)
            }
            return
        }
        beginInstallation()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        !blocksQuit
    }

    func windowWillClose(_ notification: Notification) {
        engine?.cancel()
        installTask?.cancel()
    }
}

@MainActor
final class InstallerAppDelegate: NSObject, NSApplicationDelegate {
    private let config: InstallerConfig
    private let l10n: L10n
    private var controller: InstallerWindowController?

    init(config: InstallerConfig, l10n: L10n) {
        self.config = config
        self.l10n = l10n
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        let vc = InstallerWindowController(config: config, l10n: l10n)
        self.controller = vc
        vc.showWindow(nil)
        vc.window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        vc.startFlow()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        controller?.blocksQuit == true ? .terminateCancel : .terminateNow
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)

        let appMenu = NSMenu()
        let quitTitle = l10n.lang == .ko ? "Rubato 설치 종료" : "Quit Install Rubato"
        appMenu.addItem(withTitle: quitTitle, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        NSApp.mainMenu = mainMenu
    }
}
