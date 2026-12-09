// WinHTTP GET with manual redirect handling (so the caller sees every hop), system proxy,
// proxy auto-login, Windows certificate validation and cancellation between reads.
#pragma once

#include <windows.h>
#include <winhttp.h>

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace rubato {

struct HttpResult {
  enum Kind { kOk, kCancelled, kNetwork, kHttpStatus, kAborted } kind = kOk;
  uint32_t code = 0;  // WinHTTP/Win32 error for kNetwork, HTTP status for kHttpStatus
};

class HttpClient {
 public:
  HttpClient() = default;
  HttpClient(const HttpClient&) = delete;
  HttpClient& operator=(const HttpClient&) = delete;
  ~HttpClient();

  bool Open(uint32_t* error);

  // GET `url`, following up to 10 redirects; `chain` receives every URL requested, in order.
  // `on_start(status, content_length_or_0, content_range_total_or_0)` and `on_data` return
  // false to abort (result kAborted). `extra_headers` may be null.
  HttpResult Get(const std::string& url, const wchar_t* extra_headers, std::vector<std::string>* chain,
                 const std::function<bool(uint32_t, uint64_t, uint64_t)>& on_start,
                 const std::function<bool(const uint8_t*, size_t)>& on_data, const std::atomic<bool>& cancel);

 private:
  HINTERNET session_ = nullptr;
};

std::wstring Widen(const std::string& utf8);
std::string Narrow(const std::wstring& wide);

}  // namespace rubato
