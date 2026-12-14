// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { harness, stub } = vi.hoisted(() => ({
  harness: {
    appBars: [] as Array<{
      menus?: Array<{ items: Array<{ id: string; selected?: boolean }> }>;
    }>,
  },
  stub: () => null,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("react-native-svg", () => ({
  default: stub,
  Defs: stub,
  LinearGradient: stub,
  Rect: stub,
  Stop: stub,
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: () => ({}), push: () => ({}) },
  useNavigation: () => ({ canGoBack: () => true, goBack: () => {}, dispatch: () => {} }),
  usePreventRemove: () => {},
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => ({ _tag: "Initial" }) }));
vi.mock("@t3tools/client-runtime/state/filesystem", () => ({
  resolveFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => "session" },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === "metadata"
      ? { data: { kind: "file" }, error: null, isSuccess: true, failure: null }
      : atom === "read"
        ? {
            data: { contents: "# Heading\n\nBody\n", truncated: false, byteLength: 16 },
            error: null,
            isSuccess: true,
            failure: null,
            refresh: async () => {},
          }
        : { data: null, error: null, isSuccess: false, failure: null, refresh: async () => {} },
}));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({ isReady: true, presentation: null }),
}));
vi.mock("../../state/projects", () => ({
  projectEnvironment: { fileMetadata: () => "metadata", readFile: () => "read" },
}));
vi.mock("../../state/use-thread-selection", () => ({
  useThreadSelection: () => ({
    selectedThread: { environmentId: "env" },
    selectedThreadProject: { title: "App", workspaceRoot: "/repo" },
  }),
}));
vi.mock("../../state/use-selected-thread-worktree", () => ({
  useSelectedThreadWorktree: () => ({ selectedThreadCwd: "/repo" }),
}));
vi.mock("../../state/assets", () => ({ useFreshAssetUrl: () => ({ _tag: "Initial" }) }));
vi.mock("../../state/mediaActions", () => ({ useMediaActions: () => ({ actions: [] }) }));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  Inspector: stub,
  useAdaptiveWorkspaceLayout: () => ({ toggleAuxiliaryPane: () => {} }),
  useWorkspacePaneState: () => ({
    fileInspector: { supported: false },
    panes: { auxiliaryPaneVisible: false },
  }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    appearance: { codeWordBreak: false },
    setCodeWordBreak: () => {},
    themeAppearance: "dark",
  }),
}));
vi.mock("../threads/ThreadRouteScreen", () => ({ ThreadRouteScreen: stub }));
vi.mock("../threads/thread-inspector-navigation", () => ({ fileReturnToThreadAction: () => undefined }));
vi.mock("../review/ReviewSheet", () => ({ ReviewSelectionActionBar: stub }));
vi.mock("../review/useReviewCommentSelectionController", () => ({
  useReviewCommentSelectionController: () => ({
    selection: null,
    clearSelection: () => {},
    handleLinePress: () => {},
    handleNativeLinePress: () => {},
    handleQuoteSelection: () => {},
    handleCommentSelection: () => {},
    commentComposer: null,
    actionBarProps: null,
  }),
}));
vi.mock("./workspaceFileAssetUrl", () => ({
  useWorkspaceFileAssetUrlState: () => ({ _tag: "Initial", resource: null, refresh: async () => null }),
}));
vi.mock("./useFullFileText", () => ({
  MOBILE_FULL_FILE_MAX_BYTES: 1024 * 1024,
  useFullFileText: () => null,
}));
vi.mock("./useFileTreeEntries", () => ({ useFileTreeEntries: () => ({ refresh: () => {} }) }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: (typeof harness.appBars)[number]) => {
    harness.appBars.push(props);
    return null;
  },
}));
vi.mock("../../components/ui/Toast", () => ({ Toast: stub }));
vi.mock("../../components/ui/useBarInset", () => ({
  useContentTopInset: () => 0,
  useUnadjustedBottomInset: () => 0,
}));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: stub }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: stub }));
vi.mock("../../components/LoadingScreen", () => ({ LoadingScreen: stub }));
vi.mock("../../lib/attachmentDocument", () => ({
  attachmentTextAtom: () => null,
  noAttachmentText: null,
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: () => {} }));
vi.mock("./DelimitedFilePreview", () => ({ DelimitedFilePreview: stub }));
vi.mock("./AudioFilePreview", () => ({ AudioFilePreview: stub }));
vi.mock("./EpubFilePreview", () => ({ EpubFilePreview: stub }));
vi.mock("./FilePreviewFeedback", () => ({ FilePreviewLoading: stub, FilePreviewNotice: stub }));
vi.mock("./FileMarkdownPreview", () => ({
  FileMarkdownPreview: () => <div data-testid="markdown-preview" />,
}));
vi.mock("./FileTreeBrowser", () => ({ FileTreeBrowser: stub }));
vi.mock("./preload-workspace-file", () => ({ preloadWorkspaceFileContents: () => {} }));
vi.mock("./SourceFileSurface", () => ({
  SourceFileSurface: () => <div data-testid="source-surface" />,
}));
vi.mock("./WorkspaceFileImagePreview", () => ({ WorkspaceFileImagePreview: stub }));
vi.mock("./WorkspaceFilePreviewError", () => ({ WorkspaceFilePreviewError: stub }));
vi.mock("./WorkspaceFileVideoPreview", () => ({ WorkspaceFileVideoPreview: stub }));
vi.mock("./WorkspaceFileWebPreview", () => ({ WorkspaceFileWebPreview: stub }));

import { ThreadFileScreen } from "./ThreadFilesRouteScreen";

function renderFile(params: { path: readonly string[]; line?: string }) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  harness.appBars.length = 0;
  try {
    const route = {
      params: {
        environmentId: "env",
        threadId: "thread",
        path: [...params.path],
        ...(params.line === undefined ? {} : { line: params.line }),
      },
    };
    const props = { route } as unknown as Parameters<typeof ThreadFileScreen>[0];
    act(() => root.render(<ThreadFileScreen {...props} />));
    return {
      hasMarkdownPreview: container.querySelector('[data-testid="markdown-preview"]') !== null,
      hasSourceSurface: container.querySelector('[data-testid="source-surface"]') !== null,
    };
  } finally {
    act(() => root.unmount());
    container.remove();
  }
}

it("opens Markdown files in preview mode by default", () => {
  const rendered = renderFile({ path: ["docs", "notes.md"] });
  expect(rendered.hasMarkdownPreview).toBe(true);
  expect(rendered.hasSourceSurface).toBe(false);
});

it("opens Markdown files in source mode when an explicit line number is requested", () => {
  const rendered = renderFile({ path: ["docs", "notes.md"], line: "12" });
  expect(rendered.hasMarkdownPreview).toBe(false);
  expect(rendered.hasSourceSurface).toBe(true);
});

it("keeps non-Markdown code files in source mode by default", () => {
  const rendered = renderFile({ path: ["src", "index.ts"] });
  expect(rendered.hasMarkdownPreview).toBe(false);
  expect(rendered.hasSourceSurface).toBe(true);
});
