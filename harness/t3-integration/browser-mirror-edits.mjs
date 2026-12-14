// Rubato: Browser Agent floating PiP overlay (ego & aside) with takeover and MP4 recording.
// - Mounts /rubato/browser-mirror/:action on the T3 server (RubatoBrowserMirrorRoute.ts).
// - Adds "Browser Agent" to the right-panel launcher & "+" menu to open the floating PiP manually.
// - Renders RubatoBrowserMirrorOverlay in ChatView.tsx (floating PiP, auto-opens once per new run,
//   never re-opens a dismissed run or forces the right panel open).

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
  'apps/web/src/components/RightPanelTabs.tsx': [
    ['  Smartphone,\n  ChevronDown,\n', '  Globe,\n'],
    [
      lines(
        '  pullRequestsAvailable: boolean;',
        '  deviceAvailable: boolean;',
        '  subagentsAvailable?: boolean;',
        '',
      ),
      lines(
        '  /** Rubato: opens the floating PiP Browser Agent overlay (RubatoBrowserMirrorPanel.tsx). */',
        '  onAddBrowserMirror?: (() => void) | undefined;',
        '  browserMirrorAvailable?: boolean | undefined;',
        '',
      ),
    ],
    [
      'function RightPanelEmptyState(props: {\n',
      lines(
        'function RightPanelEmptyState(props: {',
        '  /** Rubato: opens the floating PiP Browser Agent overlay. */',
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
        '      description: msg("Floating PiP mirror, takeover, and recording for ego/aside."),',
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
      lines(
        'import { RubatoBrowserMirrorOverlay } from "./RubatoBrowserMirrorPanel";',
        'import { openBrowserMirrorOverlay } from "../state/rubatoBrowserMirror";',
        '',
      ),
    ],
    [
      '          onAddPullRequests={addPullRequestsSurfaceStable}\n',
      lines(
        '          onAddBrowserMirror={openBrowserMirrorOverlay}',
        '          browserMirrorAvailable={activeThreadRef !== null}',
        '',
      ),
    ],
    [
      '      <ExpandedImageDialogHost\n        threadKey={routeThreadKey}\n',
      lines(
        '      {embedded ? null : (',
        '        <RubatoBrowserMirrorOverlay',
        '          environmentId={activeThreadRef?.environmentId ?? null}',
        '          enabled={isServerThread}',
        '        />',
        '      )}',
        '',
      ),
    ],
  ],
};
