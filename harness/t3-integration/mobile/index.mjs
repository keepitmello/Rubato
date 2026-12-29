// The Rubato iPhone app's part of the T3 integration: T3's apps/mobile under Rubato's
// name, its shell and model logos, plus the companion and push work it carries. Each
// owner keeps one file here; apply.mjs merges them like every other *-edits.mjs.
//
//   shell-edits.mjs      app name/bundle id, T3 cloud off, tabs, routes, model logos
//   deps-edits.mjs       packages the app adds (package.json + generated lockfile edits)
//   push-edits.mjs       phone push registration and the Mac's /rubato/push route
//   companion-edits.mjs  companion rooms and calls
//   message-edit-edits.mjs  editing a sent message from a long press, rewinding to it
//   composer-edits.mjs   the companion room's growing field, full-screen editor and live dictation
//   theme-edits.mjs      the five Rubato themes in place of T3's palettes, and T3's theme tests
//   usage-edits.mjs      the Usage page's pace forecast and red/green even-pace tick
//   navbar-edits.mjs     the iPhone's tab bar, compose and Settings gear as before v0.1.11
//   access-mode-edits.mjs  no access-mode control in the composer's thread settings
//   agy-picker-edits.mjs   one thread-settings section per Antigravity login, its agents a choice
//   tailscale-edits.mjs    Add environment: Tailscale on this phone too, and a link to it
//   session-prompt-edits.mjs  a new task's system prompt in its thread settings sheet
//   working-agents-edits.mjs  agents under their threads and companions' leads at the end of Working
//   subagent-vendor-edits.mjs  a subagent's row and avatar show its model's company, not Rubato
//   subagent-open-edits.mjs  a Rubato agent's card opens its conversation on the agent screen
//   project-list-edits.mjs  swipe to remove a project, Settings > Projects as the project list
//   default-model-edits.mjs  Settings > Threads gets the scoped Default model row and picker sheet
//   markdown-preview-edits.mjs  Markdown files open in preview mode by default on mobile
//
// Two files must never edit one file at the same anchor: apply.mjs undoes an edit by
// finding addition+anchor, and a second addition in between hides the first.
import { shellEdits, shellOverlays } from './shell-edits.mjs';
import { tabletEdits, tabletOverlays } from './tablet-edits.mjs';
import { depsEdits, depsOverlays } from './deps-edits.mjs';
import { mobilePushEdits, mobilePushOverlays } from './push-edits.mjs';
import { mobileCompanionEdits, mobileCompanionOverlays } from './companion-edits.mjs';
import { mobileMessageEditEdits, mobileMessageEditOverlays } from './message-edit-edits.mjs';
import { mobileComposerEdits, mobileComposerOverlays } from './composer-edits.mjs';
import { mobileThemeEdits, mobileThemeOverlays } from './theme-edits.mjs';
import { mobileUsageEdits, mobileUsageOverlays } from './usage-edits.mjs';
import { mobileNavbarEdits, mobileNavbarOverlays } from './navbar-edits.mjs';
import { mobileAccessModeEdits, mobileAccessModeOverlays } from './access-mode-edits.mjs';
import { mobilePerfEdits, mobilePerfOverlays } from './perf-edits.mjs';
import { mobileAgyPickerEdits, mobileAgyPickerOverlays } from './agy-picker-edits.mjs';
import { mobileTailscaleEdits, mobileTailscaleOverlays } from './tailscale-edits.mjs';
import { mobileColdCacheEdits, mobileColdCacheOverlays } from './cold-cache-edits.mjs';
import { mobileProviderBadgeEdits, mobileProviderBadgeOverlays } from './provider-badge-edits.mjs';
import { mobilePickerPrefsEdits, mobilePickerPrefsOverlays } from './picker-prefs-edits.mjs';
import { mobileBrandingEdits, mobileBrandingOverlays } from './branding-edits.mjs';
import { mobileSessionPromptEdits, mobileSessionPromptOverlays } from './session-prompt-edits.mjs';
import { mobileWorkingAgentsEdits, mobileWorkingAgentsOverlays } from './working-agents-edits.mjs';
import { mobileSubagentVendorEdits, mobileSubagentVendorOverlays } from './subagent-vendor-edits.mjs';
import { mobileSubagentOpenEdits, mobileSubagentOpenOverlays } from './subagent-open-edits.mjs';
import { linkedEnvironmentEdits, linkedEnvironmentOverlays } from './linked-environment-edits.mjs';
import { mobileProjectListEdits, mobileProjectListOverlays } from './project-list-edits.mjs';
import { mobileDefaultModelEdits, mobileDefaultModelOverlays } from './default-model-edits.mjs';
import { mobileMarkdownPreviewEdits, mobileMarkdownPreviewOverlays } from './markdown-preview-edits.mjs';

import { mobileWatchLaterEdits, mobileWatchLaterOverlays } from './watch-later-edits.mjs';
import { mobileTimelineI18nEdits, mobileTimelineI18nOverlays } from './timeline-i18n-edits.mjs';

import { mobileLiveStatusEdits, mobileLiveStatusOverlays } from './live-status-edits.mjs';

import { mobileToolDetailEdits, mobileToolDetailOverlays } from './tool-detail-edits.mjs';
import {
  mobileSettingsRedesignEdits,
  mobileSettingsRedesignOverlays,
} from './settings-redesign-edits.mjs';
import {
  mobileSessionMessageEdits,
  mobileSessionMessageOverlays,
} from './session-message-edits.mjs';

const tables = [
  [shellEdits, shellOverlays],
  [tabletEdits, tabletOverlays],
  [depsEdits, depsOverlays],
  [mobilePushEdits, mobilePushOverlays],
  [mobileCompanionEdits, mobileCompanionOverlays],
  [mobileMessageEditEdits, mobileMessageEditOverlays],
  [mobileComposerEdits, mobileComposerOverlays],
  [mobileThemeEdits, mobileThemeOverlays],
  [mobileUsageEdits, mobileUsageOverlays],
  [mobileNavbarEdits, mobileNavbarOverlays],
  [mobileAccessModeEdits, mobileAccessModeOverlays],
  [mobilePerfEdits, mobilePerfOverlays],
  [mobileAgyPickerEdits, mobileAgyPickerOverlays],
  [mobileTailscaleEdits, mobileTailscaleOverlays],
  [mobileColdCacheEdits, mobileColdCacheOverlays],
  [mobileProviderBadgeEdits, mobileProviderBadgeOverlays],
  [mobilePickerPrefsEdits, mobilePickerPrefsOverlays],
  [mobileBrandingEdits, mobileBrandingOverlays],
  [mobileSessionPromptEdits, mobileSessionPromptOverlays],
  [mobileWorkingAgentsEdits, mobileWorkingAgentsOverlays],
  [mobileSubagentVendorEdits, mobileSubagentVendorOverlays],
  [mobileSubagentOpenEdits, mobileSubagentOpenOverlays],
  [linkedEnvironmentEdits, linkedEnvironmentOverlays],
  [mobileProjectListEdits, mobileProjectListOverlays],
  [mobileDefaultModelEdits, mobileDefaultModelOverlays],
  [mobileMarkdownPreviewEdits, mobileMarkdownPreviewOverlays],
  [mobileWatchLaterEdits, mobileWatchLaterOverlays],
  [mobileTimelineI18nEdits, mobileTimelineI18nOverlays],
  [mobileLiveStatusEdits, mobileLiveStatusOverlays],
  [mobileToolDetailEdits, mobileToolDetailOverlays],
  [mobileSettingsRedesignEdits, mobileSettingsRedesignOverlays],
  [mobileSessionMessageEdits, mobileSessionMessageOverlays],
];

export const mobileOverlays = tables.flatMap(([, overlays]) => overlays);
export const mobileEdits = {};
for (const [edits] of tables)
  for (const [relative, changes] of Object.entries(edits))
    mobileEdits[relative] = [...(mobileEdits[relative] ?? []), ...changes];
