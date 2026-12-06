import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import type { BoardNode, StatusBoard } from "../state/rubatoStatusBoard";

const NOW = Date.parse("2026-11-10T07:00:00.000Z");
const LEAD = "01a1b592-b752-708d-b41e-9347589cdfbb";
const node = (id: string, overrides: Partial<BoardNode>): BoardNode => ({
  id, sessionId: null, task: null, model: null, effort: null, status: "running", lifecycle: "live", turnOpen: true,
  pendingTool: null, lastActivityAt: NOW - 12_000, startedAt: NOW - 600_000, endedAt: null, narration: null, steps: [],
  toolCalls: null, messages: null, parentSessionId: LEAD, ...overrides,
});
const lead = node(LEAD, { sessionId: LEAD, role: "lead", parentSessionId: null, open: { hostSessionId: LEAD, agentId: null, history: true } });
const BOARD: StatusBoard = {
  version: "v",
  clockOffset: 0,
  groups: [
    { kind: "agents", id: `agents:${LEAD}`, name: null, status: null, cwd: "/work", startedAt: NOW - 600_000, lead,
      members: [node("st_x1", { role: "subagent" })], board: null, log: [] },
    { kind: "team", id: "team:run-1", name: "checkout-revamp", status: "active", cwd: "/work", startedAt: NOW - 600_000, lead,
      members: [node("st_b1", { name: "builder", role: "owner" })], board: [], log: [] },
  ],
};
// The page reads one fixed board at a fixed now; nothing here asks a server or opens a thread.
vi.mock("../state/rubatoStatusBoard", () => ({
  useStatusBoard: () => BOARD,
  useBoardNow: () => NOW,
  useBoardThreads: () => () => undefined,
  BOARD_STATE_STEP_MS: 5_000,
}));
vi.mock("./rubatoBoardFolders", () => ({ useBoardFolders: () => ({ environmentId: "local", folders: ["/work"] }) }));
vi.mock("@effect/atom-react", async (importOriginal) => ({ ...(await importOriginal<object>()), useAtomValue: () => [] }));
vi.mock("../state/server", () => ({ primaryServerProvidersAtom: {} }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../rightPanelStore", () => ({ useRightPanelStore: { getState: () => ({ open: vi.fn() }) } }));
vi.mock("../rubatoPanelViews", () => ({ setOpenedInPanel: vi.fn() }));

const { RubatoStatusBoardPanel } = await import("./RubatoStatusBoardPage");

it("a conversation's subagents are titled in the interface language; a team's own name stays as written", () => {
  const html = renderToStaticMarkup(<RubatoStatusBoardPanel />);
  const titles = [...html.matchAll(/<h2([^>]*)>([^<]*)<\/h2>/g)].map(([, attributes, text]) => ({
    text,
    untranslated: attributes!.includes('translate="no"'),
  }));
  expect(titles).toContainEqual({ text: "Subagents", untranslated: false });
  expect(titles).toContainEqual({ text: "checkout-revamp", untranslated: true });
});
