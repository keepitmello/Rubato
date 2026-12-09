// Rubato-Installer.exe: downloads the latest Rubato release for Windows x64, verifies its
// SHA-512 against latest.yml and runs the one-click NSIS installer silently, which then starts
// Rubato itself. Built as a 32-bit exe so 32-bit Windows gets a clear message instead of
// "This app can't run on your PC".
//   Rubato-Installer.exe                 normal run
//   Rubato-Installer.exe --self-test     console check of hashing, feed, URL and range download
//   Rubato-Installer.exe --preview <checking|downloading|verifying|installing|done|error|unsupported>
//       [--lang ko|en] [--theme light|dark] [--screenshot out.png]   shows one state, no network
//
// The window follows rubato/DESIGN.md and matches the macOS installer (installer/macos/Sources/
// InstallerUI.swift): icon and name lead, one status line, a thin accent bar, numbers under it,
// buttons bottom right. Colours are the Ocean theme roles (overlay/packages/shared/src/
// rubatoThemes.ts, converted to sRGB), light or dark from the Windows app setting.
#include <windows.h>
#include <bcrypt.h>
#include <commctrl.h>
#include <tlhelp32.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdlib>
#include <cwchar>
#include <memory>
#include <string>
#include <vector>

namespace Gdiplus {
using std::max;
using std::min;
}  // namespace Gdiplus
#include <objidl.h>
#include <gdiplus.h>

#include "../core/feed.h"
#include "../core/text.h"
#include "../../res/resource.h"
#include "net.h"

using namespace rubato;

namespace {

constexpr UINT WM_APP_UPDATE = WM_APP + 1;  // lParam: UiUpdate*, owned by the receiver
constexpr UINT WM_APP_ASK = WM_APP + 2;     // returns IDOK/IDCANCEL
constexpr UINT_PTR kCloseTimer = 1, kAnimTimer = 2, kShotTimer = 3;
const wchar_t kWindowClass[] = L"RubatoOnlineInstaller";

// Layout in DIPs, shared with the macOS window.
constexpr int kClientW = 420, kClientH = 300;
constexpr int kIcon = 72, kIconY = 34;
constexpr int kTitleY = 118, kStatusY = 152, kBarY = 190, kBarW = 300, kDetailY = 202;
constexpr int kMessageY = 184, kMessageW = 340, kMargin = 20, kButtonH = 34, kButtonGap = 10;

enum class Phase { kWorking, kInstalling, kError, kDone };
enum Control { kTitle = 100, kStatus, kDetail, kPrimary, kSecondary };

struct UiUpdate {
  Phase phase = Phase::kWorking;
  std::wstring status, detail;
  int permille = -1;  // -1: indeterminate (sliding segment)
  bool cancelled = false;
};

struct Palette {
  COLORREF canvas, text, muted, accent, on_accent, track, danger;
};
constexpr Palette kLight = {RGB(0xF5, 0xF7, 0xF8), RGB(0x24, 0x15, 0x23), RGB(0x74, 0x6C, 0x75), RGB(0x0A, 0x6F, 0x75),
                            RGB(0xFF, 0xFA, 0xFF), RGB(0xE4, 0xEC, 0xF2), RGB(0xC1, 0x00, 0x07)};
constexpr Palette kDark = {RGB(0x17, 0x21, 0x2B), RGB(0xFF, 0xFA, 0xFF), RGB(0x8D, 0x8F, 0x97), RGB(0x5B, 0xD0, 0xD6),
                           RGB(0x24, 0x15, 0x23), RGB(0x29, 0x3F, 0x52), RGB(0xFF, 0x64, 0x67)};

Lang g_lang = Lang::kEnglish;
int g_theme_override = -1;  // -1 follow Windows, 0 light, 1 dark
Palette g_pal = kLight;
bool g_dark = false;
HBRUSH g_canvas_brush = nullptr;
HWND g_hwnd = nullptr;
UINT g_dpi = 96;
HFONT g_title_font = nullptr, g_status_font = nullptr, g_status_bold_font = nullptr, g_detail_font = nullptr,
      g_message_font = nullptr, g_button_font = nullptr;
HICON g_icon = nullptr;
Phase g_phase = Phase::kWorking;
bool g_unsupported = false;
std::atomic<bool> g_cancel{false};
HANDLE g_worker = nullptr;
double g_bar_target = -1, g_bar_shown = 0, g_bar_phase = 0;
bool g_preview = false;
std::wstring g_screenshot_path;
int g_exit_code = 0;

std::wstring T(Msg m) { return Widen(Text(g_lang, m)); }
std::wstring T(Msg m, const std::string& detail) { return Widen(TextWith(g_lang, m, "detail", detail)); }
int S(int dips) { return MulDiv(dips, static_cast<int>(g_dpi), 96); }
float Sf(float dips) { return dips * static_cast<float>(g_dpi) / 96.0f; }

// Newer APIs are looked up at run time so the exe still starts on older Windows and can say why.
template <class Fn>
Fn Proc(const wchar_t* module, const char* name) {
  HMODULE m = GetModuleHandleW(module);
  if (!m) m = LoadLibraryExW(module, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  return m ? reinterpret_cast<Fn>(reinterpret_cast<void*>(GetProcAddress(m, name))) : nullptr;
}

UINT WindowDpi(HWND hwnd) {
  static auto fn = Proc<UINT(WINAPI*)(HWND)>(L"user32.dll", "GetDpiForWindow");
  if (fn && hwnd) return fn(hwnd);
  HDC dc = GetDC(nullptr);
  UINT dpi = static_cast<UINT>(GetDeviceCaps(dc, LOGPIXELSX));
  ReleaseDC(nullptr, dc);
  return dpi;
}

COLORREF Mix(COLORREF a, COLORREF b, double t) {
  auto ch = [&](int shift) {
    double x = ((a >> shift) & 0xFF) * (1 - t) + ((b >> shift) & 0xFF) * t;
    return static_cast<COLORREF>(std::lround(x)) << shift;
  };
  return ch(0) | ch(8) | ch(16);
}

Gdiplus::Color Gp(COLORREF c) { return Gdiplus::Color(255, GetRValue(c), GetGValue(c), GetBValue(c)); }

// ---- Theme ----------------------------------------------------------------------------------------

bool HighContrast() {
  HIGHCONTRASTW hc = {};
  hc.cbSize = sizeof hc;
  return SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof hc, &hc, 0) && (hc.dwFlags & HCF_HIGHCONTRASTON);
}

bool AppsUseDarkTheme() {
  DWORD value = 1, size = sizeof value;
  return RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                      L"AppsUseLightTheme", RRF_RT_REG_DWORD, nullptr, &value, &size) == ERROR_SUCCESS &&
         value == 0;
}

void LoadPalette() {
  if (HighContrast()) {  // contrast themes win over the brand colours
    g_pal = {GetSysColor(COLOR_WINDOW),    GetSysColor(COLOR_WINDOWTEXT), GetSysColor(COLOR_GRAYTEXT),
             GetSysColor(COLOR_HIGHLIGHT), GetSysColor(COLOR_HIGHLIGHTTEXT), GetSysColor(COLOR_BTNFACE),
             GetSysColor(COLOR_WINDOWTEXT)};
    g_dark = false;
  } else {
    g_dark = g_theme_override >= 0 ? g_theme_override == 1 : AppsUseDarkTheme();
    g_pal = g_dark ? kDark : kLight;
  }
  if (g_canvas_brush) DeleteObject(g_canvas_brush);
  g_canvas_brush = CreateSolidBrush(g_pal.canvas);
}

// Dark title bar (Windows 10 2004+) and, on Windows 11, a caption painted in the canvas colour so
// the window reads as one surface like the macOS installer's transparent title bar.
void ApplyTitleBar() {
  using SetAttr = HRESULT(WINAPI*)(HWND, DWORD, LPCVOID, DWORD);
  static auto set = Proc<SetAttr>(L"dwmapi.dll", "DwmSetWindowAttribute");
  if (!set || !g_hwnd) return;
  BOOL dark = g_dark;
  if (FAILED(set(g_hwnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark))) {
    set(g_hwnd, 19, &dark, sizeof dark);  // pre-20H1 value
  }
  COLORREF caption = g_pal.canvas, text = g_pal.text;
  set(g_hwnd, 35 /* DWMWA_CAPTION_COLOR */, &caption, sizeof caption);
  set(g_hwnd, 36 /* DWMWA_TEXT_COLOR */, &text, sizeof text);
}

int CALLBACK FontFound(const LOGFONTW*, const TEXTMETRICW*, DWORD, LPARAM found) {
  *reinterpret_cast<bool*>(found) = true;
  return 0;
}

bool FontExists(const wchar_t* face) {
  LOGFONTW lf = {};
  lf.lfCharSet = DEFAULT_CHARSET;
  wcsncpy_s(lf.lfFaceName, face, _TRUNCATE);
  bool found = false;
  HDC dc = GetDC(nullptr);
  EnumFontFamiliesExW(dc, &lf, FontFound, reinterpret_cast<LPARAM>(&found), 0);
  ReleaseDC(nullptr, dc);
  return found;
}

HFONT MakeFont(const wchar_t* face, int px, int weight) {
  return CreateFontW(-S(px), 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                     CLEARTYPE_QUALITY, DEFAULT_PITCH, face);
}

void UpdateFonts() {
  for (HFONT* f : {&g_title_font, &g_status_font, &g_status_bold_font, &g_detail_font, &g_message_font, &g_button_font}) {
    if (*f) DeleteObject(*f);
  }
  static const wchar_t* text_face = g_lang == Lang::kKorean       ? L"Malgun Gothic"
                                    : FontExists(L"Segoe UI Variable Text") ? L"Segoe UI Variable Text"
                                                                            : L"Segoe UI";
  static const wchar_t* title_face = g_lang == Lang::kKorean ? L"Malgun Gothic"
                                     : FontExists(L"Segoe UI Variable Display") ? L"Segoe UI Variable Display"
                                                                                : L"Segoe UI";
  g_title_font = MakeFont(title_face, 22, FW_SEMIBOLD);
  g_status_font = MakeFont(text_face, 14, FW_NORMAL);
  g_status_bold_font = MakeFont(text_face, 14, FW_SEMIBOLD);
  g_detail_font = MakeFont(text_face, 12, FW_NORMAL);
  g_message_font = MakeFont(text_face, 13, FW_NORMAL);
  g_button_font = MakeFont(text_face, 13, FW_NORMAL);
  SendDlgItemMessageW(g_hwnd, kTitle, WM_SETFONT, reinterpret_cast<WPARAM>(g_title_font), TRUE);
  SendDlgItemMessageW(g_hwnd, kPrimary, WM_SETFONT, reinterpret_cast<WPARAM>(g_button_font), TRUE);
  SendDlgItemMessageW(g_hwnd, kSecondary, WM_SETFONT, reinterpret_cast<WPARAM>(g_button_font), TRUE);
  if (g_icon) DestroyIcon(g_icon);
  g_icon = nullptr;
  LoadIconWithScaleDown(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(IDI_APP), S(kIcon), S(kIcon), &g_icon);
}

// ---- Architecture -----------------------------------------------------------------------------

bool HostRunsX64() {
  auto wow64 = Proc<BOOL(WINAPI*)(HANDLE, USHORT*, USHORT*)>(L"kernel32.dll", "IsWow64Process2");
  USHORT process = 0, native = 0;
  if (wow64 && wow64(GetCurrentProcess(), &process, &native)) {
    if (native == IMAGE_FILE_MACHINE_AMD64) return true;
    if (native != IMAGE_FILE_MACHINE_ARM64) return false;
    // ARM64 runs x64 apps only on Windows 11, which also introduced this API.
    auto attrs = Proc<HRESULT(WINAPI*)(USHORT, int*)>(L"kernel32.dll", "GetMachineTypeAttributes");
    int value = 0;
    return attrs && SUCCEEDED(attrs(IMAGE_FILE_MACHINE_AMD64, &value)) && (value & 1 /* UserEnabled */);
  }
  BOOL is_wow64 = FALSE;  // Windows before 10 1511: a 32-bit process under WOW64 means x64 Windows
  return IsWow64Process(GetCurrentProcess(), &is_wow64) && is_wow64;
}

// ---- Worker -------------------------------------------------------------------------------------

void Post(UiUpdate u) { PostMessageW(g_hwnd, WM_APP_UPDATE, 0, reinterpret_cast<LPARAM>(new UiUpdate(std::move(u)))); }

void PostStatus(Phase phase, const std::wstring& status, int permille = -1, const std::wstring& detail = L"") {
  UiUpdate u;
  u.phase = phase;
  u.status = status;
  u.permille = permille;
  u.detail = detail;
  Post(std::move(u));
}

std::string Code(uint32_t code) { return std::to_string(code); }

std::wstring HttpMessage(const HttpResult& r) {
  if (r.kind == HttpResult::kHttpStatus) return T(Msg::kErrHttp, Code(r.code));
  return T(Msg::kErrNetwork, "error " + Code(r.code));
}

bool Sha512File(HANDLE file, uint8_t digest[64], const std::atomic<bool>& cancel) {
  BCRYPT_ALG_HANDLE alg = nullptr;
  BCRYPT_HASH_HANDLE hash = nullptr;
  bool ok = BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA512_ALGORITHM, nullptr, 0) >= 0 &&
            BCryptCreateHash(alg, &hash, nullptr, 0, nullptr, 0, 0) >= 0;
  std::unique_ptr<uint8_t[]> buf(new uint8_t[1 << 20]);
  while (ok) {
    if (cancel) { ok = false; break; }
    DWORD read = 0;
    if (!ReadFile(file, buf.get(), 1 << 20, &read, nullptr)) { ok = false; break; }
    if (read == 0) break;
    ok = BCryptHashData(hash, buf.get(), read, 0) >= 0;
  }
  ok = ok && BCryptFinishHash(hash, digest, 64, 0) >= 0;
  if (hash) BCryptDestroyHash(hash);
  if (alg) BCryptCloseAlgorithmProvider(alg, 0);
  return ok;
}

bool RubatoIsRunning() {
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return false;
  DWORD my_session = 0, session = 0;
  ProcessIdToSessionId(GetCurrentProcessId(), &my_session);
  PROCESSENTRY32W pe = {};
  pe.dwSize = sizeof pe;
  bool found = false;
  for (BOOL more = Process32FirstW(snap, &pe); more && !found; more = Process32NextW(snap, &pe)) {
    found = _wcsicmp(pe.szExeFile, L"Rubato.exe") == 0 && ProcessIdToSessionId(pe.th32ProcessID, &session) &&
            session == my_session;
  }
  CloseHandle(snap);
  return found;
}

// Owns %TEMP%\RubatoInstaller-<pid>\ and the file inside; removes both on every exit path.
struct TempDownload {
  std::wstring dir, file;
  HANDLE locked = INVALID_HANDLE_VALUE;  // read-only handle that blocks writes after verification
  ~TempDownload() {
    if (locked != INVALID_HANDLE_VALUE) CloseHandle(locked);
    if (!file.empty()) DeleteFileW(file.c_str());
    if (!dir.empty()) RemoveDirectoryW(dir.c_str());
  }
};

// Returns an empty string on success, or the error to show. `cancelled` is set on user cancel.
std::wstring RunInstall(bool* cancelled) {
  *cancelled = false;
  PostStatus(Phase::kWorking, T(Msg::kChecking));
  HttpClient http;
  uint32_t error = 0;
  if (!http.Open(&error)) return T(Msg::kErrNetwork, "error " + Code(error));

  std::string body;
  std::vector<std::string> chain;
  HttpResult r = http.Get(
      kFeedUrl, nullptr, &chain, [](uint32_t, uint64_t, uint64_t) { return true; },
      [&](const uint8_t* data, size_t n) {
        body.append(reinterpret_cast<const char*>(data), n);
        return body.size() <= 64 * 1024;
      },
      g_cancel);
  if (r.kind == HttpResult::kCancelled) return *cancelled = true, L"";
  if (r.kind == HttpResult::kAborted) return T(Msg::kErrFeed, "feed is too large");
  if (r.kind != HttpResult::kOk) return HttpMessage(r);

  ReleaseFeed feed;
  std::string parse_error, installer_url;
  if (!ParseLatestYml(body, &feed, &parse_error)) return T(Msg::kErrFeed, parse_error);
  if (!InstallerUrl(chain, feed, &installer_url)) return T(Msg::kErrFeed, "installer URL");

  TempDownload temp;
  wchar_t temp_root[MAX_PATH + 1] = {};
  if (!GetTempPathW(MAX_PATH + 1, temp_root)) return T(Msg::kErrWrite, "TEMP " + Code(GetLastError()));
  std::wstring dir = std::wstring(temp_root) + Widen(TempFolderName(GetCurrentProcessId()));
  if (!CreateDirectoryW(dir.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) {
    return T(Msg::kErrWrite, "mkdir " + Code(GetLastError()));
  }
  temp.dir = dir;
  temp.file = dir + L"\\" + Widen(feed.path);

  ULARGE_INTEGER free_bytes = {};
  const uint64_t needed = feed.size + 256ull * 1024 * 1024;
  if (GetDiskFreeSpaceExW(dir.c_str(), &free_bytes, nullptr, nullptr) && free_bytes.QuadPart < needed) {
    return T(Msg::kErrDisk, FormatMegabytes(needed));
  }

  // Download. WinHTTP writes no Zone.Identifier stream, so the inner installer gets no second
  // SmartScreen prompt; it also starts through CreateProcess, which SmartScreen does not gate.
  {
    HANDLE out = CreateFileW(temp.file.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                             FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    if (out == INVALID_HANDLE_VALUE) return T(Msg::kErrWrite, Code(GetLastError()));
    const std::wstring status = Widen(TextWith(g_lang, Msg::kDownloading, "version", feed.version));
    PostStatus(Phase::kWorking, status, 0, Widen(FormatDownloadProgress(0, feed.size, 0)));
    uint64_t done = 0, sample_bytes = 0, speed = 0;
    DWORD sample_tick = GetTickCount(), post_tick = 0, write_error = 0;
    bool size_mismatch = false;
    std::vector<std::string> binary_chain;
    r = http.Get(
        installer_url, nullptr, &binary_chain,
        [&](uint32_t, uint64_t length, uint64_t) { return !(size_mismatch = length != 0 && length != feed.size); },
        [&](const uint8_t* data, size_t n) {
          DWORD written = 0;
          if (!WriteFile(out, data, static_cast<DWORD>(n), &written, nullptr) || written != n) {
            write_error = GetLastError();
            return false;
          }
          done += n;
          if (done > feed.size) return !(size_mismatch = true);
          DWORD now = GetTickCount();
          if (now - sample_tick >= 1000) {
            uint64_t instant = (done - sample_bytes) * 1000 / (now - sample_tick);
            speed = speed ? (speed * 7 + instant * 3) / 10 : instant;
            sample_bytes = done;
            sample_tick = now;
          }
          if (now - post_tick >= 100) {
            post_tick = now;
            PostStatus(Phase::kWorking, status, static_cast<int>(done * 1000 / feed.size),
                       Widen(FormatDownloadProgress(done, feed.size, speed)));
          }
          return true;
        },
        g_cancel);
    CloseHandle(out);
    if (r.kind == HttpResult::kCancelled) return *cancelled = true, L"";
    if (write_error) return T(Msg::kErrWrite, Code(write_error));
    if (size_mismatch || (r.kind == HttpResult::kOk && done != feed.size)) return T(Msg::kErrSizeMismatch);
    if (r.kind != HttpResult::kOk) return HttpMessage(r);
  }

  // Verify the bytes on disk, then keep them locked against writes until the installer exits.
  PostStatus(Phase::kWorking, T(Msg::kVerifying));
  temp.locked = CreateFileW(temp.file.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                            FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
  if (temp.locked == INVALID_HANDLE_VALUE) return T(Msg::kErrWrite, Code(GetLastError()));
  uint8_t digest[64] = {};
  if (!Sha512File(temp.locked, digest, g_cancel)) {
    if (g_cancel) return *cancelled = true, L"";
    return T(Msg::kErrHashMismatch);
  }
  if (!Sha512Matches(digest, sizeof digest, feed.sha512)) return T(Msg::kErrHashMismatch);  // ~TempDownload deletes it

  // The silent NSIS install closes a running Rubato without asking, so ask here first.
  if (RubatoIsRunning() && SendMessageW(g_hwnd, WM_APP_ASK, 0, 0) != IDOK) return *cancelled = true, L"";

  // See InstallerCommandLine: NSIS installs silently and starts Rubato itself.
  PostStatus(Phase::kInstalling, T(Msg::kInstalling));
  std::wstring command = Widen(InstallerCommandLine(Narrow(temp.file)));
  STARTUPINFOW si = {};
  si.cb = sizeof si;
  PROCESS_INFORMATION pi = {};
  if (!CreateProcessW(temp.file.c_str(), &command[0], nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi)) {
    return T(Msg::kErrLaunchInstaller, Code(GetLastError()));
  }
  CloseHandle(pi.hThread);
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD exit_code = 1;
  GetExitCodeProcess(pi.hProcess, &exit_code);
  CloseHandle(pi.hProcess);
  Msg result = InstallerExitMessage(exit_code);
  if (result != Msg::kDone) return T(result, Code(exit_code));
  return L"";
}

DWORD WINAPI WorkerMain(void*) {
  bool cancelled = false;
  std::wstring error = RunInstall(&cancelled);
  UiUpdate u;
  u.cancelled = cancelled;
  u.phase = cancelled ? Phase::kWorking : error.empty() ? Phase::kDone : Phase::kError;
  u.status = cancelled ? L"" : error.empty() ? T(Msg::kLaunching) : error;
  Post(std::move(u));
  return 0;
}

void StartWorker() {
  g_cancel = false;
  if (g_worker) CloseHandle(g_worker);
  g_worker = CreateThread(nullptr, 0, WorkerMain, nullptr, 0, nullptr);
}

// ---- Window -------------------------------------------------------------------------------------

RECT BarRect() { return {S((kClientW - kBarW) / 2), S(kBarY), S((kClientW + kBarW) / 2), S(kBarY + 4)}; }

bool ShowsMessage() { return g_phase == Phase::kError; }

int ButtonWidth(HWND button) {
  wchar_t text[64] = {};
  GetWindowTextW(button, text, 64);
  HDC dc = GetDC(button);
  HGDIOBJ old = SelectObject(dc, g_button_font);
  SIZE size = {};
  GetTextExtentPoint32W(dc, text, static_cast<int>(wcslen(text)), &size);
  SelectObject(dc, old);
  ReleaseDC(button, dc);
  return std::max(S(88), static_cast<int>(size.cx) + S(36));
}

void Layout() {
  auto place = [](int id, int x, int y, int w, int h) { MoveWindow(GetDlgItem(g_hwnd, id), x, y, w, h, TRUE); };
  const int content_x = S((kClientW - kMessageW) / 2), content_w = S(kMessageW);
  place(kTitle, content_x, S(kTitleY), content_w, S(30));
  place(kStatus, content_x, S(kStatusY), content_w, S(22));
  if (ShowsMessage()) place(kDetail, content_x, S(kMessageY), content_w, S(68));
  else place(kDetail, content_x, S(kDetailY), content_w, S(18));
  // Buttons sit bottom right; the primary one is rightmost. Each control is 2 DIPs larger on every
  // side than the shape it draws, which leaves room for the keyboard focus ring.
  int right = S(kClientW - kMargin + 2), y = S(kClientH - kMargin - kButtonH - 2);
  for (int id : {kPrimary, kSecondary}) {
    HWND b = GetDlgItem(g_hwnd, id);
    if (!(GetWindowLongPtrW(b, GWL_STYLE) & WS_VISIBLE)) continue;  // IsWindowVisible is false before the parent shows
    int w = ButtonWidth(b) + S(4);
    MoveWindow(b, right - w, y, w, S(kButtonH + 4), TRUE);
    right -= w - S(4) + S(kButtonGap);
  }
  RedrawWindow(g_hwnd, nullptr, nullptr, RDW_INVALIDATE | RDW_ALLCHILDREN);  // statics pick up phase colours
}

void ResizeForDpi() {
  RECT rc = {0, 0, S(kClientW), S(kClientH)};
  static auto adjust = Proc<BOOL(WINAPI*)(RECT*, DWORD, BOOL, DWORD, UINT)>(L"user32.dll", "AdjustWindowRectExForDpi");
  DWORD style = static_cast<DWORD>(GetWindowLongPtrW(g_hwnd, GWL_STYLE));
  if (adjust) adjust(&rc, style, FALSE, 0, g_dpi);
  else AdjustWindowRectEx(&rc, style, FALSE, 0);
  MONITORINFO mi = {};
  mi.cbSize = sizeof mi;
  GetMonitorInfoW(MonitorFromWindow(g_hwnd, MONITOR_DEFAULTTOPRIMARY), &mi);
  int w = rc.right - rc.left, h = rc.bottom - rc.top;
  SetWindowPos(g_hwnd, nullptr, (mi.rcWork.left + mi.rcWork.right - w) / 2, (mi.rcWork.top + mi.rcWork.bottom - h) / 2, w, h,
               SWP_NOZORDER | SWP_NOACTIVATE);
}

void UpdateAnimation() {
  bool animating = g_phase != Phase::kError && (g_bar_target < 0 || std::fabs(g_bar_target - g_bar_shown) > 0.0005);
  if (animating) SetTimer(g_hwnd, kAnimTimer, 16, nullptr);
  else KillTimer(g_hwnd, kAnimTimer);
  RECT bar = BarRect();
  InflateRect(&bar, S(2), S(2));
  InvalidateRect(g_hwnd, &bar, FALSE);
}

void SetBar(int permille, bool jump = false) {
  g_bar_target = permille < 0 ? -1 : permille / 1000.0;
  if (jump && g_bar_target >= 0) g_bar_shown = g_bar_target;
  UpdateAnimation();
}

void SetButtons(const std::wstring& secondary, const std::wstring& primary) {
  HWND s = GetDlgItem(g_hwnd, kSecondary), p = GetDlgItem(g_hwnd, kPrimary);
  SetWindowTextW(s, secondary.c_str());
  SetWindowTextW(p, primary.c_str());
  ShowWindow(s, secondary.empty() ? SW_HIDE : SW_SHOW);
  ShowWindow(p, primary.empty() ? SW_HIDE : SW_SHOW);
  EnableWindow(s, TRUE);
  EnableWindow(p, TRUE);
}

void SetPhase(Phase phase) {
  g_phase = phase;
  switch (phase) {
    case Phase::kWorking: SetButtons(T(Msg::kCancel), L""); break;
    case Phase::kInstalling:
      SetButtons(T(Msg::kCancel), L"");
      EnableWindow(GetDlgItem(g_hwnd, kSecondary), FALSE);  // NSIS cannot be interrupted safely
      break;
    case Phase::kError:
      if (g_unsupported) SetButtons(L"", T(Msg::kClose));
      else SetButtons(T(Msg::kClose), T(Msg::kRetry));
      break;
    case Phase::kDone: SetButtons(L"", L""); break;
  }
  SendDlgItemMessageW(g_hwnd, kStatus, WM_SETFONT,
                      reinterpret_cast<WPARAM>(phase == Phase::kError ? g_status_bold_font : g_status_font), FALSE);
  SendDlgItemMessageW(g_hwnd, kDetail, WM_SETFONT,
                      reinterpret_cast<WPARAM>(phase == Phase::kError ? g_message_font : g_detail_font), FALSE);
  Layout();
  UpdateAnimation();
}

void Apply(const UiUpdate& u) {
  if (u.phase != g_phase) SetPhase(u.phase);
  switch (u.phase) {
    case Phase::kError:
      SetDlgItemTextW(g_hwnd, kStatus, T(g_unsupported ? Msg::kUnsupportedTitle : Msg::kErrorTitle).c_str());
      SetDlgItemTextW(g_hwnd, kDetail, u.status.c_str());
      break;
    case Phase::kDone:
      SetDlgItemTextW(g_hwnd, kStatus, T(Msg::kLaunching).c_str());
      SetDlgItemTextW(g_hwnd, kDetail, L"");
      SetBar(1000);
      SetTimer(g_hwnd, kCloseTimer, 2500, nullptr);
      break;
    default:
      SetDlgItemTextW(g_hwnd, kStatus, u.status.c_str());
      SetDlgItemTextW(g_hwnd, kDetail, u.detail.c_str());
      SetBar(u.permille);
  }
}

void RequestCancel() {
  if (g_phase == Phase::kInstalling) return;  // NSIS cannot be interrupted safely
  if (g_phase != Phase::kWorking || !g_worker) {
    DestroyWindow(g_hwnd);
    return;
  }
  g_cancel = true;
  EnableWindow(GetDlgItem(g_hwnd, kSecondary), FALSE);
  SetDlgItemTextW(g_hwnd, kStatus, T(Msg::kCancelling).c_str());
}

void FillRounded(Gdiplus::Graphics& g, const Gdiplus::Color& color, float x, float y, float w, float h, float r) {
  r = std::min(r, std::min(w, h) / 2);
  Gdiplus::GraphicsPath path;
  path.AddArc(x, y, 2 * r, 2 * r, 180, 90);
  path.AddArc(x + w - 2 * r, y, 2 * r, 2 * r, 270, 90);
  path.AddArc(x + w - 2 * r, y + h - 2 * r, 2 * r, 2 * r, 0, 90);
  path.AddArc(x, y + h - 2 * r, 2 * r, 2 * r, 90, 90);
  path.CloseFigure();
  Gdiplus::SolidBrush brush(color);
  g.FillPath(&brush, &path);
}

void PaintWindow(HDC dc, const RECT& dirty) {
  RECT client;
  GetClientRect(g_hwnd, &client);
  HDC mem = CreateCompatibleDC(dc);
  HBITMAP bmp = CreateCompatibleBitmap(dc, client.right, client.bottom);
  HGDIOBJ old = SelectObject(mem, bmp);
  FillRect(mem, &client, g_canvas_brush);
  if (g_icon) DrawIconEx(mem, S((kClientW - kIcon) / 2), S(kIconY), g_icon, S(kIcon), S(kIcon), 0, nullptr, DI_NORMAL);
  if (!ShowsMessage()) {
    Gdiplus::Graphics g(mem);
    g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
    g.SetPixelOffsetMode(Gdiplus::PixelOffsetModeHalf);
    RECT bar = BarRect();
    float x = static_cast<float>(bar.left), y = static_cast<float>(bar.top);
    float w = static_cast<float>(bar.right - bar.left), h = static_cast<float>(bar.bottom - bar.top);
    FillRounded(g, Gp(g_pal.track), x, y, w, h, h / 2);
    float fx = x, fw = 0;
    if (g_bar_target < 0) {
      float seg = w * 0.28f;
      float eased = 0.5f - std::cos(static_cast<float>(g_bar_phase) * 3.14159265f) / 2;
      float start = x - seg + (w + seg) * eased;
      fx = std::max(start, x);
      fw = std::min(start + seg, x + w) - fx;
    } else {
      fw = w * static_cast<float>(std::min(1.0, std::max(0.0, g_bar_shown)));
    }
    if (fw > 0.5f) FillRounded(g, Gp(g_pal.accent), fx, y, fw, h, h / 2);
  }
  BitBlt(dc, dirty.left, dirty.top, dirty.right - dirty.left, dirty.bottom - dirty.top, mem, dirty.left, dirty.top, SRCCOPY);
  SelectObject(mem, old);
  DeleteObject(bmp);
  DeleteDC(mem);
}

void DrawButton(const DRAWITEMSTRUCT* d) {
  const bool primary = d->CtlID == kPrimary;
  const bool disabled = (d->itemState & ODS_DISABLED) != 0, pressed = (d->itemState & ODS_SELECTED) != 0;
  const bool hot = GetPropW(d->hwndItem, L"hot") != nullptr;
  const int w = d->rcItem.right - d->rcItem.left, h = d->rcItem.bottom - d->rcItem.top;
  HDC mem = CreateCompatibleDC(d->hDC);
  HBITMAP bmp = CreateCompatibleBitmap(d->hDC, w, h);
  HGDIOBJ old_bmp = SelectObject(mem, bmp);
  RECT r = {0, 0, w, h};
  FillRect(mem, &r, g_canvas_brush);
  {
    Gdiplus::Graphics g(mem);
    g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
    g.SetPixelOffsetMode(Gdiplus::PixelOffsetModeHalf);
    COLORREF fill = primary ? g_pal.accent : g_pal.track;
    if (!disabled && pressed) fill = Mix(fill, g_pal.text, 0.16);
    else if (!disabled && hot) fill = Mix(fill, g_pal.text, 0.08);
    const float inset = Sf(2);
    FillRounded(g, Gp(fill), inset, inset, w - 2 * inset, h - 2 * inset, Sf(6));
    if ((d->itemState & ODS_FOCUS) && !(d->itemState & ODS_NOFOCUSRECT)) {
      Gdiplus::Pen ring(Gp(g_pal.accent), Sf(1.5f));
      Gdiplus::GraphicsPath path;
      float x = Sf(0.75f), y = Sf(0.75f), rw = w - Sf(1.5f), rh = h - Sf(1.5f), rad = Sf(7.5f);
      path.AddArc(x, y, 2 * rad, 2 * rad, 180, 90);
      path.AddArc(x + rw - 2 * rad, y, 2 * rad, 2 * rad, 270, 90);
      path.AddArc(x + rw - 2 * rad, y + rh - 2 * rad, 2 * rad, 2 * rad, 0, 90);
      path.AddArc(x, y + rh - 2 * rad, 2 * rad, 2 * rad, 90, 90);
      path.CloseFigure();
      g.DrawPath(&ring, &path);
    }
  }
  wchar_t text[64] = {};
  GetWindowTextW(d->hwndItem, text, 64);
  SetBkMode(mem, TRANSPARENT);
  COLORREF ink = primary ? g_pal.on_accent : g_pal.text;
  SetTextColor(mem, disabled ? Mix(ink, primary ? g_pal.accent : g_pal.track, 0.55) : ink);
  HGDIOBJ old_font = SelectObject(mem, g_button_font);
  DrawTextW(mem, text, -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
  SelectObject(mem, old_font);
  BitBlt(d->hDC, d->rcItem.left, d->rcItem.top, w, h, mem, 0, 0, SRCCOPY);
  SelectObject(mem, old_bmp);
  DeleteObject(bmp);
  DeleteDC(mem);
}

LRESULT CALLBACK ButtonProc(HWND h, UINT m, WPARAM w, LPARAM l, UINT_PTR, DWORD_PTR) {
  if (m == WM_MOUSEMOVE && !GetPropW(h, L"hot")) {
    SetPropW(h, L"hot", reinterpret_cast<HANDLE>(1));
    TRACKMOUSEEVENT t = {};
    t.cbSize = sizeof t;
    t.dwFlags = TME_LEAVE;
    t.hwndTrack = h;
    TrackMouseEvent(&t);
    InvalidateRect(h, nullptr, FALSE);
  } else if (m == WM_MOUSELEAVE) {
    RemovePropW(h, L"hot");
    InvalidateRect(h, nullptr, FALSE);
  } else if (m == WM_ERASEBKGND) {
    return 1;  // DrawButton paints every pixel
  } else if (m == WM_NCDESTROY) {
    RemovePropW(h, L"hot");
    RemoveWindowSubclass(h, ButtonProc, 1);
  }
  return DefSubclassProc(h, m, w, l);
}

int AskToQuitRubato(HWND owner) {
  const std::wstring title = T(Msg::kWindowTitle), heading = T(Msg::kAppRunningTitle), body = T(Msg::kAppRunningBody);
  const std::wstring quit = T(Msg::kQuitAndInstall), cancel = T(Msg::kCancel);
  TASKDIALOG_BUTTON buttons[] = {{IDOK, quit.c_str()}, {IDCANCEL, cancel.c_str()}};
  TASKDIALOGCONFIG tc = {};
  tc.cbSize = sizeof tc;
  tc.hwndParent = owner;
  tc.dwFlags = TDF_POSITION_RELATIVE_TO_WINDOW | TDF_ALLOW_DIALOG_CANCELLATION;
  tc.pszWindowTitle = title.c_str();
  tc.pszMainInstruction = heading.c_str();
  tc.pszContent = body.c_str();
  tc.cButtons = 2;
  tc.pButtons = buttons;
  tc.nDefaultButton = IDOK;
  int pressed = IDCANCEL;
  if (FAILED(TaskDialogIndirect(&tc, &pressed, nullptr, nullptr))) {
    pressed = MessageBoxW(owner, (heading + L"\n\n" + body).c_str(), title.c_str(), MB_OKCANCEL | MB_ICONINFORMATION);
  }
  return pressed;
}

int PngEncoder(CLSID* clsid) {
  UINT count = 0, size = 0;
  Gdiplus::GetImageEncodersSize(&count, &size);
  if (!size) return -1;
  std::vector<uint8_t> buf(size);
  auto* codecs = reinterpret_cast<Gdiplus::ImageCodecInfo*>(buf.data());
  Gdiplus::GetImageEncoders(count, size, codecs);
  for (UINT i = 0; i < count; ++i) {
    if (wcscmp(codecs[i].MimeType, L"image/png") == 0) {
      *clsid = codecs[i].Clsid;
      return 0;
    }
  }
  return -1;
}

// Renders the whole window, title bar included, into a PNG (CI uploads these for review).
bool SaveScreenshot(const std::wstring& path) {
  RECT rc;
  GetWindowRect(g_hwnd, &rc);
  int w = rc.right - rc.left, h = rc.bottom - rc.top;
  HDC screen = GetDC(nullptr);
  HDC mem = CreateCompatibleDC(screen);
  HBITMAP bmp = CreateCompatibleBitmap(screen, w, h);
  HGDIOBJ old = SelectObject(mem, bmp);
  bool ok = PrintWindow(g_hwnd, mem, 2 /* PW_RENDERFULLCONTENT */) != FALSE;
  SelectObject(mem, old);
  CLSID png;
  if (ok && PngEncoder(&png) == 0) {
    Gdiplus::Bitmap image(bmp, nullptr);
    ok = image.Save(path.c_str(), &png, nullptr) == Gdiplus::Ok;
  } else {
    ok = false;
  }
  DeleteObject(bmp);
  DeleteDC(mem);
  ReleaseDC(nullptr, screen);
  return ok;
}

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_CREATE: {
      g_hwnd = hwnd;
      g_dpi = WindowDpi(hwnd);
      HINSTANCE inst = reinterpret_cast<LPCREATESTRUCTW>(lp)->hInstance;
      auto make = [&](const wchar_t* cls, int id, DWORD style) {
        return CreateWindowExW(0, cls, L"", WS_CHILD | WS_VISIBLE | style, 0, 0, 0, 0, hwnd,
                               reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)), inst, nullptr);
      };
      SetWindowTextW(make(L"STATIC", kTitle, SS_CENTER | SS_NOPREFIX), L"Rubato");
      make(L"STATIC", kStatus, SS_CENTER | SS_NOPREFIX | SS_ENDELLIPSIS);
      make(L"STATIC", kDetail, SS_CENTER | SS_NOPREFIX);
      for (int id : {kSecondary, kPrimary}) {
        SetWindowSubclass(make(L"BUTTON", id, BS_OWNERDRAW | WS_TABSTOP), ButtonProc, 1, 0);
      }
      ApplyTitleBar();
      UpdateFonts();
      ResizeForDpi();
      SetPhase(Phase::kWorking);
      return 0;
    }
    case WM_DPICHANGED: {
      g_dpi = HIWORD(wp);
      const RECT* r = reinterpret_cast<const RECT*>(lp);
      SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
      UpdateFonts();
      SetPhase(g_phase);
      return 0;
    }
    case WM_SETTINGCHANGE:
    case WM_SYSCOLORCHANGE:
      if (msg == WM_SYSCOLORCHANGE || (lp && wcscmp(reinterpret_cast<const wchar_t*>(lp), L"ImmersiveColorSet") == 0)) {
        LoadPalette();
        ApplyTitleBar();
        RedrawWindow(hwnd, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
      }
      return 0;
    case WM_ERASEBKGND:
      return 1;  // WM_PAINT fills the whole client area
    case WM_PAINT: {
      PAINTSTRUCT ps;
      HDC dc = BeginPaint(hwnd, &ps);
      PaintWindow(dc, ps.rcPaint);
      EndPaint(hwnd, &ps);
      return 0;
    }
    case WM_CTLCOLORSTATIC: {
      HDC dc = reinterpret_cast<HDC>(wp);
      int id = GetDlgCtrlID(reinterpret_cast<HWND>(lp));
      COLORREF color = g_pal.text;
      if (id == kStatus && g_phase == Phase::kError) color = g_pal.danger;
      if (id == kDetail && g_phase != Phase::kError) color = g_pal.muted;
      SetTextColor(dc, color);
      SetBkColor(dc, g_pal.canvas);
      return reinterpret_cast<LRESULT>(g_canvas_brush);
    }
    case WM_DRAWITEM:
      DrawButton(reinterpret_cast<const DRAWITEMSTRUCT*>(lp));
      return TRUE;
    case WM_COMMAND: {
      int id = LOWORD(wp);
      if (id == IDOK) {  // Enter presses the visible primary button
        if (!(GetWindowLongPtrW(GetDlgItem(hwnd, kPrimary), GWL_STYLE) & WS_VISIBLE)) return 0;
        id = kPrimary;
      }
      if (id == kPrimary) {
        if (g_phase == Phase::kError && !g_unsupported && !g_preview) {
          UiUpdate u;
          u.status = T(Msg::kChecking);
          Apply(u);
          StartWorker();
        } else {
          DestroyWindow(hwnd);
        }
      } else if (id == kSecondary || id == IDCANCEL) {
        RequestCancel();
      }
      return 0;
    }
    case WM_CLOSE:
      RequestCancel();
      return 0;
    case WM_APP_ASK:
      return AskToQuitRubato(hwnd);
    case WM_APP_UPDATE: {
      std::unique_ptr<UiUpdate> u(reinterpret_cast<UiUpdate*>(lp));
      bool final_update = u->cancelled || u->phase == Phase::kDone || u->phase == Phase::kError;
      if (final_update && g_worker) {
        WaitForSingleObject(g_worker, INFINITE);  // the worker posts this as its last act
        CloseHandle(g_worker);
        g_worker = nullptr;
      }
      if (u->cancelled) {
        DestroyWindow(hwnd);
        return 0;
      }
      if (g_cancel && !final_update) return 0;  // keep "Cancelling…" visible
      Apply(*u);
      if (u->phase == Phase::kError) MessageBeep(MB_ICONWARNING);
      return 0;
    }
    case WM_TIMER:
      if (wp == kAnimTimer) {
        if (g_bar_target < 0) {
          g_bar_phase = std::fmod(g_bar_phase + 1.0 / 90.0, 1.0);  // 1.5 s per sweep
        } else {
          g_bar_shown += (g_bar_target - g_bar_shown) * 0.18;
          if (std::fabs(g_bar_target - g_bar_shown) < 0.0005) g_bar_shown = g_bar_target;
        }
        UpdateAnimation();
      } else if (wp == kCloseTimer) {
        DestroyWindow(hwnd);
      } else if (wp == kShotTimer) {
        KillTimer(hwnd, kShotTimer);
        g_exit_code = SaveScreenshot(g_screenshot_path) ? 0 : 1;
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

// ---- Preview (screenshots of each state without network) ------------------------------------------

UiUpdate PreviewState(const std::wstring& state) {
  UiUpdate u;
  if (state == L"downloading") {
    u.status = Widen(TextWith(g_lang, Msg::kDownloading, "version", "0.1.43"));
    u.permille = 349;
    u.detail = Widen(FormatDownloadProgress(129394278, 370646402, 8598323));
  } else if (state == L"verifying") {
    u.status = T(Msg::kVerifying);
  } else if (state == L"installing") {
    u.phase = Phase::kInstalling;
    u.status = T(Msg::kInstalling);
  } else if (state == L"done") {
    u.phase = Phase::kDone;
  } else if (state == L"error") {
    u.phase = Phase::kError;
    u.status = T(Msg::kErrHashMismatch);
  } else if (state == L"unsupported") {
    g_unsupported = true;
    u.phase = Phase::kError;
    u.status = T(Msg::kUnsupportedArch);
  } else {
    u.status = T(Msg::kChecking);
  }
  return u;
}

// ---- Self-test (CI smoke check on windows-latest) ------------------------------------------------

HANDLE g_out = nullptr;
void Print(const std::string& s) {
  DWORD n = 0;
  WriteFile(g_out, s.data(), static_cast<DWORD>(s.size()), &n, nullptr);
}

int SelfTest() {
  g_out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (!g_out || g_out == INVALID_HANDLE_VALUE) {
    AttachConsole(ATTACH_PARENT_PROCESS);
    g_out = CreateFileW(L"CONOUT$", GENERIC_WRITE, FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
  }
  int failures = 0;
  auto check = [&](bool ok, const std::string& what) {
    Print(std::string(ok ? "ok   " : "FAIL ") + what + "\r\n");
    failures += ok ? 0 : 1;
  };
  check(HostRunsX64(), "host can run x64 Rubato");
  check(Widen(Text(Lang::kKorean, Msg::kChecking)).size() > 4, "UTF-8 text tables convert");

  // SHA-512("abc") through BCrypt via a temp file, as the real flow reads it.
  wchar_t tmp[MAX_PATH + 1] = {}, path[MAX_PATH + 1] = {};
  GetTempPathW(MAX_PATH + 1, tmp);
  GetTempFileNameW(tmp, L"rbt", 0, path);
  HANDLE f = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_FLAG_DELETE_ON_CLOSE, nullptr);
  DWORD n = 0;
  WriteFile(f, "abc", 3, &n, nullptr);
  SetFilePointer(f, 0, nullptr, FILE_BEGIN);
  uint8_t digest[64] = {};
  std::atomic<bool> never{false};
  bool hashed = Sha512File(f, digest, never);
  CloseHandle(f);
  check(hashed && Sha512Matches(digest, 64, "3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw=="),
        "BCrypt SHA-512 matches FIPS 180-2 vector");

  HttpClient http;
  uint32_t error = 0;
  check(http.Open(&error), "WinHTTP session (error " + Code(error) + ")");
  std::string body, url;
  std::vector<std::string> chain;
  HttpResult r = http.Get(
      kFeedUrl, nullptr, &chain, [](uint32_t, uint64_t, uint64_t) { return true; },
      [&](const uint8_t* d, size_t len) { return body.append(reinterpret_cast<const char*>(d), len), true; }, never);
  check(r.kind == HttpResult::kOk, "fetch latest.yml (kind " + Code(r.kind) + ", code " + Code(r.code) + ", " +
                                       Code(static_cast<uint32_t>(chain.size())) + " URLs)");
  ReleaseFeed feed;
  std::string parse_error;
  check(ParseLatestYml(body, &feed, &parse_error), "parse latest.yml: version " + feed.version + " " + parse_error);
  check(InstallerUrl(chain, feed, &url), "installer URL " + url);

  // First byte of the installer: proves the URL is right and the size matches without 370 MB.
  uint64_t total = 0;
  uint32_t status = 0;
  std::vector<std::string> binary_chain;
  r = http.Get(
      url, L"Range: bytes=0-0", &binary_chain,
      [&](uint32_t s, uint64_t, uint64_t range_total) { return status = s, total = range_total, true; },
      [](const uint8_t*, size_t) { return true; }, never);
  check(r.kind == HttpResult::kOk && status == 206 && total == feed.size,
        "installer serves " + std::to_string(total) + " bytes, feed says " + std::to_string(feed.size));
  Print(failures == 0 ? "self-test passed\r\n" : "self-test FAILED\r\n");
  return failures == 0 ? 0 : 1;
}

}  // namespace

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE, PWSTR, int show) {
  // Load DLLs only from System32: this exe usually runs from Downloads, where a planted DLL would
  // otherwise be found first. Delay-loaded imports (see build.ps1) resolve through this too.
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);

  g_lang = LangFromLangId(GetUserDefaultUILanguage());
  std::wstring preview;
  for (int i = 1; i < __argc; ++i) {
    std::wstring arg = __wargv[i], next = i + 1 < __argc ? __wargv[i + 1] : L"";
    if (arg == L"--self-test") return SelfTest();
    if (arg == L"--preview") preview = next;
    if (arg == L"--lang") g_lang = next == L"ko" ? Lang::kKorean : Lang::kEnglish;
    if (arg == L"--theme") g_theme_override = next == L"dark" ? 1 : 0;
    if (arg == L"--screenshot") g_screenshot_path = next;
  }

  HANDLE mutex = nullptr;
  if (preview.empty()) {
    mutex = CreateMutexW(nullptr, FALSE, L"Local\\RubatoOnlineInstaller");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
      if (HWND other = FindWindowW(kWindowClass, nullptr)) SetForegroundWindow(other);
      return 0;
    }
  }

  Gdiplus::GdiplusStartupInput gdiplus_input;
  ULONG_PTR gdiplus_token = 0;
  Gdiplus::GdiplusStartup(&gdiplus_token, &gdiplus_input, nullptr);
  INITCOMMONCONTROLSEX icc = {sizeof icc, ICC_STANDARD_CLASSES};
  InitCommonControlsEx(&icc);
  LoadPalette();

  WNDCLASSEXW wc = {};
  wc.cbSize = sizeof wc;
  wc.lpfnWndProc = WndProc;
  wc.hInstance = inst;
  LoadIconWithScaleDown(inst, MAKEINTRESOURCEW(IDI_APP), GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), &wc.hIcon);
  LoadIconWithScaleDown(inst, MAKEINTRESOURCEW(IDI_APP), GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), &wc.hIconSm);
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.lpszClassName = kWindowClass;
  RegisterClassExW(&wc);
  HWND hwnd = CreateWindowExW(0, kWindowClass, T(Msg::kWindowTitle).c_str(),
                              WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN, CW_USEDEFAULT,
                              CW_USEDEFAULT, 440, 340, nullptr, nullptr, inst, nullptr);
  if (!hwnd) return 1;

  if (!preview.empty()) {
    g_preview = true;
    Apply(PreviewState(preview));
    g_bar_shown = std::max(0.0, g_bar_target);  // show the value, not the easing toward it
    KillTimer(hwnd, kCloseTimer);
    if (!g_screenshot_path.empty()) SetTimer(hwnd, kShotTimer, 800, nullptr);
  } else if (!HostRunsX64()) {
    Apply(PreviewState(L"unsupported"));
  }
  ShowWindow(hwnd, show);
  UpdateWindow(hwnd);
  if (preview.empty() && !g_unsupported) StartWorker();

  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    if (!IsDialogMessageW(hwnd, &msg)) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
  }
  if (g_worker) {  // closed mid-run (should not happen): stop the worker so its cleanup runs
    g_cancel = true;
    WaitForSingleObject(g_worker, 30000);
  }
  Gdiplus::GdiplusShutdown(gdiplus_token);
  if (mutex) CloseHandle(mutex);
  return g_exit_code;
}
