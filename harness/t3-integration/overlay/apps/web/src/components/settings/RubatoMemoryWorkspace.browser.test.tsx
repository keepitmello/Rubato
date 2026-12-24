import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { setUiLanguage } from "../../rubatoI18n";
import { applyThemePalette } from "../../themePalette";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { RubatoMemoryPage } from "./RubatoMemoryPage";
import { CompanionDreamSettings } from "./RubatoCompanionSettings";
import { DefaultDreamSettings } from "./RubatoModelsPage";

// Keep provider and memory reads deterministic. Render the actual controls, translator, and theme.
const fixture = vi.hoisted(() => {
  const at = new Date(Date.now() - 780_000).toISOString();
  const models = [{ model: "test/neon", reasoning: "medium" }, { model: "test/helium", reasoning: "medium" }];
  const companions = ["세뇨", "루"].map((title, index) => ({
    id: index ? "roo" : "segno", title, home: `/home/${index}`, hasMemory: true,
    settings: { dream: { models: [{ model: "test/neon", reasoning: "low" }], docs: index ? { cadence: "off", roots: [] } : {
      cadence: "weekly", roots: [{ path: "~/Documents/work", mode: "edit" }, { path: "~/Documents/prompt", mode: "report" }],
    } } },
  }));
  const topics = [["답변 방식", "답변은 확인한 결과부터 짧게 시작해요.", "알림과 보고에는 평소에 쓰던 용어를 써요.", "비교할 때는 차이가 드러나는 예시를 먼저 보여 줘요."],
    ["일하는 방식", "화면을 바꾸기 전에 시안을 먼저 보여 줘요.", "작업을 마치면 실행한 검사와 결과를 알려 줘요.", "회의 자료에는 결정을 내린 이유를 남겨요."]]
    .map(([title, ...lines], i) => ({ id: `group${i}`, title, items: lines.map((text, j) => ({
      text, path: `${i}/${j}.md`, summarized: true, conclusion: ["Original English conclusion"], scope: [],
      evidence: [{ quote: text, date: "12-16" }], rule: { state: j ? "off" : "on", description: "Original instruction" },
    })) }));
  const proposal = { version: 2, id: "suggestion", state: "ready_for_user", revision: 8, publication: { revision: 2 },
    kind: "skill", operation: "update", store: "rubato", title: "화면 확인 절차", summary: "미리보기 실행 전 확인",
    origin: { workspacePath: "/rubato", environment: "local" }, target: { checkSpec: "확인" },
    brief: { problem: "이전 미리보기가 남아 있어 화면을 열지 못하는 일이 반복됐어요.", effect: "다음부터 바로 화면을 확인할 수 있어요.",
      action: "미리보기를 시작하기 전에 기존 창 확인하기", scope: "", locale: "ko" },
    details: { draft: "확인", change: "수정", guarantees: "유지" }, review: { recommendation: "현재 작업 절차에 빠진 단계라 적용을 권해요." },
    action: {}, decision: {}, targetScope: "user", skillName: "preview", createdAt: at, evidence: [],
    behaviorChange: "", preservedGuarantees: "", draftContent: "", conflict: false, targetPath: null, diffLines: [] };
  const save = vi.fn(async (_environment, { models: next }) => { if (next) models.splice(0, models.length, ...next); });
  return { at, models, companions, topics, proposal, save, editNote: vi.fn(), run: vi.fn(), saveCompanion: vi.fn(async () => ({})) };
});
vi.mock("../../state/rubatoWorkMemory", () => ({ useWorkMemoryLinks: () => [] }));
vi.mock("../../state/rubatoCompanion", async (original) => ({ ...await original<Record<string, unknown>>(),
  useReadyEnvironmentId: () => "local", useRubatoCompanion: () => ({ companions: fixture.companions }),
  acceptCompanionStatus: vi.fn(), rubatoCompanion: { saveSettings: fixture.saveCompanion },
}));
vi.mock("../../state/rubatoSegnoMemory", async (original) => ({ ...await original<Record<string, unknown>>(),
  useCompanionSender: () => ({ ready: true, threadId: "test" }),
  rubatoSegnoMemory: {
    companions: async () => ({ companions: fixture.companions }),
    file: async () => ({ content: "시안을 먼저 확인해요.", updatedAt: fixture.at }),
    history: async () => ({ commits: [] }),
    memory: async (_: unknown, id: string) => ({ ...fixture.companions.find((entry) => entry.id === id),
      about: [{ id: "us", kind: "us", text: "매주 월요일에 이번 주 일정을 같이 확인해요." }],
      records: [{ date: "2026-12-20", daily: "memory/2026-12-20.md", diary: "diary/2026-12-20.md", headline: "연말 회의 정리" }],
      weekly: [{ week: "2026-51", headline: "지난주 요약", path: "memory/weekly/51.md" }],
      entities: [{ name: "기획팀", path: "memory/entities/team.md", summary: "일정 조율" }],
      questions: { items: id === "roo" ? [] : [{ id: "q1", text: "회의 자료를 언제까지 정리할까요?" }, { id: "q2", text: "다음 주에도 같은 일정으로 진행할까요?" }] },
      status: { sections: [{ title: "Open items", items: [{ id: "task", text: "**자료 정리** 회의 일정을 확인하고 있어요." }] },
        { title: "지금", items: [{ id: "now", text: "지난 회의 자료를 모두 반영했어요." }] }] },
    }),
  },
}));
vi.mock("../../state/rubatoMemory", async (original) => ({ ...await original<Record<string, unknown>>(), rubatoMemory: {
  status: async () => ({ models: [...fixture.models], customModels: true, stores: [] }), config: fixture.save,
  dreamNow: fixture.run, dream: fixture.run,
  stores: async () => ({ stores: ["rubato", "drawing", "notes", "website", "archive", "hidden-home"].map((store, i) => ({
    store, enabled: true, roots: i === 5 ? [fixture.companions[0]!.home] : [`/repo/${i}`], files: 6, running: null,
    lastRun: { runId: "r1", status: "done", finishedAt: fixture.at, landed: true, changed: 3, attempts: [] },
  })) }),
  files: async () => ({ files: ["프로젝트별 메모리 관리 방식", "기본 모델과 추론 수준", "테마별 화면 확인 절차", "테스트 환경 구성", "문서 작성 기준", "작업 기록 관리"].map((title, i) => ({ title, path: `${i}.md`, kind: i < 2 ? "decision" : "reference", changedAt: fixture.at })) }),
  userView: async () => ({ topics: fixture.topics, asks: [], count: 6, dream: { waiting: 0, running: false }, updatedAt: fixture.at }),
  meEdit: fixture.editNote,
  mePages: async () => ({ companions: fixture.companions.map((entry) => ({ ...entry, pages: [
    { path: "memory/user.md", title: "작업할 때 선호하는 방식", text: "시안을 먼저 확인해요.", revision: "u" },
    { path: "memory/areas/work.md", title: "프로젝트 기록", text: "내용", revision: "a" },
  ] })) }),
  insights: async () => ({ projects: {}, overlaps: { segno: { value: { pairs: [{ line: "private", shared: "1/0.md", relation: "same" }] } } } }),
  self: async () => ({ soul: "" }), searchConfig: async () => ({ effectiveRoute: "gateway", route: "gateway" }),
  dreamCenter: async () => ({ selfImprovementEnabled: true, targets: [
    { kind: "user", lastAt: fixture.at, lastStatus: "done", enabled: true },
    ...fixture.companions.map(({ id, title }) => ({ kind: "companion", title, companionId: id, enabled: true, lastAt: fixture.at, lastStatus: "done", models: [{ model: "test/neon", thinking: "low" }] })),
  ] }),
  skillProposalsSummary: async () => ({ pendingCount: 1 }),
  skillProposals: async () => ({ proposals: [fixture.proposal, { ...fixture.proposal, id: "past", state: "approved" }] }),
} }));
vi.mock("./RubatoMemorySettings", async (original) => ({ ...await original<Record<string, unknown>>(),
  useReadyEnvironmentId: () => "local", useAskInChat: () => vi.fn(),
  useRubatoModels: () => [{ slug: "test/neon", name: "Neon 4" }, { slug: "test/helium", name: "Helium" }],
}));
vi.mock("../../state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  return { ...await original<Record<string, unknown>>(), primaryServerProvidersAtom: Atom.make([{ driver: "rubato-pi", models: [
    { slug: "test/neon", name: "Neon 4" }, { slug: "test/helium", name: "Helium" }, { slug: "test/extra", name: "Extra" },
  ] }]) };
});

function Surface({ view }: { view: string }) {
  const companion = useRubatoCompanion().companions[0]!;
  return <div className="flex h-dvh min-w-0 flex-col overflow-y-auto bg-background text-foreground">
    {view === "models" || view === "companion" ? <div className="mx-auto w-full max-w-[760px] space-y-7 px-5 pt-5">
      {view === "models" ? <DefaultDreamSettings /> : <CompanionDreamSettings companion={companion} />}
    </div> : <RubatoMemoryPage />}
  </div>;
}

it("renders Korean memory and the same editable settings at desktop and phone widths", async ({ onTestFinished }) => {
  await setUiLanguage("ko");
  onTestFinished(() => setUiLanguage("en"));
  const capture = import.meta.env.VITE_RUBATO_SCREENSHOTS;
  for (const [theme, appearance, width] of [["ocean", "light", 1060], ["ocean", "dark", 1060], ["dusk", "dark", 1060], ["ocean", "dark", 390]] as const) {
    document.documentElement.classList.toggle("dark", appearance === "dark");
    applyThemePalette(theme, appearance);
    await page.viewport(width, width < 500 ? 815 : 728);
    for (const [view, query, label] of [
      ["rail", "", "메모리 (꿈)"], ["me", "view=me", "답변 방식"], ["segno", "view=segno", "확인이 필요한 것"],
      ["note", "view=segno&companion=segno&record=memory%2Fuser.md", "편집하기"],
      ["editor", "view=segno&companion=segno&settings=dream", "문서 정리"], ["project", "view=projects&store=rubato", "매일 꿈"],
      ["proposals", "view=proposals", "제안 받기"], ["dream", "view=dream", "기본 꿈 모델"],
      ["companion", "", "문서 정리"], ["models", "", "기본 꿈 모델"],
    ] as const) {
      if (view === "rail" && width > 500) continue;
      const route = view === "models" || view === "companion" ? `/settings/${view}` : `/memory?${query}`;
      await using screen = await render(<Surface view={view} />, { router: route });
      await expect.element(screen.getByText(label, { exact: true }).first()).toBeVisible();
      await expect.poll(() => screen.container.innerText.includes("hidden-home")).toBe(false);
      if (view === "note") {
        const title = screen.container.querySelector("header h2")!.getBoundingClientRect();
        const back = screen.container.querySelector("nav + div button")!.getBoundingClientRect();
        expect(title.top).toBeGreaterThanOrEqual(back.bottom);
        expect(screen.container.innerText).not.toContain("메모리 목록으로");
      }
      if (view === "project") {
        await expect.element(screen.getByText("프로젝트별 메모리 관리 방식")).toBeVisible();
        expect(screen.container.querySelector("[data-rubato-filter-bar]")).toBeNull();
        expect(screen.container.innerText).not.toMatch(/메모리 항목 삭제하기|이번 주 변경|판단|사실/);
      }
      if (view === "me") {
        expect(screen.container.innerText).not.toMatch(/항상 적용|겹침|공유|Original English/);
        expect(screen.container.innerText).toContain("루바토가 기억하는 내용 6개");
      }
      if (view === "segno") {
        await expect.element(screen.getByText("작업할 때 선호하는 방식")).toBeVisible();
        expect(screen.container.innerText).toContain("기억하고 있는 것");
        expect(screen.container.innerText).not.toMatch(/진행 중인 일|현재 상태|주제별 기억|지난주 요약|연말 회의 정리|기획팀/);
      }
      if (view === "dream") {
        expect(screen.container.innerText).toContain("프로젝트 5 · 나");
        expect(screen.container.innerText).not.toMatch(/스킬 후보 선별|스킬 초안 작성|메모리 검색/);
      }
      if (capture) {
        await document.fonts.ready;
        await new Promise((r) => setTimeout(r, 170));
        await page.screenshot({ path: `memory-${theme}-${appearance}-${width}-${view}.png` });
      }
      const overflow = [...screen.container.querySelectorAll<HTMLElement>("nav, nav + div, [data-rubato-memory-page], [data-default-dream-models], [data-rubato-companion-dream-models]")]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map((el) => el.outerHTML.slice(0, 100));
      expect(overflow, route).toEqual([]);
      if (width === 390) {
        if (view === "note") {
          await screen.getByText("편집하기", { exact: true }).click();
          await screen.getByRole("textbox", { name: "작업할 때 선호하는 방식" }).fill("화면부터 확인해요.");
          await screen.getByText("저장하기", { exact: true }).click();
          expect(fixture.editNote).toHaveBeenCalledWith("local", { companionId: "segno", revision: "u", path: "memory/user.md", text: "화면부터 확인해요." });
        }
        if (view === "project") {
          await screen.getByPlaceholder("이 프로젝트에서 찾기").fill("테마");
          await expect.poll(() => screen.container.querySelectorAll("[data-file]").length).toBe(1);
          await screen.getByText("추가 옵션").click();
          await expect.element(screen.getByText("메모리 항목 삭제하기")).toBeVisible();
        }
        if (view === "segno") {
          await screen.getByText("지난 기록").click();
          for (const text of ["연말 회의 정리", "지난주 요약", "기획팀"]) await expect.element(screen.getByText(text)).toBeVisible();
        }
        if (view === "me") {
          await screen.getByText("답변은 확인한 결과부터 짧게 시작해요.").click();
          await expect.element(screen.getByText("항상 적용")).toBeVisible();
        }
        if (view === "dream") {
          await screen.getByText("고급 설정", { exact: true }).click();
          for (const text of ["스킬 후보 선별", "스킬 초안 작성", "메모리 검색"]) await expect.element(screen.getByText(text)).toBeVisible();
          for (const field of ["skillTriageModels", "skillDraftModels"]) {
            await screen.getByText("모델 선택하기", { exact: true }).first().click();
            expect(fixture.save).toHaveBeenLastCalledWith("local", { [field]: fixture.models });
          }
          expect(screen.container.querySelector("[data-rubato-memory-page]")!.scrollWidth).toBeLessThanOrEqual(width);
        }
      }
      if (theme === "ocean" && appearance === "light") {
        if (view === "dream" || view === "models") {
          const first = screen.container.querySelector("[data-default-dream-models] li")!;
          expect(first.textContent).toContain(view === "dream" ? "Neon 4" : "Helium");
          const reversed = [...fixture.models].reverse();
          await screen.getByRole("button", { name: "아래로 이동하기" }).first().click();
          expect(fixture.save).toHaveBeenLastCalledWith("local", { models: reversed });
        }
        if (view === "editor" || view === "companion") {
          fixture.saveCompanion.mockClear();
          await screen.getByRole("button", { name: "지금 꿈 실행" }).click();
          expect(fixture.run).toHaveBeenLastCalledWith("local", { kind: "companion", companionId: "segno" });
          screen.container.querySelector<HTMLButtonElement>("[data-companion-clear-models]")!.click();
          expect(fixture.saveCompanion).toHaveBeenCalledWith("local", { dream: { models: [] } }, "segno");
        }
      }
    }
  }
}, 90_000);
