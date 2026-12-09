# 빠른 참조: Phase 0 명령어

> **먼저 이걸 기억하라: Reddit/X/YouTube/Threads는 이제 engine이 자동 처리한다.**
> `python3 -m engine "<URL>"` 하나면 Phase 0 라우터(`../engine/phase0.py`)가 **격자보다 먼저** 공식 경로를 시도한다:
> Reddit→`.rss`, X 트윗→`tweet-result`/oEmbed, X 프로필→syndication, YouTube→`yt-dlp`, Threads 포스트→인라인 `video_versions`.
> 아래 수동 스니펫은 디버그/참조용이며 trace에 `phase=phase0`로 기록된다.
> (실측 주의: Reddit `.json`+모바일UA·`syndication-timeline`은 흔히 403/429라 plain `curl`은 신뢰할 수 없고, engine이 curl_cffi 지문으로 접근한다.)

```bash
# ★ 거의 모든 경우 이거면 됨 (Phase 0 자동 + 실패 시 격자→Playwright 에스컬레이션)
python3 -m engine "<URL>"

# 범용 웹 (Jina Reader: 일반 HTML만, WAF 사이트엔 무효)
curl -s "https://r.jina.ai/{URL}"

# yt-dlp: 1,858 사이트 미디어 메타데이터 / 자막
yt-dlp --dump-json "URL"
yt-dlp --write-sub --write-auto-sub --sub-lang "en,ko" --skip-download -o "/tmp/%(id)s" "URL"

# Threads 영상: yt-dlp 미지원, engine이 서명 CDN URL 추출 (URL은 만료되니 즉시 다운로드)
python3 -m engine "https://www.threads.com/@{handle}/post/{shortcode}"   # content = {"post_code","video_urls":[...]}
curl -sL -o /tmp/threads.mp4 "{video_urls[0]}"

# Reddit: .rss (curl_cffi 지문 필요; plain curl은 TLS로 403)
python3 -c "from curl_cffi import requests as r; print(r.get('https://www.reddit.com/r/{sub}/.rss', impersonate='safari').text[:2000])"

# X/Twitter: 개별 트윗(가장 안정적) - tweet-result / oEmbed
python3 -c "from curl_cffi import requests as r; print(r.get('https://cdn.syndication.twimg.com/tweet-result?id={TWEET_ID}&token=a', impersonate='safari').text)"
# X 프로필 타임라인 (rate-limit 변동 시 engine이 재시도) / 키워드: WebSearch(site:x.com {kw})→tweet-result
curl -sL "https://syndication.twitter.com/srv/timeline-profile/screen-name/{handle}"

# Hacker News
curl -sL "https://hacker-news.firebaseio.com/v0/topstories.json?limitToFirst=10&orderBy=%22%24key%22"
```

> 커버리지 회귀 점검: `python3 tests/coverage_battery.py`로 플랫폼별 전수 경로 pass/fail + 썩은 예시 자동 적발.
