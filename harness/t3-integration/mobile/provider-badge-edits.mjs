// Render mobile provider account labels as plain text (displayName, no dark pill) beside the logo,
// and hide them in the thread list cards so only the logo shows.
export const mobileProviderBadgeOverlays = [
  'apps/mobile/src/components/RubatoProviderInstanceIcon.tsx',
];

export const mobileProviderBadgeEdits = {
  'apps/mobile/src/components/ProviderIcon.tsx': [
    [
      'export function ProviderInstanceIcon(props: {\n',
      'export { RubatoProviderInstanceIcon as ProviderInstanceIcon } from "./RubatoProviderInstanceIcon";\nfunction T3ProviderInstanceIcon(props: {\n',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/thread-list-items.tsx': [
    [
      '            showBadge={agents.instance.showBadge}\n            surfaceColor={tone.providerSurfaceColor}',
      '            showBadge={false}\n            surfaceColor={tone.providerSurfaceColor}',
      'replace',
    ],
  ],
};
