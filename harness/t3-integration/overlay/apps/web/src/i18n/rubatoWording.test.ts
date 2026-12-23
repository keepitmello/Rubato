import { describe, expect, it } from "vite-plus/test";

import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { withGitHubPrTerm, type UiDictionary } from "@t3tools/shared/rubatoWording";
import {
  brandRubatoCatalog,
  brandRubatoText,
  sourceText,
  withRubatoWording,
  type Catalog,
} from "./rubatoWording";
import english from "./translations/en.json";
import korean from "./translations/ko.json";

const rubato = dictionary as unknown as UiDictionary;
const hashOf = (source: unknown) =>
  Object.entries(english as Catalog).find(([, value]) => JSON.stringify(value) === JSON.stringify(source))![0];

describe("an ICU source as the page shows it", () => {
  it("unquotes apostrophes and numbers simple values", () => {
    expect(sourceText("''{name}'' exceeds the {size} attachment limit.")).toEqual({
      key: "'{0}' exceeds the {1} attachment limit.",
      names: ["name", "size"],
    });
    expect(sourceText("Press '{' to open")).toEqual({ key: "Press { to open", names: [] });
    expect(sourceText("Don't stop")).toEqual({ key: "Don't stop", names: [] });
  });

  it("reads a plural as its other branch, Korean having one form", () => {
    expect(sourceText("{count, plural, one {# file} other {# files}}")).toEqual({ key: "{0} files", names: ["count"] });
    expect(sourceText('{count, plural, other {Remove "{label}" and its # threads?}}')).toEqual({
      key: 'Remove "{0}" and its {1} threads?',
      names: ["label", "count"],
    });
  });

  it("leaves select messages and plurals with exact branches to T3", () => {
    expect(sourceText("{term, select, mr {merge request} other {pull request}}")).toBeNull();
    expect(sourceText("{count, plural, =0 {No files} other {# files}}")).toBeNull();
  });
});

describe("Rubato's wording over T3's Korean catalog", () => {
  const merged = withRubatoWording(korean as Catalog, english as Catalog, rubato);
  const fixtureDictionary: UiDictionary = {
    exact: {
      "Add a project": "프로젝트 추가하기",
      "Switch to 'All commits' to write a comment.": "댓글을 작성하려면 '모든 커밋'으로 전환하세요.",
    },
    templates: [
      ['Remove project "{0}"?', '"{0}" 프로젝트를 제거할까요?'],
      ["Publishing repository to {0}...", "{0}에 repo 게시 중..."],
      ["{0} providers updated", "프로바이더 {0}개 업데이트 완료"],
    ],
  };

  it("replaces upstream Korean where Rubato's dictionary words the same English differently", () => {
    const out = withRubatoWording({ h1: "프로젝트 추가" }, { h1: "Add a project" }, fixtureDictionary);
    expect(out.h1).toBe("프로젝트 추가하기");
  });

  it("fills a template with the source's own value names", () => {
    const out = withRubatoWording(
      { h1: ["프로젝트 ", ["label"], " 제거"] },
      { h1: ['Remove project "', ["label"], '"?'] },
      fixtureDictionary,
    );
    expect(out.h1).toEqual(['"', ["label"], '" 프로젝트를 제거할까요?']);
  });

  it("keeps literal apostrophes in compiled catalogs and doubles them in legacy ICU catalogs", () => {
    const compiled = withRubatoWording(
      { h1: ["기존 번역"] },
      { h1: "Switch to 'All commits' to write a comment." },
      fixtureDictionary,
    );
    expect(compiled.h1).toContain("'모든 커밋'");
    const legacy = withRubatoWording(
      { legacy: "기존 번역" },
      { legacy: "Switch to 'All commits' to write a comment." },
      fixtureDictionary,
    );
    expect(legacy.legacy).toContain("''모든 커밋''");
  });

  it("rewrites a <T> entry around its values", () => {
    const out = withRubatoWording(
      { h1: [{ i: 1, v: "v" }, "에 저장소 게시 중..."] },
      { h1: ["Publishing repository to ", { i: 1, v: "v" }, "..."] },
      fixtureDictionary,
    );
    expect(out.h1).toEqual([{ i: 1, v: "v" }, "에 repo 게시 중..."]);
  });

  it("puts Rubato's wording on a plural message", () => {
    const out = withRubatoWording(
      { h1: [["count", "plural", { other: ["제공자 ", ["count"], "개 업데이트됨"] }]] },
      { h1: [["count", "plural", { one: [["count"], " providers updated"], other: [["count"], " providers updated"] }]] },
      fixtureDictionary,
    );
    expect(out.h1).toEqual(["프로바이더 ", ["count"], "개 업데이트 완료"]);
  });

  it("keeps T3's Korean where Rubato has no entry", () => {
    const untouched = Object.keys(korean as Catalog).filter((hash) => merged[hash] === (korean as Catalog)[hash]);
    expect(untouched.length).toBeGreaterThan(4000);
  });
});

describe("GitHub's term in provider-switched sentences", () => {
  const merged = withRubatoWording(korean as Catalog, english as Catalog, rubato);

  it("reads PR on GitHub's branch with the particle PR takes, and keeps GitLab's 병합 요청", () => {
    const hash = hashOf([
      "Opens a thread that knows which ",
      ["term", "select", { cr: "change request", mr: "merge request", other: "pull request" }],
      " you mean.",
    ]);
    expect(JSON.stringify((korean as Catalog)[hash])).toContain("풀 리퀘스트를");
    expect(merged[hash]).toEqual([
      "어떤 ",
      ["term", "select", { cr: "변경 요청을", mr: "병합 요청을", other: "PR을" }],
      " 말하는지 알고 있는 스레드를 엽니다.",
    ]);
  });

  it("reaches a switch nested in a plural and leaves selects without an mr branch alone", () => {
    expect(withGitHubPrTerm("{count, plural, other {{term, select, mr {병합 요청} cr {변경 요청} other {풀 리퀘스트}} {count}개}}")).toBe(
      "{count, plural, other {{term, select, mr {병합 요청} cr {변경 요청} other {PR}} {count}개}}",
    );
    const linking = "{status, select, inProgress {풀 리퀘스트 연결 중} other {풀 리퀘스트 연결 중}}";
    expect(withGitHubPrTerm(linking)).toBe(linking);
    expect(withGitHubPrTerm("{term, select, mr {MR을} cr {변경 요청을} other {PR를}} 만들까요?")).toBe(
      "{term, select, mr {MR을} cr {변경 요청을} other {PR을}} 만들까요?",
    );
  });

  it("leaves no 풀 리퀘스트 on GitHub's branch anywhere in the catalog", () => {
    const left: unknown[] = [];
    const scanSelect = (value: unknown) => {
      if (typeof value === "string") {
        if (/select, mr \{/.test(value) && /other \{[^{}]*풀 리퀘스트/.test(value)) left.push(value);
      } else if (Array.isArray(value)) {
        if (value.length === 3 && value[1] === "select" && value[2] && typeof value[2] === "object" && "mr" in value[2]) {
          if (JSON.stringify((value[2] as Record<string, unknown>).other ?? "").includes("풀 리퀘스트")) left.push(value);
        }
        value.forEach(scanSelect);
      }
    };
    Object.values(merged).forEach(scanSelect);
    expect(left).toEqual([]);
    const switches = Object.entries(korean as Catalog).filter(
      ([, value]) => JSON.stringify(value).includes('"select"') && JSON.stringify(value).includes('"mr"'),
    );
    expect(switches.length).toBeGreaterThan(0);
    for (const [hash, value] of switches) {
      expect(JSON.stringify(merged[hash]).match(/병합 요청/g)?.length).toBe(JSON.stringify(value).match(/병합 요청/g)?.length);
    }
  });
});

describe("Rubato product branding across catalogs", () => {
  const merged = withRubatoWording(korean as Catalog, english as Catalog, rubato);

  it("replaces T3 Code with Rubato while leaving T3 Connect untouched", () => {
    expect(brandRubatoText("{host}의 T3 Code가 응답하지 않았습니다")).toBe("{host}의 Rubato가 응답하지 않았습니다");
    expect(brandRubatoText("T3 Connect 터널과 T3 Code 앱")).toBe("T3 Connect 터널과 Rubato 앱");
    expect(
      brandRubatoCatalog({
        a: "Open T3 Code",
        b: ["Sent by ", "T3 Code"],
        c: { nested: "T3 Code Desktop" },
      }),
    ).toEqual({
      a: "Open Rubato",
      b: ["Sent by ", "Rubato"],
      c: { nested: "Rubato Desktop" },
    });
  });

  it("leaves zero 'T3 Code' strings anywhere in the merged Korean catalog", () => {
    const leaks: string[] = [];
    const scan = (value: unknown) => {
      if (typeof value === "string") {
        if (value.includes("T3 Code")) leaks.push(value);
      } else if (Array.isArray(value)) {
        value.forEach(scan);
      } else if (value && typeof value === "object") {
        Object.values(value).forEach(scan);
      }
    };
    Object.values(merged).forEach(scan);
    expect(leaks).toEqual([]);
  });
});
