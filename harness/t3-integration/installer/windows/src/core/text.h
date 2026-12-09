// UI text for the installer in Korean and English (UTF-8), chosen from the Windows UI language.
// Korean follows harness/t3-integration/i18n/glossary.md: statements in 합니다체, requests as
// "~하세요", buttons as verb + 하기. Wording matches the macOS installer's Localization.swift.
#pragma once

#include <cstdint>
#include <string>

namespace rubato {

enum class Lang { kEnglish, kKorean };

// `lang_id` is a Windows LANGID (GetUserDefaultUILanguage). Korean primary language is 0x12.
Lang LangFromLangId(uint16_t lang_id);

enum class Msg {
  kWindowTitle,
  kChecking,
  kDownloading,  // "{version}"
  kVerifying,
  kInstalling,
  kLaunching,
  kCancelling,
  kCancel,
  kRetry,
  kClose,
  kQuitAndInstall,
  kAppRunningTitle,
  kAppRunningBody,
  kUnsupportedTitle,
  kUnsupportedArch,
  kErrorTitle,
  kErrNetwork,  // "{detail}"
  kErrHttp,     // "{detail}" = status code
  kErrFeed,     // "{detail}"
  kErrDisk,     // "{detail}" = needed MB
  kErrWrite,    // "{detail}"
  kErrSizeMismatch,
  kErrHashMismatch,
  kErrLaunchInstaller,  // "{detail}"
  kErrInstallerCancelled,
  kErrInstallerAborted,
  kErrInstallerFailed,  // "{detail}" = exit code
  kDone,
};

const char* Text(Lang lang, Msg msg);
// Text with every "{name}" replaced by `value`.
std::string TextWith(Lang lang, Msg msg, const char* name, const std::string& value);

// Maps the inner NSIS installer's exit code to a message; kDone for success.
// NSIS: 0 success, 1 cancelled by the user, 2 aborted by the script (e.g. app could not be closed).
Msg InstallerExitMessage(uint32_t exit_code);

}  // namespace rubato
