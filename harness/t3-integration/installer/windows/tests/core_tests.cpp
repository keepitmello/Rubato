// Unit tests for the platform-independent installer core. Builds with clang++/g++/cl (C++17).
//   core_tests                         run the unit tests
//   core_tests --feed <file> <url>...  parse a fetched latest.yml with its redirect chain (first
//                                      URL requested first) and print the resolved installer URL
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "../src/core/feed.h"
#include "../src/core/text.h"

using namespace rubato;

static int g_failed = 0, g_checks = 0;
#define CHECK(cond)                                                     \
  do {                                                                  \
    ++g_checks;                                                         \
    if (!(cond)) {                                                      \
      ++g_failed;                                                       \
      std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
    }                                                                   \
  } while (0)
#define CHECK_EQ(a, b) CHECK((a) == (b))

static const char* kSha = "QEp3K61hiK6+HN9iI0JPVB8pvaGH6hlsMyHg/rB67NYoIQya50TDYeghFXvG9Ks+eqDWCCvinQB0Zr2Gzr6VxA==";

// latest.yml exactly as published for v0.1.43.
static const char* kLive =
    "version: 0.1.43\n"
    "files:\n"
    "  - url: Rubato-0.1.43-x64.exe\n"
    "    sha512: QEp3K61hiK6+HN9iI0JPVB8pvaGH6hlsMyHg/rB67NYoIQya50TDYeghFXvG9Ks+eqDWCCvinQB0Zr2Gzr6VxA==\n"
    "    size: 370646402\n"
    "path: Rubato-0.1.43-x64.exe\n"
    "sha512: QEp3K61hiK6+HN9iI0JPVB8pvaGH6hlsMyHg/rB67NYoIQya50TDYeghFXvG9Ks+eqDWCCvinQB0Zr2Gzr6VxA==\n"
    "releaseDate: '2026-12-09T03:58:12.115Z'\n";

static std::string WithPath(const std::string& path_line) {
  return std::string("version: 0.1.43\nfiles:\n  - url: X.exe\n    sha512: ") + kSha +
         "\n    size: 10\n" + path_line + "\nsha512: " + kSha + "\n";
}

static bool Parses(const std::string& yml, ReleaseFeed* feed = nullptr, std::string* err = nullptr) {
  ReleaseFeed f;
  std::string e;
  bool ok = ParseLatestYml(yml, &f, &e);
  if (feed) *feed = f;
  if (err) *err = e;
  return ok;
}

static void TestParseLive() {
  ReleaseFeed f;
  std::string err;
  CHECK(Parses(kLive, &f, &err));
  CHECK_EQ(f.version, "0.1.43");
  CHECK_EQ(f.path, "Rubato-0.1.43-x64.exe");
  CHECK_EQ(f.sha512, kSha);
  CHECK_EQ(f.size, 370646402ull);

  // CRLF, BOM, document marker, comments and quoting styles.
  std::string crlf = "\xEF\xBB\xBF---\r\n# feed\r\nversion: \"0.2.0\"\r\nfiles:\r\n  -\r\n    url: 'Rubato-0.2.0-x64.exe'\r\n"
                     "    sha512: " + std::string(kSha) + "  # digest\r\n    size: 42\r\npath: \"Rubato-0.2.0-x64.exe\"\r\n"
                     "sha512: '" + kSha + "'\r\nreleaseDate: '2027-01-01T00:00:00Z'\r\n";
  CHECK(Parses(crlf, &f, &err));
  CHECK_EQ(f.version, "0.2.0");
  CHECK_EQ(f.path, "Rubato-0.2.0-x64.exe");
  CHECK_EQ(f.size, 42ull);

  // Multiple files: size comes from the entry matching `path`, not the first one.
  std::string multi = std::string("version: 1.0.0\nfiles:\n  - url: Rubato-1.0.0-arm64.exe\n    sha512: ") + kSha +
                      "\n    size: 5\n  - url: Rubato-1.0.0-x64.exe\n    sha512: " + kSha +
                      "\n    size: 7\n    blockMapSize: 9\npath: Rubato-1.0.0-x64.exe\nsha512: " + kSha + "\n";
  CHECK(Parses(multi, &f));
  CHECK_EQ(f.size, 7ull);

  // `path` missing: first .exe of files[] is used, sha from the entry.
  std::string nopath = std::string("version: 1.0.0\nfiles:\n  - url: Rubato-1.0.0-x64.exe\n    sha512: ") + kSha + "\n    size: 7\n";
  CHECK(Parses(nopath, &f));
  CHECK_EQ(f.path, "Rubato-1.0.0-x64.exe");
  CHECK_EQ(f.sha512, kSha);

  // Single-quoted escape.
  std::string q = WithPath("path: 'X.exe'");
  CHECK(Parses(q, &f));
  CHECK_EQ(f.path, "X.exe");
}

static void TestParseErrors() {
  std::string err;
  CHECK(!Parses("", nullptr, &err));
  CHECK_EQ(err, "version missing");
  CHECK(!Parses(std::string(kLive).replace(0, 15, "version: 0.1.43; rm -rf"), nullptr, &err));
  // sha512 not 64 bytes / not base64.
  CHECK(!Parses(WithPath("path: X.exe").replace(WithPath("path: X.exe").rfind(kSha), 88, "AAAA"), nullptr, &err));
  CHECK(!Parses(std::string("version: 1.0.0\npath: X.exe\nsha512: ") + kSha + "\n", nullptr, &err));
  CHECK_EQ(err, "size missing");
  // size zero / not a number / over the cap.
  std::string base = std::string("version: 1.0.0\nfiles:\n  - url: X.exe\n    size: ");
  CHECK(!Parses(base + "0\npath: X.exe\nsha512: " + kSha + "\n"));
  CHECK(!Parses(base + "12abc\npath: X.exe\nsha512: " + kSha + "\n"));
  CHECK(!Parses(base + "99999999999\npath: X.exe\nsha512: " + kSha + "\n"));
  // Conflicting digest between files[] and top level.
  std::string other = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";
  CHECK(!Parses(base + "10\n    sha512: " + other + "\npath: X.exe\nsha512: " + kSha + "\n", nullptr, &err));
  CHECK_EQ(err, "sha512 differs between path and files");
  // Unterminated quote, garbage line.
  CHECK(!Parses("version: '1.0.0\n"));
  CHECK(!Parses("<html>rate limited</html>\n"));
}

static void TestPathTraversal() {
  const char* bad[] = {"../Rubato.exe", "..\\Rubato.exe", "sub/Rubato.exe", "sub\\Rubato.exe", "C:Rubato.exe",
                       "C:\\Windows\\evil.exe", "/etc/evil.exe", "Rubato.exe:stream", "%2e%2e%2fevil.exe",
                       "Rubato .exe", "Rubato.dll", "Rubato.exe.zip", ".exe", ".hidden.exe", "-S.exe",
                       "CON.exe", "nul.exe", "Rubato\x01.exe", "Rubato\xC3\xA9.exe", "a..b.exe", ""};
  for (const char* name : bad) {
    CHECK(!IsSafeInstallerFileName(name));
    if (*name) CHECK(!Parses(WithPath(std::string("path: '") + name + "'")));
  }
  CHECK(IsSafeInstallerFileName("Rubato-0.1.43-x64.exe"));
  CHECK(IsSafeInstallerFileName("Rubato_Setup+beta.1.EXE"));
  CHECK(!IsSafeInstallerFileName(std::string(200, 'a') + ".exe"));
  CHECK(IsSafeVersion("0.1.43"));
  CHECK(IsSafeVersion("1.0.0-beta.2+build.5"));
  CHECK(!IsSafeVersion("v1.0"));
  CHECK(!IsSafeVersion("1.0 && calc"));
}

static void TestUrls() {
  std::string out;
  Url u;
  CHECK(ParseUrl("HTTPS://GitHub.com:8443/a/b?x=1#frag", &u));
  CHECK_EQ(u.host, "github.com");
  CHECK_EQ(u.port, 8443);
  CHECK_EQ(u.path, "/a/b?x=1");
  CHECK(ParseUrl("https://github.com", &u));
  CHECK_EQ(u.path, "/");
  CHECK(!ParseUrl("ftp://github.com/x", &u));
  CHECK(!ParseUrl("https://user@evil.com/x", &u));
  CHECK(!ParseUrl("https://github.com:0/x", &u));
  CHECK(!ParseUrl("github.com/x", &u));

  const std::string base = "https://github.com/keepitmello/Rubato/releases/download/v0.1.43/latest.yml";
  CHECK(ResolveUrl(base, "Rubato-0.1.43-x64.exe", &out));
  CHECK_EQ(out, "https://github.com/keepitmello/Rubato/releases/download/v0.1.43/Rubato-0.1.43-x64.exe");
  CHECK(ResolveUrl(base, "/keepitmello/Rubato/releases/download/v0.1.44/latest.yml", &out));
  CHECK_EQ(out, "https://github.com/keepitmello/Rubato/releases/download/v0.1.44/latest.yml");
  CHECK(ResolveUrl(base, "//objects.example.com/blob?sig=1", &out));
  CHECK_EQ(out, "https://objects.example.com/blob?sig=1");
  CHECK(ResolveUrl(base, "https://release-assets.githubusercontent.com/x?a=b%3D", &out));
  CHECK_EQ(out, "https://release-assets.githubusercontent.com/x?a=b%3D");
  CHECK(ResolveUrl(base, "../v0.1.42/./a.exe", &out));
  CHECK_EQ(out, "https://github.com/keepitmello/Rubato/releases/download/v0.1.42/a.exe");
  CHECK(ResolveUrl("https://h/a/b?q=1", "?q=2", &out));
  CHECK_EQ(out, "https://h/a/b?q=2");
  CHECK(ResolveUrl("https://h/a/b?q=1", "c.exe", &out));
  CHECK_EQ(out, "https://h/a/c.exe");
  CHECK(ResolveUrl("https://h/a/b", "../../../x", &out));
  CHECK_EQ(out, "https://h/x");
  CHECK(!ResolveUrl("https://h/a", "has space", &out));
  CHECK(!ResolveUrl("not a url", "x", &out));
}

static void TestFeedBase() {
  // The live chain as observed: latest alias -> tagged release -> signed storage URL.
  std::vector<std::string> chain = {
      kFeedUrl,
      "https://github.com/keepitmello/Rubato/releases/download/v0.1.43/latest.yml",
      "https://release-assets.githubusercontent.com/github-production-release-asset/1351079201/"
      "dc5b27c2?sp=r&sv=2018-11-09&rscd=attachment%3B+filename%3Dlatest.yml&sig=abc%3D"};
  CHECK_EQ(FeedBaseUrl(chain), chain[1]);
  ReleaseFeed feed;
  CHECK(Parses(kLive, &feed));
  std::string url;
  CHECK(InstallerUrl(chain, feed, &url));
  CHECK_EQ(url, "https://github.com/keepitmello/Rubato/releases/download/v0.1.43/Rubato-0.1.43-x64.exe");
  // No redirect at all: the alias directory still works.
  CHECK(InstallerUrl({kFeedUrl}, feed, &url));
  CHECK_EQ(url, "https://github.com/keepitmello/Rubato/releases/latest/download/Rubato-0.1.43-x64.exe");
  // A mirror without /releases/download/ falls back to the final URL's directory.
  CHECK(InstallerUrl({"https://mirror.example/rubato/latest.yml"}, feed, &url));
  CHECK_EQ(url, "https://mirror.example/rubato/Rubato-0.1.43-x64.exe");
  // Plain http base is refused; unsafe names never become URLs.
  CHECK(!InstallerUrl({"http://mirror.example/rubato/latest.yml"}, feed, &url));
  ReleaseFeed evil = feed;
  evil.path = "../../evil.exe";
  CHECK(!InstallerUrl(chain, evil, &url));
  CHECK(!InstallerUrl({}, feed, &url));
}

static void TestBase64AndHash() {
  std::vector<uint8_t> out;
  CHECK(Base64Decode("TWFu", &out));
  CHECK_EQ(std::string(out.begin(), out.end()), "Man");
  CHECK(Base64Decode("TWE=", &out));
  CHECK_EQ(std::string(out.begin(), out.end()), "Ma");
  CHECK(Base64Decode("TQ==", &out));
  CHECK_EQ(std::string(out.begin(), out.end()), "M");
  CHECK(!Base64Decode("TQ=", &out));
  CHECK(!Base64Decode("TR==", &out));  // non-canonical trailing bits
  CHECK(!Base64Decode("T$==", &out));
  CHECK(!Base64Decode("", &out));
  CHECK(Base64Decode(kSha, &out));
  CHECK_EQ(out.size(), 64u);

  // SHA-512("abc") from FIPS 180-2, base64-encoded as electron-builder writes it.
  const char* abc_b64 = "3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw==";
  const uint8_t abc[64] = {0xdd, 0xaf, 0x35, 0xa1, 0x93, 0x61, 0x7a, 0xba, 0xcc, 0x41, 0x73, 0x49, 0xae, 0x20, 0x41,
                           0x31, 0x12, 0xe6, 0xfa, 0x4e, 0x89, 0xa9, 0x7e, 0xa2, 0x0a, 0x9e, 0xee, 0xe6, 0x4b, 0x55,
                           0xd3, 0x9a, 0x21, 0x92, 0x99, 0x2a, 0x27, 0x4f, 0xc1, 0xa8, 0x36, 0xba, 0x3c, 0x23, 0xa3,
                           0xfe, 0xeb, 0xbd, 0x45, 0x4d, 0x44, 0x23, 0x64, 0x3c, 0xe8, 0x0e, 0x2a, 0x9a, 0xc9, 0x4f,
                           0xa5, 0x4c, 0xa4, 0x9f};
  CHECK(Sha512Matches(abc, 64, abc_b64));
  uint8_t flipped[64];
  std::memcpy(flipped, abc, 64);
  flipped[63] ^= 1;
  CHECK(!Sha512Matches(flipped, 64, abc_b64));
  CHECK(!Sha512Matches(abc, 63, abc_b64));
  CHECK(!Sha512Matches(abc, 64, "TWFu"));
}

static void TestFormatting() {
  CHECK_EQ(FormatMegabytes(0), "0.0 MB");
  CHECK_EQ(FormatMegabytes(370646402), "353.5 MB");
  CHECK_EQ(FormatMegabytes(1024 * 1024), "1.0 MB");
  CHECK_EQ(PercentOf(0, 0), 0);
  CHECK_EQ(PercentOf(50, 200), 25);
  CHECK_EQ(PercentOf(199, 200), 99);
  CHECK_EQ(PercentOf(300, 200), 100);
  CHECK_EQ(PercentOf(370646401ull, 370646402ull), 99);
  CHECK_EQ(PercentOf(4000000000ull, 4294967296ull), 93);  // no 32-bit overflow
  CHECK_EQ(FormatDownloadProgress(129394278, 370646402, 0), "123.4 / 353.5 MB \xC2\xB7 34%");
  CHECK_EQ(FormatDownloadProgress(129394278, 370646402, 8598323), "123.4 / 353.5 MB \xC2\xB7 34% \xC2\xB7 8.2 MB/s");
}

static void TestHandoff() {
  // A Korean user name and a space in %TEMP% must stay one quoted argument.
  const std::string exe = "C:\\Users\\\xEA\xB9\x80 \xEC\xB2\xA0\\AppData\\Local\\Temp\\RubatoInstaller-42\\Rubato-0.1.43-x64.exe";
  CHECK_EQ(InstallerCommandLine(exe), "\"" + exe + "\" /S --force-run");
  CHECK_EQ(TempFolderName(4242), "RubatoInstaller-4242");
}

static void TestText() {
  CHECK(LangFromLangId(0x0412) == Lang::kKorean);
  CHECK(LangFromLangId(0x0409) == Lang::kEnglish);
  CHECK(LangFromLangId(0x0411) == Lang::kEnglish);
  CHECK_EQ(TextWith(Lang::kEnglish, Msg::kDownloading, "version", "0.1.43"), "Downloading Rubato 0.1.43\xE2\x80\xA6");
  CHECK_EQ(TextWith(Lang::kKorean, Msg::kDownloading, "version", "0.1.43"),
           "Rubato 0.1.43 \xEB\x8B\xA4\xEC\x9A\xB4\xEB\xA1\x9C\xEB\x93\x9C\xED\x95\x98\xEB\x8A\x94 \xEC\xA4\x91\xE2\x80\xA6");
  CHECK(TextWith(Lang::kKorean, Msg::kErrHttp, "detail", "503").find("HTTP 503") != std::string::npos);
  // Every message exists in both languages, and Korean never falls back to English.
  for (int m = 0; m <= static_cast<int>(Msg::kDone); ++m) {
    CHECK(std::strcmp(Text(Lang::kEnglish, static_cast<Msg>(m)), Text(Lang::kKorean, static_cast<Msg>(m))) != 0);
    CHECK(std::strlen(Text(Lang::kEnglish, static_cast<Msg>(m))) > 0);
    CHECK(std::strlen(Text(Lang::kKorean, static_cast<Msg>(m))) > 0);
  }
  CHECK(InstallerExitMessage(0) == Msg::kDone);
  CHECK(InstallerExitMessage(1) == Msg::kErrInstallerCancelled);
  CHECK(InstallerExitMessage(2) == Msg::kErrInstallerAborted);
  CHECK(InstallerExitMessage(5) == Msg::kErrInstallerFailed);
}

static int FeedMode(int argc, char** argv) {
  std::ifstream in(argv[2], std::ios::binary);
  std::stringstream ss;
  ss << in.rdbuf();
  std::vector<std::string> chain(argv + 3, argv + argc);
  ReleaseFeed feed;
  std::string err, url;
  if (!ParseLatestYml(ss.str(), &feed, &err)) {
    std::fprintf(stderr, "parse failed: %s\n", err.c_str());
    return 1;
  }
  if (!InstallerUrl(chain, feed, &url)) {
    std::fprintf(stderr, "could not resolve installer URL\n");
    return 1;
  }
  std::printf("version=%s\npath=%s\nsize=%llu\nsha512=%s\nbase=%s\nurl=%s\n", feed.version.c_str(), feed.path.c_str(),
              static_cast<unsigned long long>(feed.size), feed.sha512.c_str(), FeedBaseUrl(chain).c_str(), url.c_str());
  return 0;
}

int main(int argc, char** argv) {
  if (argc >= 4 && std::strcmp(argv[1], "--feed") == 0) return FeedMode(argc, argv);
  TestParseLive();
  TestParseErrors();
  TestPathTraversal();
  TestUrls();
  TestFeedBase();
  TestBase64AndHash();
  TestFormatting();
  TestHandoff();
  TestText();
  std::printf("%d checks, %d failed\n", g_checks, g_failed);
  return g_failed == 0 ? 0 : 1;
}
