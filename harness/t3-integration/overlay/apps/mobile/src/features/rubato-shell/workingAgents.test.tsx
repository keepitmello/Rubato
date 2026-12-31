import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { hiddenCompanionWork } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { usePhoneWorkList } from "./workingAgents";

const data = vi.hoisted(() => ({ shells: [] as EnvironmentThreadShell[] }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => data.shells }));
vi.mock("../../state/threads", () => ({ environmentThreadShells: { quietThreadShellsAtom: {} } }));
vi.mock("../../lib/appState", () => ({ useAppActive: () => false }));
vi.mock("./threadListVisibility", () => ({ useMobileWorkingDismissed: () => new Map() }));
vi.mock("../companions/companionsStore", () => ({
  useCompanions: () => ({ companions: [{ environmentId: "a", id: "c", threadId: "room", title: "Companion" }] }),
}));
// The list hook does not render any native row, use a device store, or make a network call.
vi.mock("react-native", () => ({}));
vi.mock("react-native-svg", () => ({}));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({ default: null }));
vi.mock("@react-navigation/native", () => ({}));
vi.mock("expo-image", () => ({}));
vi.mock("../../components/ProjectFavicon", () => ({}));
vi.mock("../../components/ProviderIcon", () => ({}));
vi.mock("../../components/ui/AppSymbol", () => ({}));
vi.mock("../../components/ui/AppText", () => ({}));
vi.mock("../../lib/useUniwindTheme", () => ({}));
vi.mock("../../state/preferences", () => ({}));
vi.mock("../../state/use-atom-command", () => ({}));
vi.mock("../companions/AgentModelMark", () => ({}));
vi.mock("../companions/CompanionAvatar", () => ({}));
vi.mock("../companions/companionAvatarDisplay", () => ({}));
vi.mock("../companions/copy", () => ({}));
vi.mock("../companions/rubatoHttp", () => ({}));

const active = (id: string, environmentId: string, projectId: string, remote = false) => ({
  id, environmentId, projectId, archivedAt: null, createdAt: "2026-01-01T00:00:00Z",
  latestRun: { status: "running" }, runtime: null,
  ...(remote ? { delegatedFrom: { environmentId: "a", threadId: "room" } } : {}),
}) as unknown as EnvironmentThreadShell;

it("Projects shown applies to both origins of Working rows and their count, and Show all restores them", () => {
  const work = hiddenCompanionWork([active("import:pi:local", "a", "p"), active("import:agy:visible", "a", "q")], {
    launches: new Map([["a", new Set(["local", "visible"])]]),
    origins: new Map([["a", new Map([["local", "c"], ["visible", "c"]])]]), placements: new Map(),
  }, false, new Set());
  data.shells = [active("peer", "b", "p", true)];
  function Probe({ hidden }: { hidden: string[] }) {
    const { leads, workingFilter } = usePhoneWorkList({
      items: [], projects: [], visible: true, work, environmentId: null, projectRefs: null,
      hiddenProjectKeys: new Set(hidden), searching: false, liveCount: 0, workingOnly: true, toggleWorkingFilter: () => {},
    });
    return (workingFilter?.count ?? 0) + ":" + leads.groups.flatMap(g => g.leads.map(l => l.thread.id.split(":").at(-1))).sort().join(",");
  }
  const rows = (...hidden: string[]) => renderToStaticMarkup(createElement(Probe, { hidden }));
  expect(rows()).toBe("3:local,peer,visible");
  expect(rows("a:p")).toBe("2:peer,visible");
  expect(rows("b:p")).toBe("2:local,visible");
  expect(rows("a:p", "b:p")).toBe("1:visible");
  expect(rows()).toBe("3:local,peer,visible");
});
