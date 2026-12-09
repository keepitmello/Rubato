import Foundation

enum InstallerLanguage: String {
    case ko
    case en

    static func resolve(cliOverride: String? = nil, environment: [String: String] = ProcessInfo.processInfo.environment) -> InstallerLanguage {
        let raw = cliOverride ?? environment["RUBATO_INSTALLER_LANG"]
        if let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !raw.isEmpty {
            if raw.hasPrefix("ko") { return .ko }
            if raw.hasPrefix("en") { return .en }
        }
        if let preferred = Locale.preferredLanguages.first?.lowercased(), preferred.hasPrefix("ko") {
            return .ko
        }
        return .en
    }
}

struct L10n {
    let lang: InstallerLanguage

    var windowTitle: String {
        lang == .ko ? "Rubato 설치" : "Install Rubato"
    }

    var appHeading: String {
        lang == .ko ? "Rubato 설치" : "Install Rubato"
    }

    var subtitle: String {
        lang == .ko ? "항상 최신 버전의 Rubato를 설치합니다" : "Always installs the latest version of Rubato"
    }

    var stepCheck: String { lang == .ko ? "확인" : "Check" }
    var stepDownload: String { lang == .ko ? "다운로드" : "Download" }
    var stepVerify: String { lang == .ko ? "검증" : "Verify" }
    var stepInstall: String { lang == .ko ? "설치" : "Install" }

    var checkingLatest: String {
        lang == .ko ? "최신 버전을 확인하는 중…" : "Checking for the latest version…"
    }


    func downloading(version: String) -> String {
        lang == .ko ? "Rubato \(version) 다운로드하는 중…" : "Downloading Rubato \(version)…"
    }

    /// "123.4 / 353.5 MB · 34%", the same line the Windows installer shows.
    func downloadProgress(written: Int64, total: Int64) -> String {
        let writtenMB = Double(written) / 1_048_576.0
        if total > 0 {
            let totalMB = Double(total) / 1_048_576.0
            let pct = min(100, max(0, Int(Double(written) / Double(total) * 100.0)))
            return String(format: "%.1f / %.1f MB · %d%%", writtenMB, totalMB, pct)
        }
        return String(format: "%.1f MB", writtenMB)
    }

    var verifyingDownload: String {
        lang == .ko ? "파일을 검사하는 중…" : "Verifying the download…"
    }


    var quittingRunningApp: String {
        lang == .ko ? "실행 중인 Rubato를 종료하는 중…" : "Closing running Rubato…"
    }

    var installingApp: String {
        lang == .ko ? "Rubato를 설치하는 중…" : "Installing Rubato…"
    }


    var launchingApp: String {
        lang == .ko ? "설치가 끝났습니다. Rubato를 여는 중…" : "Installed. Opening Rubato…"
    }

    func installedTitle(version: String) -> String {
        lang == .ko ? "Rubato \(version) 설치가 끝났습니다" : "Rubato \(version) is installed"
    }

    var installedDetail: String {
        lang == .ko ? "잠시 후 Rubato가 자동으로 열립니다." : "Rubato is opening now."
    }

    var installedDetailNoLaunch: String {
        lang == .ko ? "응용 프로그램 폴더에 설치했습니다." : "Rubato is in your Applications folder."
    }

    var cancelButton: String { lang == .ko ? "취소하기" : "Cancel" }
    var closeButton: String { lang == .ko ? "닫기" : "Close" }
    var retryButton: String { lang == .ko ? "다시 시도하기" : "Try Again" }
    var openRubatoButton: String { lang == .ko ? "Rubato 열기" : "Open Rubato" }
    var okButton: String { lang == .ko ? "확인" : "OK" }

    var intelUnsupportedTitle: String {
        lang == .ko ? "Apple Silicon Mac이 필요합니다" : "Apple Silicon Mac Required"
    }

    var intelUnsupportedMessage: String {
        if lang == .ko {
            return "Rubato는 Apple Silicon(M1 이상) Mac에서 실행됩니다. Intel Mac에서는 아직 실행할 수 없습니다."
        }
        return "Rubato runs on Macs with Apple Silicon (M1 or later). Intel Macs are not supported yet."
    }

    var runningAppPromptTitle: String {
        lang == .ko ? "Rubato가 실행 중입니다" : "Rubato Is Currently Running"
    }

    var runningAppPromptMessage: String {
        if lang == .ko {
            return "최신 버전으로 바꾸려면 실행 중인 Rubato를 종료해야 합니다. 설치가 끝나면 다시 열립니다. 지금 종료하고 설치할까요?"
        }
        return "Rubato must be closed before installing the latest version. Quit Rubato now and continue installing?"
    }

    var quitAndInstallButton: String {
        lang == .ko ? "종료하고 설치하기" : "Quit & Install"
    }

    var errorTitle: String {
        lang == .ko ? "설치할 수 없습니다" : "Rubato can't be installed"
    }

    var cancelledMessage: String {
        lang == .ko ? "설치가 취소되었습니다." : "Installation was cancelled."
    }

    func describe(_ error: Error) -> String {
        guard let err = error as? InstallerError else {
            return error.localizedDescription
        }
        switch err {
        case .unsupportedArchitecture:
            return intelUnsupportedMessage
        case .cancelled:
            return cancelledMessage
        case .networkError(let detail):
            return lang == .ko
                ? "GitHub에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요. (\(detail))"
                : "Can't reach GitHub. Check your internet connection and try again. (\(detail))"
        case .httpError(let status, _):
            return lang == .ko
                ? "다운로드 서버가 응답하지 않습니다 (HTTP \(status)). 몇 분 뒤 다시 시도하세요."
                : "The download server answered with an error (HTTP \(status)). Try again in a few minutes."
        case .invalidFeed(let reason):
            return lang == .ko
                ? "최신 버전 정보를 읽을 수 없습니다: \(reason)"
                : "Could not read latest release metadata: \(reason)"
        case .invalidPayloadURL(let reason):
            return lang == .ko
                ? "다운로드 주소가 올바르지 않습니다: \(reason)"
                : "Invalid download URL: \(reason)"
        case .checksumMismatch:
            return lang == .ko
                ? "다운로드한 파일이 무결성 검사를 통과하지 못합니다. 파일은 지웠으니 다시 시도하세요."
                : "The download didn't pass the integrity check and was deleted. Try again."
        case .runningAppNotClosed:
            return lang == .ko
                ? "실행 중인 Rubato를 종료할 수 없습니다. 직접 종료한 뒤 다시 시도하세요."
                : "Rubato didn't quit. Quit it yourself, then try again."
        case .extractionFailed(let detail):
            return lang == .ko
                ? "압축을 풀 수 없습니다: \(detail)"
                : "Failed to extract the application archive: \(detail)"
        case .appBundleNotFound:
            return lang == .ko
                ? "다운로드한 패키지에서 Rubato.app을 찾을 수 없습니다."
                : "Could not locate Rubato.app inside the downloaded archive."
        case .permissionDenied(let path):
            return lang == .ko
                ? "\(path) 경로에 설치할 권한이 없습니다."
                : "Insufficient permissions to install into \(path)."
        case .installFailed(let detail):
            return lang == .ko
                ? "Rubato를 설치할 수 없습니다: \(detail)"
                : "Failed to install Rubato.app: \(detail)"
        case .launchFailed(let detail):
            return lang == .ko
                ? "설치는 끝났지만 Rubato를 열 수 없습니다: \(detail)"
                : "Rubato was installed, but launching it failed: \(detail)"
        }
    }
}
