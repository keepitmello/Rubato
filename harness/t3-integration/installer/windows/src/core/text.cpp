// Source is UTF-8; build.ps1 compiles with /utf-8 so these literals stay UTF-8 at run time.
#include "text.h"

namespace rubato {
namespace {

struct Pair {
  Msg msg;
  const char* en;
  const char* ko;
};

// clang-format off
const Pair kTexts[] = {
  {Msg::kWindowTitle, "Install Rubato", "Rubato 설치"},
  {Msg::kChecking, "Checking for the latest version…", "최신 버전을 확인하는 중…"},
  {Msg::kDownloading, "Downloading Rubato {version}…", "Rubato {version} 다운로드하는 중…"},
  {Msg::kVerifying, "Verifying the download…", "파일을 검사하는 중…"},
  {Msg::kInstalling, "Installing Rubato…", "Rubato를 설치하는 중…"},
  {Msg::kLaunching, "Installed. Opening Rubato…", "설치가 끝났습니다. Rubato를 여는 중…"},
  {Msg::kCancelling, "Cancelling…", "취소하는 중…"},
  {Msg::kCancel, "Cancel", "취소하기"},
  {Msg::kRetry, "Try again", "다시 시도하기"},
  {Msg::kClose, "Close", "닫기"},
  {Msg::kQuitAndInstall, "Quit and install", "종료하고 설치하기"},
  {Msg::kAppRunningTitle, "Rubato is running", "Rubato가 실행 중입니다"},
  {Msg::kAppRunningBody,
   "Rubato needs to quit to update. It opens again when the install finishes. Quit now and install?",
   "최신 버전으로 바꾸려면 실행 중인 Rubato를 종료해야 합니다. 설치가 끝나면 다시 열립니다. 지금 종료하고 설치할까요?"},
  {Msg::kUnsupportedTitle, "64-bit Windows required", "64비트 Windows가 필요합니다"},
  {Msg::kUnsupportedArch,
   "Rubato runs on 64-bit Windows (x64, or ARM64 on Windows 11). It can't be installed on this PC.",
   "Rubato는 64비트 Windows(x64, 또는 Windows 11 ARM64)에서 실행됩니다. 이 PC에는 설치할 수 없습니다."},
  {Msg::kErrorTitle, "Rubato can't be installed", "설치할 수 없습니다"},
  {Msg::kErrNetwork,
   "Can't reach GitHub. Check your internet connection or proxy, then try again. ({detail})",
   "GitHub에 연결할 수 없습니다. 인터넷 연결이나 프록시를 확인한 뒤 다시 시도하세요. ({detail})"},
  {Msg::kErrHttp,
   "The download server answered with an error (HTTP {detail}). Try again in a few minutes.",
   "다운로드 서버가 응답하지 않습니다 (HTTP {detail}). 몇 분 뒤 다시 시도하세요."},
  {Msg::kErrFeed,
   "Can't read the latest release information ({detail}). Try again later.",
   "최신 버전 정보를 읽을 수 없습니다 ({detail}). 잠시 뒤 다시 시도하세요."},
  {Msg::kErrDisk,
   "Not enough disk space. Free up at least {detail} on your system drive, then try again.",
   "디스크 공간이 부족합니다. 시스템 드라이브에서 {detail} 이상 비운 뒤 다시 시도하세요."},
  {Msg::kErrWrite,
   "Can't save the download to the temporary folder ({detail}).",
   "임시 폴더에 파일을 저장할 수 없습니다 ({detail})."},
  {Msg::kErrSizeMismatch,
   "The download is incomplete. Try again.",
   "다운로드한 파일 크기가 맞지 않습니다. 다시 시도하세요."},
  {Msg::kErrHashMismatch,
   "The download didn't pass the integrity check and was deleted. Try again.",
   "다운로드한 파일이 무결성 검사를 통과하지 못합니다. 파일은 지웠으니 다시 시도하세요."},
  {Msg::kErrLaunchInstaller,
   "Can't start the installer ({detail}). Antivirus software may be blocking it.",
   "설치 프로그램을 실행할 수 없습니다 ({detail}). 백신 프로그램이 막고 있을 수 있습니다."},
  {Msg::kErrInstallerCancelled, "The installation was cancelled.", "설치가 취소되었습니다."},
  {Msg::kErrInstallerAborted,
   "The installation stopped. If Rubato is open, close it and try again.",
   "설치가 중단되었습니다. Rubato가 열려 있으면 닫고 다시 시도하세요."},
  {Msg::kErrInstallerFailed,
   "The installer ended with an error (exit code {detail}). If Rubato is open, close it and try again.",
   "설치 프로그램이 오류로 끝났습니다 (종료 코드 {detail}). Rubato가 열려 있으면 닫고 다시 시도하세요."},
  {Msg::kDone, "Rubato is installed", "설치가 끝났습니다"},
};
// clang-format on

}  // namespace

Lang LangFromLangId(uint16_t lang_id) {
  return (lang_id & 0x3FF) == 0x12 ? Lang::kKorean : Lang::kEnglish;
}

const char* Text(Lang lang, Msg msg) {
  for (const Pair& p : kTexts) {
    if (p.msg == msg) return lang == Lang::kKorean ? p.ko : p.en;
  }
  return "";
}

std::string TextWith(Lang lang, Msg msg, const char* name, const std::string& value) {
  std::string s = Text(lang, msg);
  std::string token = std::string("{") + name + "}";
  for (size_t at = s.find(token); at != std::string::npos; at = s.find(token, at + value.size())) {
    s.replace(at, token.size(), value);
  }
  return s;
}

Msg InstallerExitMessage(uint32_t exit_code) {
  switch (exit_code) {
    case 0: return Msg::kDone;
    case 1: return Msg::kErrInstallerCancelled;
    case 2: return Msg::kErrInstallerAborted;
    default: return Msg::kErrInstallerFailed;
  }
}

}  // namespace rubato
