// Rubato: Browser Agent live mirror, interactive takeover, and recording surface.
// - Mounts /rubato/browser-mirror/:action on the T3 server (RubatoBrowserMirrorRoute.ts).
// - Adds the "browser-mirror" right-panel surface kind (rightPanelStore.ts).
// - Adds "Browser Agent" to the right-panel launcher & "+" menu (RightPanelTabs.tsx).
// - Renders RubatoBrowserMirrorPanel in RightPanelSurfaceContent.tsx.
// - Automatically opens the "browser-mirror" tab in ChatView.tsx when a new browser_agent run starts.

const lines = (...parts) => parts.join('\n');

export const browserMirrorOverlays = [
  'apps/server/src/RubatoBrowserMirrorRoute.ts',
  'apps/web/src/state/rubatoBrowserMirror.ts',
  'apps/web/src/components/RubatoBrowserMirrorPanel.tsx',
];

export const browserMirrorEdits = {
  'apps/server/src/server.ts': [
    [
      'import * as DeviceService from "./device/DeviceService.ts";',
      'import { rubatoBrowserMirrorRouteLayer } from "./RubatoBrowserMirrorRoute.ts";\n',
    ],
    [
      '    ServerBrowserStream.routeLayer,\n',
      '    rubatoBrowserMirrorRouteLayer,\n',
    ],
  ],
  'apps/web/src/rightPanelStore.ts': [
    ['  "device",\n', '  "browser-mirror",\n'],
    [
      '  | { id: "device" | `device:${string}`; kind: "device"; target?: DeviceTabTarget; title?: string }\n',
      '  /** Rubato: live Browser Agent mirror (ego & aside) with takeover and recording. */\n  | { id: "browser-mirror"; kind: "browser-mirror" }\n',
    ],
    [
      '    case "files":\n      return { id: "files", kind };\n',
      '    case "browser-mirror":\n      return { id: "browser-mirror", kind };\n',
    ],
  ],
  'apps/web/src/components/RightPanelTabs.tsx': [
    ['  Smartphone,\n  ChevronDown,\n', '  Globe,\n'],
    [
      lines(
        '  pullRequestsAvailable: boolean;',
        '  deviceAvailable: boolean;',
        '  sideChatAvailable?: boolean;',
        '',
      ),
      lines(
        '  /** Rubato: live Browser Agent mirror surface (RubatoBrowserMirrorPanel.tsx). */',
        '  onAddBrowserMirror?: (() => void) | undefined;',
        '  browserMirrorAvailable?: boolean | undefined;',
        '',
      ),
    ],
    [
      'function RightPanelEmptyState(props: {\n',
      lines(
        'function RightPanelEmptyState(props: {',
        '  /** Rubato: live Browser Agent mirror surface. */',
        '  onAddBrowserMirror?: (() => void) | undefined;',
        '  browserMirrorAvailable?: boolean | undefined;',
        '',
      ),
      'replace',
    ],
    [
      '  device: msg("Devices are only available from a thread."),\n',
      '  browserMirror: msg("Browser Agent mirror is only available from a thread."),\n',
    ],
    [
      '  device: msg("Available from a thread."),\n',
      '  browserMirror: msg("Available from a thread."),\n',
    ],
    [
      lines(
        '    {',
        '      label: msg("Device"),',
        '      description: msg("Watch an iOS Simulator or Android Emulator."),',
        '      icon: Smartphone,',
        '      shortcut: "M",',
        '      available: props.deviceAvailable,',
        '      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.device),',
        '      onClick: props.onAddDevice,',
        '    },',
        '',
      ),
      lines(
        '    {',
        '      label: msg("Browser Agent"),',
        '      description: msg("Watch, control, and record ego/aside browser runs."),',
        '      icon: Globe,',
        '      shortcut: "G",',
        '      available: props.browserMirrorAvailable === true,',
        '      disabledReason: messages(SURFACE_UNAVAILABLE_HINTS.browserMirror),',
        '      onClick: () => props.onAddBrowserMirror?.(),',
        '    },',
        '',
      ),
    ],
    [
      lines(
        '    {',
        '      label: msg("Device"),',
        '      icon: Smartphone,',
        '      shortcut: "M",',
        '      available: props.deviceAvailable,',
        '      disabledReason: messages(SURFACE_DISABLED_REASONS.device),',
        '      onClick: props.onAddDevice,',
        '    },',
        '',
      ),
      lines(
        '    {',
        '      label: msg("Browser Agent"),',
        '      icon: Globe,',
        '      shortcut: "G",',
        '      available: props.browserMirrorAvailable === true,',
        '      disabledReason: messages(SURFACE_DISABLED_REASONS.browserMirror),',
        '      onClick: () => props.onAddBrowserMirror?.(),',
        '    },',
        '',
      ),
    ],
    [
      '    case "device":\n      return surface.title ?? surface.target?.name ?? resolve(msg("Device"));\n',
      '    case "browser-mirror":\n      return resolve(msg("Browser Agent"));\n',
    ],
    [
      '    case "device":\n      return surface.target?.platform === "ios" ? (\n',
      '    case "browser-mirror":\n      return <Globe className="size-3 shrink-0" />;\n',
    ],
    [
      '            onAddDevice={props.onAddDevice}\n',
      lines(
        '            onAddBrowserMirror={props.onAddBrowserMirror}',
        '            browserMirrorAvailable={props.browserMirrorAvailable === true}',
        '',
      ),
    ],
  ],
  'apps/web/src/components/ChatView.tsx': [
    [
      'import { RightPanelSurfaceContent } from "./chat/RightPanelSurfaceContent";\n',
      'import { useBrowserMirrorAutoOpen } from "../state/rubatoBrowserMirror";\n',
    ],
    [
      '  const {\n    activateRightPanelSurfaceStable,\n',
      lines(
        '  // Rubato: Browser Agent mirror surface + auto-open on new ego/aside runs.',
        '  const addBrowserMirrorSurface = () => {',
        '    if (!activeThreadRef) return;',
        '    useRightPanelStore.getState().open(activeThreadRef, "browser-mirror");',
        '  };',
        '  useBrowserMirrorAutoOpen(activeThreadRef, isServerThread, addBrowserMirrorSurface);',
        '',
      ),
    ],
    [
      '          onAddPullRequests={addPullRequestsSurfaceStable}\n',
      lines(
        '          onAddBrowserMirror={addBrowserMirrorSurface}',
        '          browserMirrorAvailable={activeThreadRef !== null}',
        '',
      ),
    ],
  ],
  'apps/web/src/components/chat/RightPanelSurfaceContent.tsx': [
    [
      'import SideChatPane from "./SideChatPane";\n',
      'import { RubatoBrowserMirrorPanel } from "../RubatoBrowserMirrorPanel";\n',
    ],
    [
      '    case "side-chat":\n',
      lines(
        '    case "browser-mirror":',
        '      return <RubatoBrowserMirrorPanel environmentId={props.environmentId} />;',
        '',
      ),
    ],
  ],
};
