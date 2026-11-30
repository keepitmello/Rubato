import test from "node:test";
import assert from "node:assert/strict";
import {
  SESSION_MESSAGE_TYPE,
  buildSessionMessage,
  formatCompanionInbox,
  parseDelivery,
  projectWakes,
} from "./message.mjs";

const customMsg = (details, options = {}) => ({
  role: "custom",
  timestamp: 1000,
  ...buildSessionMessage(parseDelivery(details), { companion: true, ...options }),
});

test("companion inbox wake strips XML tags, queue markers, duplicate headers, and footer boilerplate", () => {
  const rawInbox = [
    'INBOX marker=b-ec69cb10 items=S-2463 now="11월 30일(월) 오후 2:24"',
    "",
    "[tgd 알림 → 세뇨] 1건 · 11-30 14:24 KST · b-ec69cb10",
    "",
    "사례 없음 · 1건",
    "",
    "사례 없음",
    "S-2463 🔔 Tx game 개발 · 열린 일 후속 · 14:23",
    "14:23 #372625 King(우리 파트너): 오케이",
    "우리 질문 #372624 (-4984888159): 세팅은 되어있고 교체시에 말씀주세요",
    "→ 답: #372625 오케이",
    "원문 위치: tg:-4984888159:372625 → tg history -4984888159 --since 3h",
    "",
    "각 항목은 인박스(sourceRef tg:<chatId>:<msgId>)에 있고, 브리프는 리드 첫 메시지로 그대로 써도 돼.",
  ].join("\n");

  const expected = [
    "14:24 알림 정리",
    "",
    "S-2463 · Tx game 개발 · 열린 일 후속 (14:23)",
    "14:23 #372625 King(우리 파트너): 오케이",
    "우리 질문 #372624 (-4984888159): 세팅은 되어있고 교체시에 말씀주세요",
    "→ 답: #372625 오케이",
    "원문: tg:-4984888159:372625",
  ].join("\n");

  assert.equal(formatCompanionInbox(rawInbox), expected);

  const wake = customMsg({ v: 1, messageId: "w-1", kind: "wake", what: "inbox", text: rawInbox });
  // Non-native transport (e.g. AGY ACP): projected as clean text without <rubato_wake>
  const acp = projectWakes([wake], { native: false, companion: true });
  assert.equal(acp.length, 1);
  assert.equal(acp[0].content, expected);
  assert.doesNotMatch(acp[0].content, /<rubato_wake|INBOX marker|Rubato's own clock/);

  // Native mid-convo system transport (e.g. Claude Opus): projected as system message with clean text
  const opus = projectWakes([{ role: "user", content: "hi", timestamp: 900 }, wake], { native: true, companion: true });
  assert.equal(opus[1].role, "system");
  assert.equal(opus[1].rubatoEvent, true);
  assert.equal(opus[1].content[0].text, expected);
});

test("companion sleep/wake/compaction wakes drop XML wrapper and keep body text intact", () => {
  const body = "한 호흡 골랐어(컴팩션). 나야, 세뇨.";
  const wake = customMsg({ v: 1, messageId: "w-2", kind: "wake", what: "wake", text: body });
  const acp = projectWakes([wake], { native: false, companion: true });
  assert.equal(acp[0].content, body);
});

test("companion lead notice formats completion, error, and stop cleanly without session_notice XML", () => {
  const done = customMsg({
    v: 1,
    messageId: "n-1",
    kind: "notice",
    from: { sessionId: "01a22abb", title: "Flex88 KPI 반영", cwd: "/tmp" },
    text: "Finished its turn.\n\nIts answer:\n보정 완료했어.",
  });
  const err = customMsg({
    v: 1,
    messageId: "n-2",
    kind: "notice",
    from: { sessionId: "01a22ab0", title: "검사기 개선", cwd: "/tmp" },
    text: "Ended with an error.\n\nIts last words:\nACP timeout",
  });
  const stopped = customMsg({
    v: 1,
    messageId: "n-3",
    kind: "notice",
    from: { sessionId: "01a22ab1", title: "배포", cwd: "/tmp" },
    text: "Was stopped before finishing.",
  });

  const out = projectWakes([done, err, stopped], { native: true, companion: true });
  assert.equal(out[0].content, "Flex88 KPI 반영 (01a22abb) 작업 끝났어.\n\n보정 완료했어.");
  assert.equal(out[1].content, "검사기 개선 (01a22ab0) 작업이 오류로 멈췄어.\n\nACP timeout");
  assert.equal(out[2].content, "배포 (01a22ab1) 작업이 중단됐어.");
});

test("companion channel message removes XML wrapper and preserves image attachments", () => {
  const msg = customMsg(
    {
      v: 1,
      messageId: "c-1",
      kind: "channel",
      from: { channel: "telegram", chatId: "-12345", name: "우용", isUser: false, messageId: 99 },
      text: "이거 확인해줘",
      attachments: [{ kind: "photo", path: "/tmp/pic.png", name: "pic.png" }],
    },
    { readFile: () => Buffer.from("fake-png") },
  );

  const out = projectWakes([msg], { native: false, companion: true });
  assert.ok(Array.isArray(out[0].content));
  assert.equal(out[0].content[0].type, "text");
  assert.equal(out[0].content[0].text, "텔레그램 (우용): 이거 확인해줘\n[photo pic.png: /tmp/pic.png]");
  assert.equal(out[0].content[1].type, "image");
  assert.equal(out[0].content[1].mimeType, "image/png");
});

test("companion session message from another session or companion stays compact and keeps sender id", () => {
  const peer = customMsg({
    v: 1,
    messageId: "m-1",
    kind: "message",
    from: { sessionId: "01a1bf4c", title: "Roo", cwd: "/tmp", companion: true, companionId: "roo" },
    text: "세뇨야 일정 확인했어",
  });
  const out = projectWakes([peer], { native: true, companion: true });
  assert.equal(out[0].content, "Roo (01a1bf4c):\n세뇨야 일정 확인했어");
});

test("non-companion sessions keep existing raw envelope projection unchanged", () => {
  const notice = {
    role: "custom",
    timestamp: 1000,
    ...buildSessionMessage(parseDelivery({
      v: 1,
      messageId: "n-lead",
      kind: "notice",
      from: { sessionId: "01lead", title: "Lead", cwd: "/tmp" },
      text: "Finished its turn.",
    })),
  };
  const out = projectWakes([notice], { native: false, companion: false });
  assert.equal(out, out);
  assert.match(out[0].content, /^<session_notice /);
  assert.equal(out[0].customType, SESSION_MESSAGE_TYPE);
});
