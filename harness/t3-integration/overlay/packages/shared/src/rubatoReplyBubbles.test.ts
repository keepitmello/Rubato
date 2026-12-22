import { describe, expect, it } from "vite-plus/test";

import { replyBubbleGapMs, replyBubbles } from "./rubatoReplyBubbles.ts";

describe("replyBubbles", () => {
  it("splits only short chat, leaving an empty text out", () => {
    expect(replyBubbles("응, 봤어.\r\n\r\n저녁은 먹었어?")).toEqual(["응, 봤어.", "저녁은 먹었어?"]);
    expect(replyBubbles("한 줄\n바로 다음 줄")).toEqual(["한 줄\n바로 다음 줄"]);
    expect(replyBubbles("  혼자  ")).toEqual(["혼자"]);
    expect(replyBubbles("")).toEqual([]);
  });

  it.each([
    "이렇게 고치면 돼\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\n됐지?",
    "오늘 할 거:\n\n- 장보기\n\n- 빨래\n\n1. 하나\n\n2. 둘\n\n끝!",
    "## 오늘\n\n맑음", "이유:\n\n아직 확인 전이야.", "```\n열린 채로\n\n끝남",
    "A) 진행\n\nB) 대기", "1. 진행\n\n2. 대기", "선택해 줘.\n\n- 진행\n- 대기",
    "첫째\n\n둘째\n\n셋째", `${"길게 ".repeat(70)}\n\n어때?`,
  ])("keeps a structured or dense reply intact: %s", (text) => {
    expect(replyBubbles(text)).toEqual([text]);
  });

  it("lets file lines ride with the last words", () => {
    expect(replyBubbles("사진 봐\n\n예쁘지?\n\n![a.png](</tmp/a.png>)\n\n[b.pdf](</tmp/b.pdf>)")).toEqual([
      "사진 봐",
      "예쁘지?\n\n![a.png](</tmp/a.png>)\n\n[b.pdf](</tmp/b.pdf>)",
    ]);
  });

  it("pauses longer for more words, never long", () => {
    expect(replyBubbleGapMs("응")).toBeLessThan(replyBubbleGapMs("조금 더 긴 말풍선 하나"));
    expect(replyBubbleGapMs("x".repeat(5000))).toBe(2200);
  });
});
