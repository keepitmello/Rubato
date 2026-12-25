import { describe, expect, it } from "vite-plus/test";
import { rubatoSessionMessageTitleOf } from "./rubatoSessionMessageTitle";

describe("rubatoSessionMessageTitleOf", () => {
  it("extracts sender title from rubato-session context payload or label", () => {
    expect(
      rubatoSessionMessageTitleOf({
        version: 1,
        records: [
          {
            version: 1,
            contextId: "rubato-session",
            kind: "rubato-session",
            label: "Fallback label",
            payload: { v: 1, kind: "message", messageId: "m1", from: { sessionId: "s1", title: "커리어 트래커" } },
          },
        ],
      }),
    ).toBe("커리어 트래커");
    expect(
      rubatoSessionMessageTitleOf({
        version: 1,
        records: [{ version: 1, contextId: "rubato-session", kind: "rubato-session", label: "CLI session" }],
      }),
    ).toBe("CLI session");
    expect(rubatoSessionMessageTitleOf({ version: 1, records: [{ kind: "mention", label: "x" }] })).toBeUndefined();
    expect(rubatoSessionMessageTitleOf(undefined)).toBeUndefined();
  });
});
