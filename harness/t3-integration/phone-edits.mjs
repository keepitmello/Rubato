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
  'packages/client-runtime/src/authorization/rubatoBearerUpgrade.test.ts',
];

export const phoneEdits = {
  // Rubato: keep renewable mobile sessions alive for 365 days of inactivity (up from 30 days).
  'apps/server/src/auth/EnvironmentAuth.ts': [
    ['const RENEWABLE_SESSION_WINDOW = Duration.days(30);\n',
      'const RENEWABLE_SESSION_WINDOW = Duration.days(365);\n',
      'replace'],
  ],
  'apps/server/src/auth/EnvironmentAuth.test.ts': [
    ['        // Listed for the whole renewal window, so an idle device can still be revoked.\n'
      + '        expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 30 * 24 * 60 * 60 * 1000);\n',
      '        // Listed for the whole renewal window, so an idle device can still be revoked.\n'
      + '        expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 365 * 24 * 60 * 60 * 1000);\n',
      'replace'],
    ['        expect(rejected).toBe(replay);\n'
      + '        expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 30 * 24 * 60 * 60 * 1000);\n',
      '        expect(rejected).toBe(replay);\n'
      + '        expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 365 * 24 * 60 * 60 * 1000);\n',
      'replace'],
    ['        expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 50 * 24 * 60 * 60 * 1000);\n',
      '        expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 385 * 24 * 60 * 60 * 1000);\n',
      'replace'],
    ['        // Bearer and T3 Connect sessions keep their fixed lifetimes, so unlinking still cuts off.\n'
      + '        const bearer = yield* pair();\n'
      + '        const nonRenewableBearer = yield* refused(bearer.access_token, key.thumbprint);\n'
      + '        expect(nonRenewableBearer._tag).toBe("ServerAuthInvalidCredentialError");\n'
      + '        expect(nonRenewableBearer).not.toHaveProperty("credentialFailureReason");\n',
      '        // Rubato: an active direct-pairing bearer upgrades once into a renewable DPoP session,\n'
      + '        // revoking the old bearer immediately; expired bearers and T3 Connect sessions stay refused.\n'
      + '        const bearer = yield* pair();\n'
      + '        const upgraded = yield* serverAuth.renewAccessToken(\n'
      + '          bearer.access_token,\n'
      + '          key.thumbprint,\n'
      + '          Effect.void,\n'
      + '        );\n'
      + '        expect(upgraded.token_type).toBe("DPoP");\n'
      + '        expect(upgraded.expires_in).toBe(60 * 60);\n'
      + '        const upgradedVerified = yield* sessions.verify(upgraded.access_token);\n'
      + '        expect(upgradedVerified.method).toBe("dpop-access-token");\n'
      + '        expect(upgradedVerified.proofKeyThumbprint).toBe(key.thumbprint);\n'
      + '        expect((yield* Effect.flip(sessions.verify(bearer.access_token)))._tag).toBe(\n'
      + '          "SessionTokenRevokedError",\n'
      + '        );\n'
      + '        const upgradedAgain = yield* serverAuth.renewAccessToken(\n'
      + '          upgraded.access_token,\n'
      + '          key.thumbprint,\n'
      + '          Effect.void,\n'
      + '        );\n'
      + '        expect((yield* sessions.verify(upgradedAgain.access_token)).sessionId).toBe(\n'
      + '          upgradedVerified.sessionId,\n'
      + '        );\n'
      + '        const expiredBearer = yield* pair();\n'
      + '        yield* TestClock.adjust("31 days");\n'
      + '        expect((yield* refused(expiredBearer.access_token, key.thumbprint))._tag).toBe(\n'
      + '          "ServerAuthInvalidCredentialError",\n'
      + '        );\n',
      'replace'],
    ['        // Idle past the window, the device pairs again.\n'
      + '        const idle = yield* pair(key.thumbprint);\n'
      + '        yield* TestClock.adjust("31 days");\n'
      + '        expect(yield* refused(idle.access_token, key.thumbprint)).toMatchObject({\n'
      + '          _tag: "ServerAuthInvalidCredentialError",\n'
      + '          credentialFailureReason: "session_expired",\n'
      + '        });\n',
      '        // Idle past the 365-day renewal window, the device pairs again.\n'
      + '        const idle = yield* pair(key.thumbprint);\n'
      + '        yield* TestClock.adjust("366 days");\n'
      + '        expect(yield* refused(idle.access_token, key.thumbprint)).toMatchObject({\n'
      + '          _tag: "ServerAuthInvalidCredentialError",\n'
      + '          credentialFailureReason: "session_expired",\n'
      + '        });\n',
      'replace'],
    ['            .authenticateHttpRequest(makeBearerRequest(bearer.access_token))\n',
      '            .authenticateHttpRequest(makeBearerRequest(expiredBearer.access_token))\n',
      'replace'],
  ],
  'apps/server/src/auth/SessionStore.ts': [
    ['import * as ServerSecretStore from "./ServerSecretStore.ts";\n',
      'import { restoreLegacyFileRead } from "../RubatoLegacyGrants.ts";\n'],
    ['      // The token\'s own expiry is ignored here: the session row\'s expiry is the renewal window.\n'
      + '      if (claims.rnw !== 1 || claims.jkt !== input.proofKeyThumbprint) {\n'
      + '        return yield* new SessionTokenNotRenewableError({ sessionId: claims.sid });\n'
      + '      }\n',
      '      // Rubato: allow an active legacy direct-pairing bearer session (one-time-token)\n'
      + '      // to upgrade once into a renewable DPoP session bound to the caller\'s DPoP key.\n'
      + '      const isLegacyPairingBearerUpgrade =\n'
      + '        claims.rnw !== 1 &&\n'
      + '        claims.method === "bearer-access-token" &&\n'
      + '        claims.sub === "one-time-token" &&\n'
      + '        claims.jkt === undefined;\n'
      + '      // The token\'s own expiry is ignored for renewable DPoP tokens: the session row\'s expiry is the renewal window.\n'
      + '      if (\n'
      + '        !isLegacyPairingBearerUpgrade &&\n'
      + '        (claims.rnw !== 1 || claims.jkt !== input.proofKeyThumbprint)\n'
      + '      ) {\n'
      + '        return yield* new SessionTokenNotRenewableError({ sessionId: claims.sid });\n'
      + '      }\n',
      'replace'],
    ['      yield* input.consumeProof;\n'
      + '      const expiresAt = DateTime.add(now, { milliseconds: Duration.toMillis(input.ttl) });\n',
      '      if (isLegacyPairingBearerUpgrade) {\n'
      + '        const tokenExpiresAt = DateTime.make(claims.exp);\n'
      + '        if (Option.isNone(tokenExpiresAt)) {\n'
      + '          return yield* new InvalidSessionExpirationClaimError({\n'
      + '            sessionId: claims.sid,\n'
      + '            expirationClaim: claims.exp,\n'
      + '          });\n'
      + '        }\n'
      + '        if (tokenExpiresAt.value.epochMilliseconds <= now.epochMilliseconds) {\n'
      + '          return yield* new SessionTokenExpiredError({\n'
      + '            sessionId: claims.sid,\n'
      + '            expiresAt: tokenExpiresAt.value,\n'
      + '            observedAt: now,\n'
      + '          });\n'
      + '        }\n'
      + '        if (row.value.method !== "bearer-access-token" || row.value.subject !== "one-time-token") {\n'
      + '          return yield* new SessionTokenNotRenewableError({ sessionId: claims.sid });\n'
      + '        }\n'
      + '        yield* input.consumeProof;\n'
      + '        const revoked = yield* authSessions\n'
      + '          .revoke({ sessionId: claims.sid, revokedAt: now })\n'
      + '          .pipe(\n'
      + '            Effect.mapError(\n'
      + '              (cause) => new SessionCredentialIssueError({ sessionId: claims.sid, cause }),\n'
      + '            ),\n'
      + '          );\n'
      + '        if (!revoked) {\n'
      + '          return yield* new SessionTokenNotRenewableError({ sessionId: claims.sid });\n'
      + '        }\n'
      + '        yield* Ref.update(connectedSessionsRef, (current) => {\n'
      + '          const next = new Map(current);\n'
      + '          next.delete(claims.sid);\n'
      + '          return next;\n'
      + '        });\n'
      + '        yield* emitRemoved(claims.sid);\n'
      + '        return yield* issue({\n'
      + '          method: "dpop-access-token",\n'
      + '          subject: row.value.subject,\n'
      + '          scopes: row.value.scopes,\n'
      + '          proofKeyThumbprint: input.proofKeyThumbprint,\n'
      + '          ttl: input.ttl,\n'
      + '          renewalWindow: input.renewalWindow,\n'
      + '          client: toClientMetadata(row.value.client),\n'
      + '          ...(claims.rtc ? { runtimeModeCeiling: claims.rtc } : {}),\n'
      + '        });\n'
      + '      }\n'
      + '      yield* input.consumeProof;\n'
      + '      const expiresAt = DateTime.add(now, { milliseconds: Duration.toMillis(input.ttl) });\n',
      'replace'],
    ['    verify,\n    issueWebSocketToken,\n    verifyWebSocketToken,\n',
      '    // Rubato: an old-only grant reads files again (RubatoLegacyGrants.ts, phone-edits.mjs).\n'
        + '    verify: Effect.fn("RubatoLegacyGrants.verify")((token) => Effect.map(verify(token), restoreLegacyFileRead)),\n'
        + '    issueWebSocketToken,\n'
        + '    verifyWebSocketToken: Effect.fn("RubatoLegacyGrants.verifyWebSocketToken")((token) =>\n'
        + '      Effect.map(verifyWebSocketToken(token), restoreLegacyFileRead)),\n',
      'replace'],
  ],
  'packages/client-runtime/src/authorization/service.ts': [
    ['      readonly bearerToken: string;\n'
      + '      readonly connectionMethod: ClientConnectionMethod;\n'
      + '    }) => Effect.Effect<AuthorizedRemoteEnvironment, ConnectionAttemptError>;\n',
      '      readonly bearerToken: string;\n'
      + '      readonly connectionMethod: ClientConnectionMethod;\n'
      + '      readonly upgradeConnectionId?: string;\n'
      + '    }) => Effect.Effect<AuthorizedRemoteEnvironment, ConnectionAttemptError>;\n',
      'replace'],
    ['  const authorizeBearer = Effect.fn("clientRuntime.connection.remote.authorizeBearer")(\n'
      + '    function* (input: {\n'
      + '      readonly expectedEnvironmentId: Parameters<\n'
      + '        RemoteEnvironmentAuthorization["Service"]["authorizeBearer"]\n'
      + '      >[0]["expectedEnvironmentId"];\n'
      + '      readonly httpBaseUrl: string;\n'
      + '      readonly wsBaseUrl: string;\n'
      + '      readonly bearerToken: string;\n'
      + '      readonly connectionMethod: ClientConnectionMethod;\n'
      + '    }) {\n'
      + '      const descriptor = yield* verifyDirectEndpoint(input);\n',
      '  const authorizeBearer = Effect.fn("clientRuntime.connection.remote.authorizeBearer")(\n'
      + '    function* (\n'
      + '      input: {\n'
      + '        readonly expectedEnvironmentId: Parameters<\n'
      + '          RemoteEnvironmentAuthorization["Service"]["authorizeBearer"]\n'
      + '        >[0]["expectedEnvironmentId"];\n'
      + '        readonly httpBaseUrl: string;\n'
      + '        readonly wsBaseUrl: string;\n'
      + '        readonly bearerToken: string;\n'
      + '        readonly connectionMethod: ClientConnectionMethod;\n'
      + '      },\n'
      + '      checkedDescriptor?: ExecutionEnvironmentDescriptor,\n'
      + '    ) {\n'
      + '      const descriptor = checkedDescriptor ?? (yield* verifyDirectEndpoint(input));\n',
      'replace'],
    ['  const authorizeDirectDpop = Effect.fn("clientRuntime.connection.remote.authorizeDirectDpop")(\n'
      + '    function* (\n'
      + '      input: Parameters<RemoteEnvironmentAuthorization["Service"]["authorizeDirectDpop"]>[0],\n'
      + '    ) {\n'
      + '      const descriptor = yield* verifyDirectEndpoint({\n'
      + '        expectedEnvironmentId: input.expectedEnvironmentId,\n'
      + '        httpBaseUrl: input.httpBaseUrl,\n'
      + '        connectionMethod: "direct",\n'
      + '      });\n',
      '  const authorizeDirectDpop = Effect.fn("clientRuntime.connection.remote.authorizeDirectDpop")(\n'
      + '    function* (\n'
      + '      input: Parameters<RemoteEnvironmentAuthorization["Service"]["authorizeDirectDpop"]>[0],\n'
      + '      checkedDescriptor?: ExecutionEnvironmentDescriptor,\n'
      + '    ) {\n'
      + '      const descriptor =\n'
      + '        checkedDescriptor ??\n'
      + '        (yield* verifyDirectEndpoint({\n'
      + '          expectedEnvironmentId: input.expectedEnvironmentId,\n'
      + '          httpBaseUrl: input.httpBaseUrl,\n'
      + '          connectionMethod: "direct",\n'
      + '        }));\n',
      'replace'],
    ['  return RemoteEnvironmentAuthorization.of({\n'
      + '    authorizeBearer,\n',
      '  // Rubato: silently upgrade an active legacy direct-pairing bearer credential into a\n'
      + '  // renewable DPoP credential when the host supports renewal; fall back to bearer otherwise.\n'
      + '  const tryUpgradeDirectBearer = Effect.fn(\n'
      + '    "clientRuntime.connection.remote.tryUpgradeDirectBearer",\n'
      + '  )(function* (input: {\n'
      + '    readonly expectedEnvironmentId: EnvironmentId;\n'
      + '    readonly connectionId: string;\n'
      + '    readonly httpBaseUrl: string;\n'
      + '    readonly wsBaseUrl: string;\n'
      + '    readonly bearerToken: string;\n'
      + '    readonly descriptor: ExecutionEnvironmentDescriptor;\n'
      + '  }) {\n'
      + '    if (input.descriptor.capabilities.accessTokenRenewal !== true) {\n'
      + '      return null;\n'
      + '    }\n'
      + '    const upgraded = yield* directTokenLocks.withLock(\n'
      + '      input.connectionId,\n'
      + '      Effect.gen(function* () {\n'
      + '        const stored = yield* credentials.get(input.connectionId);\n'
      + '        if (Option.isSome(stored) && stored.value._tag === "DpopConnectionCredential") {\n'
      + '          return true;\n'
      + '        }\n'
      + '        const proof = yield* signer\n'
      + '          .createProof({\n'
      + '            method: "POST",\n'
      + '            url: environmentEndpointUrl(input.httpBaseUrl, "/oauth/token"),\n'
      + '          })\n'
      + '          .pipe(Effect.option);\n'
      + '        if (Option.isNone(proof)) {\n'
      + '          return false;\n'
      + '        }\n'
      + '        const access = yield* exchangeRemoteDpopAccessToken({\n'
      + '          httpBaseUrl: input.httpBaseUrl,\n'
      + '          credential: input.bearerToken,\n'
      + '          credentialType: AuthAccessTokenType,\n'
      + '          dpopProof: proof.value,\n'
      + '        }).pipe(\n'
      + '          Effect.provideService(HttpClient.HttpClient, httpClient),\n'
      + '          Effect.withSpan("environment.authorization.directUpgrade"),\n'
      + '          Effect.option,\n'
      + '        );\n'
      + '        if (Option.isNone(access)) {\n'
      + '          return false;\n'
      + '        }\n'
      + '        const renewed = new DpopConnectionCredential({\n'
      + '          accessToken: access.value.access_token,\n'
      + '          expiresAtEpochMs: (yield* Clock.currentTimeMillis) + access.value.expires_in * 1_000,\n'
      + '        });\n'
      + '        yield* credentials.put(input.connectionId, renewed);\n'
      + '        return true;\n'
      + '      }),\n'
      + '    );\n'
      + '    if (!upgraded) {\n'
      + '      return null;\n'
      + '    }\n'
      + '    return yield* authorizeDirectDpop(\n'
      + '      {\n'
      + '        expectedEnvironmentId: input.expectedEnvironmentId,\n'
      + '        connectionId: input.connectionId,\n'
      + '        httpBaseUrl: input.httpBaseUrl,\n'
      + '        wsBaseUrl: input.wsBaseUrl,\n'
      + '      },\n'
      + '      input.descriptor,\n'
      + '    );\n'
      + '  });\n'
      + '\n'
      + '  return RemoteEnvironmentAuthorization.of({\n'
      + '    authorizeBearer: Effect.fn("RemoteEnvironmentAuthorization.authorizeBearer")(function* (\n'
      + '      input,\n'
      + '    ) {\n'
      + '        if (input.upgradeConnectionId !== undefined) {\n'
      + '          const descriptor = yield* verifyDirectEndpoint(input);\n'
      + '          const upgraded = yield* tryUpgradeDirectBearer({\n'
      + '            expectedEnvironmentId: input.expectedEnvironmentId,\n'
      + '            connectionId: input.upgradeConnectionId,\n'
      + '            httpBaseUrl: input.httpBaseUrl,\n'
      + '            wsBaseUrl: input.wsBaseUrl,\n'
      + '            bearerToken: input.bearerToken,\n'
      + '            descriptor,\n'
      + '          });\n'
      + '          if (upgraded !== null) {\n'
      + '            return upgraded;\n'
      + '          }\n'
      + '          return yield* authorizeBearer(input, descriptor);\n'
      + '        }\n'
      + '        return yield* authorizeBearer(input);\n'
      + '    }),\n',
      'replace'],
  ],
  'packages/client-runtime/src/connection/resolver.ts': [
    ['        : yield* remote.authorizeBearer({\n'
      + '            expectedEnvironmentId: target.environmentId,\n'
      + '            httpBaseUrl: profile.httpBaseUrl,\n'
      + '            wsBaseUrl: profile.wsBaseUrl,\n'
      + '            bearerToken: credential.token,\n'
      + '            connectionMethod: "direct",\n'
      + '          });\n',
      '        : yield* remote.authorizeBearer({\n'
      + '            expectedEnvironmentId: target.environmentId,\n'
      + '            httpBaseUrl: profile.httpBaseUrl,\n'
      + '            wsBaseUrl: profile.wsBaseUrl,\n'
      + '            bearerToken: credential.token,\n'
      + '            connectionMethod: "direct",\n'
      + '            upgradeConnectionId: credentialConnectionId(target.connectionId),\n'
      + '          });\n',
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
    ['  "/settings/about",\n  "/settings/open-source-licenses",\n]);', '  "/settings/phone",\n'],
  ],
};
