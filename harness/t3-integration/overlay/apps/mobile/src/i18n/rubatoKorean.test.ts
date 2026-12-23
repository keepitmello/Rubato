// Rubato: the phone's Korean catalog carries Rubato's wording wherever Rubato's dictionary has the
// same English, as the desktop's does (shell-edits.mjs, I18nProvider).
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { withRubatoWording, type Catalog, type UiDictionary } from "@t3tools/shared/rubatoWording";
import { describe, expect, it } from "vite-plus/test";

import english from "./translations/en.json";
import korean from "./translations/ko.json";

const rubato = dictionary as unknown as UiDictionary;
const merged = withRubatoWording(korean as Catalog, english as Catalog, rubato);
const hashOf = (source: unknown) =>
  Object.entries(english as Catalog).find(([, value]) => JSON.stringify(value) === JSON.stringify(source))![0];

const hasMrSelect = (value: unknown): boolean => {
  if (typeof value === "string") return /\bmr \{/.test(value);
  if (Array.isArray(value)) {
    if (
      value.length === 3 &&
      value[1] === "select" &&
      typeof value[2] === "object" &&
      value[2] !== null &&
      "mr" in value[2]
    ) {
      return true;
    }
    return value.some(hasMrSelect);
  }
  return false;
};

describe("the phone's Korean catalog", () => {
  it("uses Rubato's word for a term the user chose", () => {
    const overridden = Object.entries(english).find(
      ([hash, source]) =>
        typeof source === "string" &&
        rubato.exact[source] !== undefined &&
        rubato.exact[source] !== (korean as Catalog)[hash],
    );
    expect(overridden).toBeDefined();
    const [hash, source] = overridden!;
    expect(merged[hash]).toBe(rubato.exact[source as string]);
    expect(merged[hash]).not.toBe((korean as Catalog)[hash]);
  });

  it("takes every plain phrase the dictionary has from the dictionary", () => {
    const plain = Object.entries(english).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && rubato.exact[entry[1]] !== undefined,
    );
    expect(plain.length).toBeGreaterThan(0);
    for (const [hash, source] of plain) expect(merged[hash]).toBe(rubato.exact[source]);
  });

  it("keeps T3's Korean for what the dictionary does not have", () => {
    const [hash] = Object.entries(english).find(
      ([key, source]) => typeof source === "string" && !/[{}]/.test(source) && rubato.exact[source] === undefined && key in korean,
    )!;
    expect(merged[hash]).toBe((korean as Catalog)[hash]);
  });

  // The user's choice for provider-switched sentences: GitHub's side reads "PR", GitLab's keeps 병합 요청.
  it("writes PR on the GitHub side of provider-switched sentences", () => {
    const switched = Object.entries(english as Catalog).filter(([, value]) => hasMrSelect(value));
    expect(switched.length).toBeGreaterThan(10);
    const count = (value: unknown, word: string) => JSON.stringify(value).split(word).length - 1;
    for (const [hash] of switched) {
      expect(JSON.stringify(merged[hash])).not.toContain("풀 리퀘스트");
      expect(count(merged[hash], "병합 요청")).toBe(count((korean as Catalog)[hash], "병합 요청"));
    }
    const openMrHash = hashOf(["Open ", ["term", "select", { cr: "change request", mr: "merge request", other: "pull request" }]]);
    expect(JSON.stringify(merged[openMrHash])).toContain('"other":"PR"');
    expect(JSON.stringify(merged[openMrHash])).toContain('"mr":"병합 요청"');
  });
});
