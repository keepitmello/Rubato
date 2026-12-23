import { describe, expect, it } from "vite-plus/test";

import { callsUserLine, hasFinalConsonant, sinceLine, withName } from "./profileLines";

describe("the profile's lines", () => {
  it("picks 라고 or 이라고 by the last sound", () => {
    expect(callsUserLine("하루", "ko-KR")).toContain("하루라고");
    expect(callsUserLine("팀장", "ko-KR")).toContain("팀장이라고");
    expect(callsUserLine("Alex", "ko-KR")).toContain("Alex라고");
    expect(callsUserLine("하루", "ko-KR")).toMatch(/부릅니다$/);
    expect(callsUserLine("하루", "en-US")).toContain("하루");
    expect(callsUserLine("하루", "en-US")).not.toMatch(/라고/);
    expect(hasFinalConsonant("닭")).toBe(true);
    expect(hasFinalConsonant("")).toBe(false);
  });

  it("says since when in the phone's language, and nothing for a bad date", () => {
    expect(sinceLine("2026-10-20T03:00:00Z", "ko-KR")).toContain("10월 20일");
    expect(sinceLine("2026-10-20T03:00:00Z", "en-US")).toContain("October 20");
    expect(sinceLine("soon", "ko-KR")).toBeNull();
  });

  it("fills the name in", () => {
    expect(withName("{name}에게 그려 달라고 하기", "세뇨")).toBe("세뇨에게 그려 달라고 하기");
  });
});
