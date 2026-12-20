export const connectionOverlays = [
  'apps/web/src/state/rubatoPeerConnection.ts',
  'apps/web/src/state/rubatoPeerConnection.test.ts',
];

export const connectionEdits = {
  'apps/web/src/components/settings/LinkedEnvironmentsSettings.tsx': [
    ['import { mintPairingCodeOn } from "~/state/peerPairingCode";',
      'import { connectDesktopPeer } from "~/state/rubatoPeerConnection";\n'],
    ['      const names = { source: source?.label ?? "", target: result.value.label };',
      `      // Only the machine the user just linked here, never a reverse link or a list refresh.
      if (access === "full-access" && result.value.access === "full-access") {
        void connectDesktopPeer(environmentId, result.value.environmentId);
      }
`],
  ],
};
