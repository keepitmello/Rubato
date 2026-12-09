// Settings > Phone route alias (points to RubatoPhoneConnectWizard).
// Push notifications use Rubato's own push relay (RubatoPush.ts) and Tailscale pairing.
//
// A phone paired on a server before T3 split its permissions reads files again
// (RubatoLegacyGrants.ts): every verified session passes through it. A session's
// permissions are its stored row's, so a connected phone's grant can change in place.
export const phoneOverlays = [
  'apps/server/src/RubatoLegacyGrants.ts',
  'apps/server/src/RubatoLegacyGrants.test.ts',
  'apps/web/src/routes/_chat.settings.phone.tsx',
];

export const phoneEdits = {
  'apps/server/src/auth/SessionStore.ts': [
    ['import * as ServerSecretStore from "./ServerSecretStore.ts";\n',
      'import { restoreLegacyFileRead } from "../RubatoLegacyGrants.ts";\n'],
    ['    verify,\n    issueWebSocketToken,\n    verifyWebSocketToken,\n',
      '    // Rubato: an old-only grant reads files again (RubatoLegacyGrants.ts, phone-edits.mjs).\n'
        + '    verify: Effect.fn("RubatoLegacyGrants.verify")((token) => Effect.map(verify(token), restoreLegacyFileRead)),\n'
        + '    issueWebSocketToken,\n'
        + '    verifyWebSocketToken: Effect.fn("RubatoLegacyGrants.verifyWebSocketToken")((token) =>\n'
        + '      Effect.map(verifyWebSocketToken(token), restoreLegacyFileRead)),\n',
      'replace'],
  ],
  // T3 never widens a recorded grant; Rubato gives an old server's grant file reading back.
  'apps/server/src/auth/SessionStore.test.ts': [
    ['      expect((yield* sessions.verify(issued.token)).scopes).toEqual(legacyScopes);\n'
      + '      expect((yield* sessions.verify(legacyToken)).scopes).toEqual(legacyScopes);\n'
      + '      expect((yield* sessions.verify(editedToken)).scopes).toEqual(legacyScopes);\n',
      '      // Rubato: an old server\'s grant reads files again, and nothing more (RubatoLegacyGrants.ts).\n'
        + '      const rubatoRestored = [...legacyScopes, "filesystem:read"];\n'
        + '      expect((yield* sessions.verify(issued.token)).scopes).toEqual(rubatoRestored);\n'
        + '      expect((yield* sessions.verify(legacyToken)).scopes).toEqual(rubatoRestored);\n'
        + '      expect((yield* sessions.verify(editedToken)).scopes).toEqual(rubatoRestored);\n',
      'replace'],
  ],
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['  | "/settings/archived";\n', '  | "/settings/phone"\n'],
    ['  "/settings/archived": msg("Archive"),\n', '  "/settings/phone": msg("Phone"),\n'],
    ['  "/settings/archived": "project-defaults",\n', '  "/settings/phone": null,\n'],
    ['  {\n    id: "rubato-scheduled-tasks",',
      [
        '  {',
        '    id: "rubato-phone",',
        '    title: "Phone",',
        '    to: "/settings/phone",',
        '    searchTerms: ["phone android apk mobile tailscale qr pair 핸드폰 휴대폰 안드로이드 연결"],',
        '  },',
        '',
      ].join('\n')],
  ],
  'apps/web/src/components/settings/SettingsSidebarNav.tsx': [
    // No import edit for SmartphoneIcon: v0.1.11's nav imports it already.
    ['  "/settings/scheduled-tasks": CalendarClockIcon,\n', '  "/settings/phone": SmartphoneIcon,\n'],
  ],
  'apps/web/src/components/settings/SettingsScopeSentence.tsx': [
    ['  "/settings/about",\n]);', '  "/settings/phone",\n'],
  ],
};
