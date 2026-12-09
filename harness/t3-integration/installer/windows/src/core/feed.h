// Platform-independent core of the Rubato Windows online installer: release feed parsing,
// URL handling, file name safety, SHA-512 comparison and progress formatting. No Win32 here,
// so tests/core_tests.cpp builds and runs it with any C++17 compiler.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace rubato {

constexpr const char* kFeedUrl = "https://github.com/keepitmello/Rubato/releases/latest/download/latest.yml";
constexpr uint64_t kMaxInstallerBytes = 4ull * 1024 * 1024 * 1024;  // sanity cap on `size`

struct ReleaseFeed {
  std::string version;  // "0.1.43"
  std::string path;     // "Rubato-0.1.43-x64.exe", already checked by IsSafeInstallerFileName
  std::string sha512;   // base64 of 64 bytes
  uint64_t size = 0;    // bytes, from the files[] entry whose url equals path
};

// Parses electron-builder's latest.yml. On failure returns false and a short English reason.
bool ParseLatestYml(const std::string& text, ReleaseFeed* out, std::string* error);

// A bare file name that is safe to join to the temp directory and to a release URL.
bool IsSafeInstallerFileName(const std::string& name);
bool IsSafeVersion(const std::string& version);

struct Url {
  std::string scheme;  // lower-case "https" or "http"
  std::string host;    // lower-case
  uint16_t port = 0;   // explicit or scheme default
  std::string path;    // starts with '/', includes "?query" when present; fragment dropped
};

bool ParseUrl(const std::string& text, Url* out);
std::string FormatUrl(const Url& url);
// RFC 3986 reference resolution (absolute, scheme-relative, absolute-path, relative, query-only).
bool ResolveUrl(const std::string& base, const std::string& reference, std::string* out);

// The feed is fetched through redirects: /releases/latest/download/latest.yml ->
// /releases/download/vX.Y.Z/latest.yml -> a signed storage URL. The installer named in the
// feed lives next to the tagged hop, so pinning to that hop keeps feed and binary from the
// same release even if a newer release is published mid-download. Returns the last URL in
// the chain under "/releases/download/", or the final URL when no hop matches.
std::string FeedBaseUrl(const std::vector<std::string>& redirect_chain);
bool InstallerUrl(const std::vector<std::string>& redirect_chain, const ReleaseFeed& feed,
                  std::string* out);

bool Base64Decode(const std::string& text, std::vector<uint8_t>* out);
// True when `digest` (raw 64 bytes) equals the base64 SHA-512 from the feed. Constant time.
bool Sha512Matches(const uint8_t* digest, size_t digest_len, const std::string& expected_base64);

// Handoff to the inner one-click NSIS installer. `/S` keeps NSIS's own window hidden (this
// program shows progress); `--force-run` makes NSIS start Rubato as the signed-in user once the
// install finishes, the same switches electron-updater uses. So this program never starts Rubato.
std::string InstallerCommandLine(const std::string& exe_path);
// Per-run download folder name under %TEMP%.
std::string TempFolderName(uint32_t pid);

// "12.3 MB" (MiB, one decimal) and 0..100 integer percent.
std::string FormatMegabytes(uint64_t bytes);
int PercentOf(uint64_t done, uint64_t total);
// "123.4 / 353.5 MB · 35% · 8.2 MB/s" (speed omitted when bytes_per_second == 0).
std::string FormatDownloadProgress(uint64_t done, uint64_t total, uint64_t bytes_per_second);

}  // namespace rubato
