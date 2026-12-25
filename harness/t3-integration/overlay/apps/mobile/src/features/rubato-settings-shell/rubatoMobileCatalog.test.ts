import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import type { UiDictionary } from "@t3tools/shared/rubatoWording";
import { describe, expect, it } from "vite-plus/test";

import { gtMessageTreeHash, withRubatoMobileCatalog } from "./rubatoMobileCatalog";

describe("rubatoMobileCatalog", () => {
  it("matches GT compiler's MESSAGE_TREE hash for upstream strings", () => {
    // Upstream en.json maps "58340a699c9ec941" -> "Side chat"
    expect(gtMessageTreeHash("Side chat")).toBe("58340a699c9ec941");
  });

  it("populates missing Rubato-only strings and templates without clobbering existing entries", () => {
    const rubato = dictionary as unknown as UiDictionary;
    const existingHash = gtMessageTreeHash("Models");
    const catalog = withRubatoMobileCatalog({ [existingHash]: "기존 번역" }, rubato);

    expect(catalog[existingHash]).toBe("기존 번역");
    expect(catalog[gtMessageTreeHash("Mac live dictation")]).toBe("Mac 실시간 받아쓰기");
    expect(catalog[gtMessageTreeHash("Browser agent")]).toBe("브라우저 에이전트");
    expect(catalog[gtMessageTreeHash(["Default: ", ["model"]])]).toEqual(["기본값: ", ["model"]]);
    expect(catalog[gtMessageTreeHash(["Method on ", ["environment"]])]).toEqual([
      ["environment"],
      "의 전사 방식",
    ]);
  });
});
