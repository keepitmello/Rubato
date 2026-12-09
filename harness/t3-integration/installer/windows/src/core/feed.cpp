#include "feed.h"

#include <cstdio>
#include <cstring>

namespace rubato {
namespace {

std::string Trim(const std::string& s) {
  size_t b = 0, e = s.size();
  while (b < e && (s[b] == ' ' || s[b] == '\t' || s[b] == '\r')) ++b;
  while (e > b && (s[e - 1] == ' ' || s[e - 1] == '\t' || s[e - 1] == '\r')) --e;
  return s.substr(b, e - b);
}

std::string Lower(std::string s) {
  for (char& c : s) if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  return s;
}

bool EndsWithNoCase(const std::string& s, const char* suffix) {
  size_t n = std::strlen(suffix);
  return s.size() >= n && Lower(s.substr(s.size() - n)) == suffix;
}

// YAML scalar: 'single' ('' escapes '), "double" (\" \\ escapes), or plain with " #" comment.
bool ParseScalar(const std::string& raw, std::string* out) {
  std::string v = Trim(raw);
  if (!v.empty() && (v[0] == '\'' || v[0] == '"')) {
    char q = v[0];
    std::string r;
    size_t i = 1;
    for (; i < v.size(); ++i) {
      char c = v[i];
      if (q == '\'' && c == '\'') {
        if (i + 1 < v.size() && v[i + 1] == '\'') { r += '\''; ++i; continue; }
        break;
      }
      if (q == '"' && c == '\\' && i + 1 < v.size()) { r += v[++i]; continue; }
      if (q == '"' && c == '"') break;
      r += c;
    }
    if (i >= v.size()) return false;  // unterminated
    std::string rest = Trim(v.substr(i + 1));
    if (!rest.empty() && rest[0] != '#') return false;
    *out = r;
    return true;
  }
  size_t hash = v.find(" #");
  if (hash != std::string::npos) v = Trim(v.substr(0, hash));
  if (!v.empty() && v[0] == '#') v.clear();
  *out = v;
  return true;
}

bool ParseSize(const std::string& s, uint64_t* out) {
  if (s.empty() || s.size() > 19) return false;
  uint64_t v = 0;
  for (char c : s) {
    if (c < '0' || c > '9') return false;
    v = v * 10 + static_cast<uint64_t>(c - '0');
  }
  *out = v;
  return true;
}

// Splits "key: value" at the first ": " (or trailing ':'). Returns false when not a mapping line.
bool SplitKey(const std::string& line, std::string* key, std::string* value) {
  size_t colon = line.find(':');
  if (colon == std::string::npos || colon == 0) return false;
  if (colon + 1 < line.size() && line[colon + 1] != ' ' && line[colon + 1] != '\t') return false;
  *key = Trim(line.substr(0, colon));
  *value = line.substr(colon + 1);
  return !key->empty();
}

struct FileEntry {
  std::string url, sha512, size;
};

int Base64Value(char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

std::string Fixed1(double v) {
  char buf[32];
  std::snprintf(buf, sizeof buf, "%.1f", v);
  return buf;
}

}  // namespace

bool IsSafeVersion(const std::string& v) {
  if (v.empty() || v.size() > 64 || v[0] < '0' || v[0] > '9') return false;
  for (char c : v) {
    bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
              c == '.' || c == '-' || c == '+';
    if (!ok) return false;
  }
  return true;
}

bool IsSafeInstallerFileName(const std::string& name) {
  if (name.empty() || name.size() > 128 || name[0] == '.' || name[0] == '-') return false;
  if (name.find("..") != std::string::npos) return false;
  for (char c : name) {
    bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
              c == '.' || c == '-' || c == '_' || c == '+';
    if (!ok) return false;  // rejects '/', '\\', ':', '%', spaces, control and non-ASCII bytes
  }
  if (!EndsWithNoCase(name, ".exe") || name.size() == 4) return false;
  // Windows reserved device names (CON, NUL, COM1...) cannot carry ".exe" safely either.
  std::string stem = Lower(name.substr(0, name.find('.')));
  static const char* kReserved[] = {"con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5",
                                    "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4",
                                    "lpt5", "lpt6", "lpt7", "lpt8", "lpt9"};
  for (const char* r : kReserved) if (stem == r) return false;
  return true;
}

bool ParseLatestYml(const std::string& input, ReleaseFeed* out, std::string* error) {
  auto fail = [&](const std::string& why) { if (error) *error = why; return false; };
  std::string text = input;
  if (text.size() >= 3 && static_cast<unsigned char>(text[0]) == 0xEF &&
      static_cast<unsigned char>(text[1]) == 0xBB && static_cast<unsigned char>(text[2]) == 0xBF) {
    text.erase(0, 3);
  }
  if (text.size() > 64 * 1024) return fail("feed is too large");

  std::string version, path, sha512;
  std::vector<FileEntry> files;
  bool in_files = false;
  size_t pos = 0;
  while (pos <= text.size()) {
    size_t nl = text.find('\n', pos);
    std::string line = text.substr(pos, nl == std::string::npos ? std::string::npos : nl - pos);
    pos = nl == std::string::npos ? text.size() + 1 : nl + 1;
    if (!line.empty() && line.back() == '\r') line.pop_back();
    std::string trimmed = Trim(line);
    if (trimmed.empty() || trimmed[0] == '#') continue;

    bool indented = line[0] == ' ' || line[0] == '\t';
    std::string key, raw, value;
    if (!indented) {
      in_files = false;
      if (trimmed == "---") continue;
      if (!SplitKey(line, &key, &raw)) return fail("unexpected line: " + trimmed.substr(0, 40));
      if (!ParseScalar(raw, &value)) return fail("bad value for " + key);
      if (key == "files") {
        if (!value.empty()) return fail("files must be a list");
        in_files = true;
      } else if (key == "version") version = value;
      else if (key == "path") path = value;
      else if (key == "sha512") sha512 = value;
      continue;
    }
    if (!in_files) continue;  // nested data under keys we do not use
    bool new_item = trimmed[0] == '-';
    if (new_item) {
      files.emplace_back();
      trimmed = Trim(trimmed.substr(1));
      if (trimmed.empty()) continue;
    }
    if (files.empty()) return fail("files entry without '-'");
    if (!SplitKey(trimmed, &key, &raw) || !ParseScalar(raw, &value)) continue;
    if (key == "url") files.back().url = value;
    else if (key == "sha512") files.back().sha512 = value;
    else if (key == "size") files.back().size = value;
  }

  if (version.empty()) return fail("version missing");
  if (!IsSafeVersion(version)) return fail("version has unexpected characters");

  const FileEntry* entry = nullptr;
  if (path.empty()) {
    for (const FileEntry& f : files) if (EndsWithNoCase(f.url, ".exe")) { entry = &f; break; }
    if (!entry) return fail("path missing");
    path = entry->url;
  } else {
    for (const FileEntry& f : files) if (f.url == path) { entry = &f; break; }
  }
  if (!IsSafeInstallerFileName(path)) return fail("unsafe installer file name");
  if (sha512.empty() && entry) sha512 = entry->sha512;
  if (entry && !entry->sha512.empty() && entry->sha512 != sha512) return fail("sha512 differs between path and files");
  std::vector<uint8_t> digest;
  if (!Base64Decode(sha512, &digest) || digest.size() != 64) return fail("sha512 is not a base64 SHA-512");
  if (!entry || entry->size.empty()) return fail("size missing");
  uint64_t size = 0;
  if (!ParseSize(entry->size, &size) || size == 0 || size > kMaxInstallerBytes) return fail("size invalid");

  out->version = version;
  out->path = path;
  out->sha512 = sha512;
  out->size = size;
  return true;
}

bool ParseUrl(const std::string& text, Url* out) {
  size_t sep = text.find("://");
  if (sep == std::string::npos) return false;
  Url u;
  u.scheme = Lower(text.substr(0, sep));
  if (u.scheme != "https" && u.scheme != "http") return false;
  size_t host_start = sep + 3;
  size_t path_start = text.find_first_of("/?#", host_start);
  std::string authority = text.substr(host_start, path_start == std::string::npos ? std::string::npos : path_start - host_start);
  if (authority.empty() || authority.find('@') != std::string::npos) return false;
  for (char c : authority) if (static_cast<unsigned char>(c) <= ' ' || c == '\\') return false;
  u.port = u.scheme == "https" ? 443 : 80;
  size_t colon = authority.rfind(':');
  if (colon != std::string::npos && authority.find(']') == std::string::npos) {
    uint64_t port = 0;
    if (!ParseSize(authority.substr(colon + 1), &port) || port == 0 || port > 65535) return false;
    u.port = static_cast<uint16_t>(port);
    authority.resize(colon);
  }
  u.host = Lower(authority);
  if (u.host.empty()) return false;
  std::string rest = path_start == std::string::npos ? "" : text.substr(path_start);
  size_t frag = rest.find('#');
  if (frag != std::string::npos) rest.resize(frag);
  for (char c : rest) if (static_cast<unsigned char>(c) <= ' ') return false;
  if (rest.empty() || rest[0] != '/') rest = "/" + rest;
  u.path = rest;
  *out = u;
  return true;
}

std::string FormatUrl(const Url& u) {
  bool default_port = (u.scheme == "https" && u.port == 443) || (u.scheme == "http" && u.port == 80);
  return u.scheme + "://" + u.host + (default_port ? "" : ":" + std::to_string(u.port)) + u.path;
}

namespace {
std::string RemoveDotSegments(const std::string& path) {
  std::vector<std::string> out;
  size_t i = 1;
  bool trailing = false;
  while (i <= path.size()) {
    size_t slash = path.find('/', i);
    std::string seg = path.substr(i, slash == std::string::npos ? std::string::npos : slash - i);
    trailing = slash == std::string::npos && (seg == "." || seg == "..");
    if (seg == "..") { if (!out.empty()) out.pop_back(); }
    else if (seg != ".") out.push_back(seg);
    if (slash == std::string::npos) break;
    i = slash + 1;
  }
  std::string r;
  for (const std::string& s : out) r += "/" + s;
  if (trailing || r.empty()) r += "/";
  return r;
}
}  // namespace

bool ResolveUrl(const std::string& base_text, const std::string& ref, std::string* out) {
  Url base;
  if (!ParseUrl(base_text, &base)) return false;
  std::string r = Trim(ref);
  if (r.find("://") != std::string::npos && r.find("://") < r.find_first_of("/?#")) {
    Url abs;
    if (!ParseUrl(r, &abs)) return false;
    *out = FormatUrl(abs);
    return true;
  }
  if (r.rfind("//", 0) == 0) return ResolveUrl(base_text, base.scheme + ":" + r, out);
  size_t frag = r.find('#');
  if (frag != std::string::npos) r.resize(frag);
  for (char c : r) if (static_cast<unsigned char>(c) <= ' ' || c == '\\') return false;

  std::string base_path = base.path, base_query;
  size_t q = base_path.find('?');
  if (q != std::string::npos) { base_query = base_path.substr(q); base_path.resize(q); }

  Url result = base;
  if (r.empty()) {
    result.path = base_path + base_query;
  } else if (r[0] == '?') {
    result.path = base_path + r;
  } else {
    std::string ref_path = r, ref_query;
    size_t rq = ref_path.find('?');
    if (rq != std::string::npos) { ref_query = ref_path.substr(rq); ref_path.resize(rq); }
    std::string merged = ref_path[0] == '/' ? ref_path : base_path.substr(0, base_path.rfind('/') + 1) + ref_path;
    result.path = RemoveDotSegments(merged) + ref_query;
  }
  *out = FormatUrl(result);
  return true;
}

std::string FeedBaseUrl(const std::vector<std::string>& chain) {
  for (size_t i = chain.size(); i-- > 0;) {
    Url u;
    if (ParseUrl(chain[i], &u) && u.path.find("/releases/download/") != std::string::npos) return chain[i];
  }
  return chain.empty() ? std::string() : chain.back();
}

bool InstallerUrl(const std::vector<std::string>& chain, const ReleaseFeed& feed, std::string* out) {
  if (!IsSafeInstallerFileName(feed.path)) return false;
  std::string base = FeedBaseUrl(chain);
  if (base.empty() || !ResolveUrl(base, feed.path, out)) return false;
  Url u;
  return ParseUrl(*out, &u) && u.scheme == "https";
}

bool Base64Decode(const std::string& text, std::vector<uint8_t>* out) {
  std::string s;
  for (char c : text) if (c != '\n' && c != '\r' && c != ' ') s += c;
  if (s.empty() || s.size() % 4 != 0) return false;
  size_t pad = 0;
  while (pad < 2 && s[s.size() - 1 - pad] == '=') ++pad;
  out->clear();
  uint32_t acc = 0;
  int bits = 0;
  for (size_t i = 0; i < s.size() - pad; ++i) {
    int v = Base64Value(s[i]);
    if (v < 0) return false;
    acc = (acc << 6) | static_cast<uint32_t>(v);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out->push_back(static_cast<uint8_t>((acc >> bits) & 0xFF));
    }
  }
  return (acc & ((1u << bits) - 1)) == 0;  // leftover bits must be zero (canonical encoding)
}

bool Sha512Matches(const uint8_t* digest, size_t digest_len, const std::string& expected_base64) {
  std::vector<uint8_t> expected;
  if (digest_len != 64 || !Base64Decode(expected_base64, &expected) || expected.size() != 64) return false;
  uint8_t diff = 0;
  for (size_t i = 0; i < 64; ++i) diff |= static_cast<uint8_t>(digest[i] ^ expected[i]);
  return diff == 0;
}

std::string InstallerCommandLine(const std::string& exe_path) {
  return "\"" + exe_path + "\" /S --force-run";
}

std::string TempFolderName(uint32_t pid) { return "RubatoInstaller-" + std::to_string(pid); }

std::string FormatMegabytes(uint64_t bytes) {
  return Fixed1(static_cast<double>(bytes) / (1024.0 * 1024.0)) + " MB";
}

int PercentOf(uint64_t done, uint64_t total) {
  if (total == 0) return 0;
  if (done >= total) return 100;
  return static_cast<int>((done * 100) / total);
}

std::string FormatDownloadProgress(uint64_t done, uint64_t total, uint64_t bytes_per_second) {
  std::string s = Fixed1(static_cast<double>(done) / (1024.0 * 1024.0)) + " / " + FormatMegabytes(total) +
                  " \xC2\xB7 " + std::to_string(PercentOf(done, total)) + "%";
  if (bytes_per_second > 0) s += " \xC2\xB7 " + FormatMegabytes(bytes_per_second) + "/s";
  return s;
}

}  // namespace rubato
