#include "net.h"

#include <vector>

#include "../core/feed.h"

#ifndef WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3
#define WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3 0x00002000
#endif

namespace rubato {
namespace {

struct Handle {
  HINTERNET h = nullptr;
  ~Handle() { if (h) WinHttpCloseHandle(h); }
};

bool QueryString(HINTERNET request, DWORD info, std::wstring* out) {
  DWORD bytes = 0;
  WinHttpQueryHeaders(request, info, WINHTTP_HEADER_NAME_BY_INDEX, WINHTTP_NO_OUTPUT_BUFFER, &bytes,
                      WINHTTP_NO_HEADER_INDEX);
  if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || bytes == 0) return false;
  std::vector<wchar_t> buf(bytes / sizeof(wchar_t) + 1);
  if (!WinHttpQueryHeaders(request, info, WINHTTP_HEADER_NAME_BY_INDEX, buf.data(), &bytes, WINHTTP_NO_HEADER_INDEX)) {
    return false;
  }
  out->assign(buf.data(), bytes / sizeof(wchar_t));
  return true;
}

// "bytes 0-0/370646402" -> 370646402
uint64_t ContentRangeTotal(HINTERNET request) {
  std::wstring range;
  if (!QueryString(request, WINHTTP_QUERY_CONTENT_RANGE, &range)) return 0;
  size_t slash = range.rfind(L'/');
  if (slash == std::wstring::npos) return 0;
  return _wcstoui64(range.c_str() + slash + 1, nullptr, 10);
}

HttpResult Fail(HttpResult::Kind kind, uint32_t code) {
  HttpResult r;
  r.kind = kind;
  r.code = code;
  return r;
}

}  // namespace

std::wstring Widen(const std::string& s) {
  if (s.empty()) return std::wstring();
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  std::wstring w(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), &w[0], n);
  return w;
}

std::string Narrow(const std::wstring& w) {
  if (w.empty()) return std::string();
  int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  std::string s(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), &s[0], n, nullptr, nullptr);
  return s;
}

HttpClient::~HttpClient() {
  if (session_) WinHttpCloseHandle(session_);
}

bool HttpClient::Open(uint32_t* error) {
  const wchar_t* agent = L"Rubato-Installer/1.0 (Windows)";
  // Automatic proxy (Windows 8.1+) follows the system/IE proxy settings, including PAC scripts.
  session_ = WinHttpOpen(agent, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!session_) {
    session_ = WinHttpOpen(agent, WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  }
  if (!session_) {
    *error = GetLastError();
    return false;
  }
  DWORD protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
  if (!WinHttpSetOption(session_, WINHTTP_OPTION_SECURE_PROTOCOLS, &protocols, sizeof protocols)) {
    protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;  // Windows 10 before TLS 1.3 support
    WinHttpSetOption(session_, WINHTTP_OPTION_SECURE_PROTOCOLS, &protocols, sizeof protocols);
  }
  WinHttpSetTimeouts(session_, 30000, 30000, 30000, 30000);
  return true;
}

HttpResult HttpClient::Get(const std::string& start_url, const wchar_t* extra_headers, std::vector<std::string>* chain,
                           const std::function<bool(uint32_t, uint64_t, uint64_t)>& on_start,
                           const std::function<bool(const uint8_t*, size_t)>& on_data,
                           const std::atomic<bool>& cancel) {
  std::string url = start_url;
  for (int hop = 0; hop <= 10; ++hop) {
    if (cancel) return Fail(HttpResult::kCancelled, 0);
    Url u;
    if (!ParseUrl(url, &u) || u.scheme != "https") return Fail(HttpResult::kNetwork, ERROR_WINHTTP_INVALID_URL);
    chain->push_back(url);

    Handle connect, request;
    connect.h = WinHttpConnect(session_, Widen(u.host).c_str(), u.port, 0);
    if (!connect.h) return Fail(HttpResult::kNetwork, GetLastError());
    request.h = WinHttpOpenRequest(connect.h, L"GET", Widen(u.path).c_str(), nullptr, WINHTTP_NO_REFERER,
                                   WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
    if (!request.h) return Fail(HttpResult::kNetwork, GetLastError());
    DWORD disable = WINHTTP_DISABLE_REDIRECTS;
    WinHttpSetOption(request.h, WINHTTP_OPTION_DISABLE_FEATURE, &disable, sizeof disable);
    // Signed-in credentials go only to intranet hosts, never to GitHub or a CDN; a proxy asking for
    // NTLM/Kerberos is answered below through WinHttpSetCredentials.
    DWORD logon = WINHTTP_AUTOLOGON_SECURITY_LEVEL_MEDIUM;
    WinHttpSetOption(request.h, WINHTTP_OPTION_AUTOLOGON_POLICY, &logon, sizeof logon);

    DWORD status = 0;
    for (int attempt = 0; attempt < 2; ++attempt) {
      if (!WinHttpSendRequest(request.h, extra_headers ? extra_headers : WINHTTP_NO_ADDITIONAL_HEADERS,
                              extra_headers ? static_cast<DWORD>(-1L) : 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
          !WinHttpReceiveResponse(request.h, nullptr)) {
        return Fail(HttpResult::kNetwork, GetLastError());
      }
      DWORD size = sizeof status;
      WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                          &status, &size, WINHTTP_NO_HEADER_INDEX);
      if (status != HTTP_STATUS_PROXY_AUTH_REQ || attempt > 0) break;
      DWORD schemes = 0, first = 0, target = 0;
      if (!WinHttpQueryAuthSchemes(request.h, &schemes, &first, &target)) break;
      DWORD scheme = (schemes & WINHTTP_AUTH_SCHEME_NEGOTIATE) ? WINHTTP_AUTH_SCHEME_NEGOTIATE
                     : (schemes & WINHTTP_AUTH_SCHEME_NTLM)    ? WINHTTP_AUTH_SCHEME_NTLM
                                                               : 0;
      if (!scheme || !WinHttpSetCredentials(request.h, WINHTTP_AUTH_TARGET_PROXY, scheme, nullptr, nullptr, nullptr)) break;
    }

    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
      std::wstring location;
      std::string next;
      if (!QueryString(request.h, WINHTTP_QUERY_LOCATION, &location) || !ResolveUrl(url, Narrow(location), &next)) {
        return Fail(HttpResult::kNetwork, ERROR_WINHTTP_INVALID_URL);
      }
      url = next;  // the https-only check at the top of the loop refuses a downgrade
      continue;
    }
    if (status != 200 && status != 206) return Fail(HttpResult::kHttpStatus, status);

    uint64_t length = 0;
    DWORD size = sizeof length;
    if (!WinHttpQueryHeaders(request.h, WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER64,
                             WINHTTP_HEADER_NAME_BY_INDEX, &length, &size, WINHTTP_NO_HEADER_INDEX)) {
      length = 0;
    }
    if (!on_start(status, length, ContentRangeTotal(request.h))) return Fail(HttpResult::kAborted, 0);

    std::vector<uint8_t> buf(256 * 1024);
    for (;;) {
      if (cancel) return Fail(HttpResult::kCancelled, 0);
      DWORD read = 0;
      if (!WinHttpReadData(request.h, buf.data(), static_cast<DWORD>(buf.size()), &read)) {
        return Fail(HttpResult::kNetwork, GetLastError());
      }
      if (read == 0) return HttpResult();
      if (!on_data(buf.data(), read)) return Fail(HttpResult::kAborted, 0);
    }
  }
  return Fail(HttpResult::kNetwork, ERROR_WINHTTP_REDIRECT_FAILED);
}

}  // namespace rubato
