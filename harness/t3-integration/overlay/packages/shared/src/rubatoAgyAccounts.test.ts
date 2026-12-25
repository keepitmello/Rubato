import { describe, expect, it } from "vite-plus/test";

import {
  agyAccounts,
  agyAccountsSummary,
  agyPickerTag,
  agySignInView,
  agyUnifiedAccountAliases,
  agyUnifiedAliasForInstance,
  customLocalAgyAgentOf,
  isLocalAgyInstanceConfig,
  mapLegacyLocalAgySelection,
  nextAgyAccountSlot,
  normalizeUnifiedAgyFavorites,
  normalizeUnifiedAgySelection,
  unifiedAgyFavoriteToggleChanges,
  type AgyLiveInput,
  type UnifiedAgyProviderLike,
} from "./rubatoAgyAccounts.ts";

const agent = (value: string) => ({ name: "RUBATO_LOCAL_AGY_AGENT", value });
const isolated = { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" };
const ready = (models: string[] = ["Gemini 4 Neon"]): AgyLiveInput => ({
  status: "ready",
  models: models.map((name) => ({ name })),
});

describe("agyAccounts", () => {
  it("counts the lead and Helena on the agy CLI login as one account with two system prompts", () => {
    const accounts = agyAccounts(
      [
        ["agy-rubato-lead", { displayName: "Antigravity", environment: [agent("rubato-lead")] }],
        ["agy-helena", { displayName: "헬레나", environment: [agent("헬레나")] }],
      ],
      new Map([["agy-rubato-lead", ready()], ["agy-helena", ready()]]),
    );
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ key: "agy-cli", isolated: false, state: "connected", models: ["Gemini 4 Neon"] });
    expect(accounts[0]!.prompts.map((prompt) => [prompt.name, prompt.agent])).toEqual([
      ["Antigravity", "rubato-lead"],
      ["헬레나", "헬레나"],
    ]);
    expect(agyAccountsSummary(accounts)).toEqual({ connected: 1, total: 1, off: false });
  });

  it("gives each separately signed-in Google profile its own account", () => {
    const accounts = agyAccounts(
      [
        ["agy-rubato-lead", { displayName: "Antigravity", environment: [agent("rubato-lead")] }],
        ["agy-rubato-lead-sub", { displayName: "Antigravity [sub]", environment: [agent("rubato-lead"), isolated] }],
        ["antigravity", { displayName: "Plain T3" }],
      ],
      new Map([["agy-rubato-lead", ready()], ["agy-rubato-lead-sub", { status: "error", models: [] }]]),
    );
    expect(accounts.map((account) => [account.key, account.name, account.state])).toEqual([
      ["agy-cli", null, "connected"],
      ["agy-rubato-lead-sub", "Antigravity [sub]", "signin"],
      ["antigravity", "Plain T3", "signin"],
    ]);
    expect(agyAccountsSummary(accounts)).toEqual({ connected: 1, total: 3, off: false });
  });

  it("puts another agent on an isolated login under that login's account", () => {
    const login = { name: "RUBATO_LOCAL_AGY_LOGIN", value: "agy-rubato-lead-sub" };
    const accounts = agyAccounts(
      [
        ["agy-helena-sub", { displayName: "헬레나", environment: [agent("헬레나"), isolated, login] }],
        ["agy-rubato-lead-sub", { displayName: "Antigravity [sub]", environment: [agent("rubato-lead"), isolated] }],
      ],
      new Map([["agy-rubato-lead-sub", ready()]]),
    );
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ key: "agy-rubato-lead-sub", name: "Antigravity [sub]", state: "connected" });
    expect(accounts[0]!.prompts.map((prompt) => [prompt.instanceId, prompt.agent])).toEqual([
      ["agy-rubato-lead-sub", "rubato-lead"],
      ["agy-helena-sub", "헬레나"],
    ]);
  });

  it("asks to sign in again when any agent on a shared login found it signed out, though its holder did not", () => {
    const login = { name: "RUBATO_LOCAL_AGY_LOGIN", value: "agy-rubato-lead-sub" };
    const entries = [
      ["agy-rubato-lead-sub", { displayName: "Antigravity [sub]", environment: [agent("rubato-lead"), isolated] }],
      ["agy-helena-sub", { displayName: "헬레나", environment: [agent("헬레나"), isolated, login] }],
    ] as const;
    const holder = { status: "ready", auth: { status: "authenticated" }, models: [{ name: "Gemini 4 Neon" }] };
    const signedOut = { status: "warning", auth: { status: "unauthenticated" }, models: [] };

    const [account] = agyAccounts(entries, new Map([["agy-rubato-lead-sub", holder], ["agy-helena-sub", signedOut]]));
    expect(account!.state).toBe("signin");
    // The holder's own "signed in" must not hide the sign-in button for the login.
    expect(agySignInView(account!, holder).auth.status).toBe("unauthenticated");

    const [healthy] = agyAccounts(entries, new Map([["agy-rubato-lead-sub", holder], ["agy-helena-sub", holder]]));
    expect(healthy!.state).toBe("connected");
    expect(agySignInView(healthy!, holder)).toBe(holder);
  });

  it("ignores a turned-off agent's sign-in state on a shared login", () => {
    const login = { name: "RUBATO_LOCAL_AGY_LOGIN", value: "agy-rubato-lead-sub" };
    const [account] = agyAccounts(
      [
        ["agy-rubato-lead-sub", { environment: [agent("rubato-lead"), isolated] }],
        ["agy-helena-sub", { environment: [agent("헬레나"), isolated, login], enabled: false }],
      ],
      new Map([
        ["agy-rubato-lead-sub", ready()],
        ["agy-helena-sub", { status: "warning", auth: { status: "unauthenticated" }, models: [] }],
      ]),
    );
    expect(account!.state).toBe("connected");
  });

  it("turns the CLI login off only when every system prompt on it is off", () => {
    const entries = [
      ["agy-rubato-lead", { environment: [agent("rubato-lead")], enabled: false }],
      ["agy-helena", { environment: [agent("헬레나")] }],
    ] as const;
    expect(agyAccounts(entries, new Map())[0]!.state).toBe("checking");
    expect(agyAccounts(entries, new Map([["agy-helena", { status: "error", models: [] }]]))[0]!.state).toBe("absent");
    const off = agyAccounts([[entries[0][0], entries[0][1]]], new Map());
    expect(off[0]!.state).toBe("off");
    expect(agyAccountsSummary(off)).toEqual({ connected: 0, total: 1, off: true });
  });
});

describe("unified AGY migration & favorites normalization", () => {
  const login = (owner: string) => ({ name: "RUBATO_LOCAL_AGY_LOGIN", value: owner });
  const instances = {
    rubato: { driver: "rubato-pi", displayName: "Rubato" },
    "agy-rubato-lead-sub": {
      driver: "antigravity",
      displayName: "Antigravity [sub]",
      enabled: true,
      environment: [agent("rubato-lead"), isolated],
    },
    "agy-rubato-lead-sub-helena": {
      driver: "antigravity",
      displayName: "헬레나",
      enabled: true,
      environment: [agent("헬레나"), isolated, login("agy-rubato-lead-sub")],
    },
    "agy-rubato-lead-sub2": {
      driver: "antigravity",
      displayName: "main",
      enabled: true,
      environment: [agent("rubato-lead"), isolated],
    },
    "agy-rubato-lead-sub3": {
      driver: "antigravity",
      displayName: "sub2",
      enabled: true,
      environment: [agent("rubato-lead"), isolated],
    },
    "antigravity-plain": {
      driver: "antigravity",
      displayName: "Third-Party AGY",
      enabled: true,
      environment: [],
    },
  };
  const accountNames = {
    "agy-rubato-lead-sub": "sub",
    "agy-rubato-lead-sub3": "sub2",
  };
  const reasoningCap = {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        type: "select",
        options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
      },
    ],
  };
  const providers: ReadonlyArray<UnifiedAgyProviderLike> = [
    {
      instanceId: "rubato",
      driver: "rubato-pi",
      enabled: true,
      models: [
        { slug: "anthropic/claude-opus-5-5", capabilities: reasoningCap },
        { slug: "agy/main/gemini-4-neon", capabilities: reasoningCap },
        { slug: "agy/main/gemini-4-hydrogen", capabilities: reasoningCap },
        { slug: "agy/sub/gemini-4-neon", capabilities: reasoningCap },
        { slug: "agy/sub2/gemini-4-neon", capabilities: reasoningCap },
      ],
    },
    {
      instanceId: "antigravity-plain",
      driver: "antigravity",
      enabled: true,
      models: [{ slug: "gemini-4-neon" }],
    },
  ];

  it("resolves account aliases matching companion-agy rules including custom agents on shared logins", () => {
    const aliases = agyUnifiedAccountAliases(instances, accountNames);
    expect(aliases.get("agy-rubato-lead-sub2")?.alias).toBe("main");
    expect(aliases.get("agy-rubato-lead-sub")?.alias).toBe("sub");
    expect(aliases.get("agy-rubato-lead-sub3")?.alias).toBe("sub2");
    expect(agyUnifiedAliasForInstance("agy-rubato-lead-sub-helena", instances, accountNames)).toBe("sub");
    expect(isLocalAgyInstanceConfig(instances["agy-rubato-lead-sub2"])).toBe(true);
    expect(isLocalAgyInstanceConfig(instances["antigravity-plain"])).toBe(false);
    expect(customLocalAgyAgentOf(instances["agy-rubato-lead-sub2"])).toBeNull();
    expect(customLocalAgyAgentOf(instances["agy-rubato-lead-sub-helena"])).toBe("헬레나");
  });

  it("keeps isolated sub accounts non-primary with their own label when no primary account exists", () => {
    const onlySub2 = {
      "agy-rubato-lead-sub2": {
        driver: "antigravity",
        displayName: "Antigravity [sub2]",
        enabled: true,
        environment: [agent("rubato-lead"), isolated],
      },
    };
    const aliases = agyUnifiedAccountAliases(onlySub2);
    expect(aliases.get("agy-rubato-lead-sub2")).toEqual({
      alias: "sub2",
      ownerInstanceId: "agy-rubato-lead-sub2",
      primary: false,
      label: "sub2",
    });
    expect(agyUnifiedAliasForInstance("agy-rubato-lead-sub2", onlySub2)).toBe("sub2");
  });

  it("maps legacy local-AGY selections to unified rubato-pi routes and translates thought_level to reasoningEffort", () => {
    const mainMapped = mapLegacyLocalAgySelection(
      {
        instanceId: "agy-rubato-lead-sub2",
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "medium" }],
      },
      { instances, accountNames, providers },
    );
    expect(mainMapped).toEqual({
      selection: {
        instanceId: "rubato",
        model: "agy/main/gemini-4-neon",
        options: [{ id: "reasoningEffort", value: "medium" }],
      },
      migratedFromInstanceId: "agy-rubato-lead-sub2",
      customAgent: null,
    });

    const helenaMapped = mapLegacyLocalAgySelection(
      {
        instanceId: "agy-rubato-lead-sub-helena",
        model: "gemini-4-neon-high",
      },
      { instances, accountNames, providers },
    );
    expect(helenaMapped).toEqual({
      selection: {
        instanceId: "rubato",
        model: "agy/sub/gemini-4-neon",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      migratedFromInstanceId: "agy-rubato-lead-sub-helena",
      customAgent: "헬레나",
    });

    // Clamps out-of-range thinking level cleanly (xhigh -> high) and handles default placeholder.
    const clamped = mapLegacyLocalAgySelection(
      {
        instanceId: "agy-rubato-lead-sub3",
        model: "default",
        options: [{ id: "thought_level", value: "xhigh" }],
      },
      { instances, accountNames, providers },
    );
    expect(clamped?.selection).toEqual({
      instanceId: "rubato",
      model: "agy/sub2/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "high" }],
    });

    const claudeProviders: ReadonlyArray<UnifiedAgyProviderLike> = [
      {
        instanceId: "rubato",
        driver: "rubato-pi",
        enabled: true,
        models: [
          {
            slug: "agy/main/claude-opus-5-5",
            capabilities: { optionDescriptors: [{ id: "reasoningEffort", type: "select", options: [{ id: "low" }, { id: "medium" }, { id: "high" }] }] },
          },
          {
            slug: "agy/sub/claude-sonnet-5-5",
            capabilities: { optionDescriptors: [{ id: "reasoningEffort", type: "select", options: [{ id: "low" }, { id: "medium" }, { id: "high" }] }] },
          },
        ],
      },
    ];
    const claudeMapped = mapLegacyLocalAgySelection(
      { instanceId: "agy-rubato-lead-sub2", model: "claude-opus-5-5-high" },
      { instances, accountNames, providers: claudeProviders },
    );
    expect(claudeMapped?.selection).toEqual({
      instanceId: "rubato",
      model: "agy/main/claude-opus-5-5",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    const claudeSubMapped = mapLegacyLocalAgySelection(
      { instanceId: "agy-rubato-lead-sub-helena", model: "claude-sonnet-5-5", options: [{ id: "thought_level", value: "xhigh" }] },
      { instances, accountNames, providers: claudeProviders },
    );
    expect(claudeSubMapped?.selection).toEqual({
      instanceId: "rubato",
      model: "agy/sub/claude-sonnet-5-5",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
  });

  it("leaves non-local Antigravity selections and environments without unified agy/* untouched", () => {
    const plainSelection = { instanceId: "antigravity-plain", model: "gemini-4-neon" };
    expect(
      normalizeUnifiedAgySelection(plainSelection, { instances, accountNames, providers }),
    ).toBe(plainSelection);

    const noUnifiedProviders: ReadonlyArray<UnifiedAgyProviderLike> = [
      { instanceId: "rubato", driver: "rubato-pi", enabled: true, models: [{ slug: "anthropic/claude-opus-5-5" }] },
    ];
    const legacySelection = { instanceId: "agy-rubato-lead-sub2", model: "gemini-4-neon" };
    expect(
      normalizeUnifiedAgySelection(legacySelection, {
        instances,
        accountNames,
        providers: noUnifiedProviders,
      }),
    ).toBe(legacySelection);
  });

  it("normalizes and deduplicates legacy local-AGY favorites and clears ghost entries on unstar", () => {
    const rawFavorites = [
      { provider: "rubato", model: "anthropic/claude-opus-5-5" },
      { provider: "agy-rubato-lead-sub2", model: "gemini-4-neon" },
      { provider: "rubato", model: "agy/main/gemini-4-neon" },
      { provider: "agy-rubato-lead-sub-helena", model: "gemini-4-neon" },
      { provider: "antigravity-plain", model: "gemini-4-neon" },
    ];
    const normalized = normalizeUnifiedAgyFavorites(rawFavorites, {
      instances,
      accountNames,
      providers,
    });
    expect(normalized).toEqual([
      { provider: "rubato", model: "anthropic/claude-opus-5-5" },
      { provider: "rubato", model: "agy/main/gemini-4-neon" },
      { provider: "rubato", model: "agy/sub/gemini-4-neon" },
      { provider: "antigravity-plain", model: "gemini-4-neon" },
    ]);

    // Unstarring agy/main/gemini-4-neon removes BOTH the unified entry and the legacy entry.
    const unstarMain = unifiedAgyFavoriteToggleChanges(
      rawFavorites,
      "rubato",
      "agy/main/gemini-4-neon",
      { instances, accountNames, providers },
    );
    expect(unstarMain).toEqual({
      nextFavorite: false,
      changes: [
        { provider: "agy-rubato-lead-sub2", model: "gemini-4-neon", favorite: false },
        { provider: "rubato", model: "agy/main/gemini-4-neon", favorite: false },
      ],
    });

    // Unstarring agy/sub/gemini-4-neon (which only existed as a legacy helena favorite) removes the legacy entry too.
    const unstarSub = unifiedAgyFavoriteToggleChanges(
      rawFavorites,
      "rubato",
      "agy/sub/gemini-4-neon",
      { instances, accountNames, providers },
    );
    expect(unstarSub).toEqual({
      nextFavorite: false,
      changes: [
        { provider: "rubato", model: "agy/sub/gemini-4-neon", favorite: false },
        { provider: "agy-rubato-lead-sub-helena", model: "gemini-4-neon", favorite: false },
      ],
    });

    // Starring a non-favorited model adds only the unified rubato-pi entry.
    const starSub2 = unifiedAgyFavoriteToggleChanges(
      rawFavorites,
      "rubato",
      "agy/sub2/gemini-4-neon",
      { instances, accountNames, providers },
    );
    expect(starSub2).toEqual({
      nextFavorite: true,
      changes: [{ provider: "rubato", model: "agy/sub2/gemini-4-neon", favorite: true }],
    });
  });

  it("never silently falls back across accounts, ignores disabled rubato-pi providers, and drops unclampable efforts", () => {
    const instances = {
      "agy-rubato-lead-sub2": {
        driver: "antigravity",
        enabled: true,
        displayName: "Antigravity [sub2]",
        environment: [
          { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
          { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
        ],
      },
      "agy-rubato-lead-sub": {
        driver: "antigravity",
        enabled: true,
        displayName: "Antigravity [sub]",
        environment: [
          { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
          { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
        ],
      },
    };
    const accountNames = { "agy-rubato-lead-sub2": "main", "agy-rubato-lead-sub": "sub" };
    // Only main models exist in rubato-pi; sub has no unified model -> must NOT fall back to main!
    const mainOnlyProviders = [
      {
        instanceId: "rubato",
        driver: "rubato-pi",
        enabled: true,
        models: [
          {
            slug: "agy/main/gemini-4-neon",
            capabilities: {
              optionDescriptors: [
                {
                  id: "reasoningEffort",
                  type: "select",
                  options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
                },
              ],
            },
          },
        ],
      },
    ];
    expect(
      mapLegacyLocalAgySelection(
        { instanceId: "agy-rubato-lead-sub", model: "gemini-4-neon" },
        { instances, accountNames, providers: mainOnlyProviders },
      ),
    ).toBeNull();

    // Disabled rubato-pi provider must not be picked as migration target.
    const disabledProviders = [{ ...mainOnlyProviders[0]!, enabled: false }];
    expect(
      mapLegacyLocalAgySelection(
        { instanceId: "agy-rubato-lead-sub2", model: "gemini-4-neon" },
        { instances, accountNames, providers: disabledProviders },
      ),
    ).toBeNull();

    // Unknown/unclampable effort is dropped instead of passed through invalidly.
    const mapped = mapLegacyLocalAgySelection(
      {
        instanceId: "agy-rubato-lead-sub2",
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "bogus-level" }],
      },
      { instances, accountNames, providers: mainOnlyProviders },
    );
    expect(mapped?.selection).toEqual({
      instanceId: "rubato",
      model: "agy/main/gemini-4-neon",
    });
  });

  it("maps legacy local-AGY selections onto immutable instanceId unified slugs (#58)", () => {
    const instanceIdProviders: ReadonlyArray<UnifiedAgyProviderLike> = [
      {
        instanceId: "rubato",
        driver: "rubato-pi",
        enabled: true,
        models: [
          { slug: "agy/agy-rubato-lead-sub2/gemini-4-neon", capabilities: reasoningCap },
          { slug: "agy/agy-rubato-lead-sub/gemini-4-neon", capabilities: reasoningCap },
        ],
      },
    ];
    const mapped = mapLegacyLocalAgySelection(
      { instanceId: "agy-rubato-lead-sub-helena", model: "gemini-4-neon-high" },
      { instances, accountNames, providers: instanceIdProviders },
    );
    expect(mapped?.selection).toEqual({
      instanceId: "rubato",
      model: "agy/agy-rubato-lead-sub/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
  });
});

describe("agyPickerTag", () => {
  const picker = ["Neon 4", "Argon 4", "Neon 4 [sub]", "Argon 4 [sub]", "Neon 4 [sub2]"];
  it("reads each login's picker tag back off the Gemini rows", () => {
    expect(agyPickerTag({ key: "agy-rubato-lead-sub", name: "sub" }, undefined, picker)).toBe("sub");
    expect(agyPickerTag({ key: "agy-rubato-lead-sub2", name: "Antigravity [sub2]" }, undefined, picker)).toBe("sub2");
    expect(agyPickerTag({ key: "agy-rubato-lead-x", name: "Antigravity [x]" }, "sub2", picker)).toBe("sub2");
  });
  it("gives the login whose rows are plain no tag", () => {
    expect(agyPickerTag({ key: "agy-rubato-lead-main", name: "main" }, undefined, picker)).toBeNull();
    expect(agyPickerTag({ key: "agy-cli", name: null }, undefined, picker)).toBeNull();
  });
});

describe("nextAgyAccountSlot", () => {
  it("assigns the main slot when no primary Antigravity account exists", () => {
    expect(nextAgyAccountSlot([])).toEqual({ id: "agy-rubato-lead-main", defaultLabel: "Main" });
    expect(
      nextAgyAccountSlot([
        ["agy-rubato-lead-sub2", { displayName: "Antigravity [sub2]", environment: [agent("rubato-lead"), isolated] }],
      ]),
    ).toEqual({ id: "agy-rubato-lead-main", defaultLabel: "Main" });
  });

  it("assigns the next sub slot once a primary account is already configured", () => {
    expect(
      nextAgyAccountSlot([
        ["agy-rubato-lead", { displayName: "Antigravity", environment: [agent("rubato-lead")] }],
      ]),
    ).toEqual({ id: "agy-rubato-lead-sub", defaultLabel: "Antigravity [sub]" });

    expect(
      nextAgyAccountSlot([
        ["agy-rubato-lead-main", { displayName: "Main", environment: [agent("rubato-lead"), isolated] }],
      ]),
    ).toEqual({ id: "agy-rubato-lead-sub", defaultLabel: "Antigravity [sub]" });

    expect(
      nextAgyAccountSlot([
        ["agy-rubato-lead-main", { displayName: "Work", environment: [agent("rubato-lead"), isolated] }],
      ]),
    ).toEqual({ id: "agy-rubato-lead-sub", defaultLabel: "Antigravity [sub]" });

    expect(
      nextAgyAccountSlot(
        [
          ["agy-rubato-lead-main", { displayName: "Main", environment: [agent("rubato-lead"), isolated] }],
        ],
        { "agy-rubato-lead-main": "Work" },
      ),
    ).toEqual({ id: "agy-rubato-lead-sub", defaultLabel: "Antigravity [sub]" });

    expect(
      nextAgyAccountSlot(
        [
          ["agy-rubato-lead-sub", { displayName: "Antigravity [sub]", environment: [agent("rubato-lead"), isolated] }],
        ],
        { "agy-rubato-lead-sub": "main" },
      ),
    ).toEqual({ id: "agy-rubato-lead-sub2", defaultLabel: "Antigravity [sub2]" });
  });

  it("keeps main alias in agyUnifiedAccountAliases when the main slot has a custom name (#83)", () => {
    const instances = {
      "agy-rubato-lead-main": {
        driver: "antigravity",
        displayName: "Work",
        enabled: true,
        config: { binaryPath: "/usr/local/bin/agy", authMethod: "oauth-personal" },
        environment: [agent("rubato-lead"), isolated],
      },
    };
    const aliases = agyUnifiedAccountAliases(instances);
    expect(aliases.get("agy-rubato-lead-main")).toMatchObject({ alias: "main", primary: true });

    const renamed = agyUnifiedAccountAliases(
      {
        "agy-rubato-lead-main": {
          ...instances["agy-rubato-lead-main"],
          displayName: "Main",
        },
      },
      { "agy-rubato-lead-main": "Work" },
    );
    expect(renamed.get("agy-rubato-lead-main")).toMatchObject({ alias: "main", primary: true });
  });

  it("includes managed Antigravity slots with blank binaryPath while still rejecting relative paths", () => {
    const instances = {
      "agy-rubato-lead-main": {
        driver: "antigravity",
        displayName: "Antigravity",
        enabled: true,
        config: { binaryPath: "", authMethod: "oauth-personal" },
        environment: [agent("rubato-lead"), isolated],
      },
      "agy-rubato-lead-bad": {
        driver: "antigravity",
        displayName: "Bad",
        enabled: true,
        config: { binaryPath: "agy", authMethod: "oauth-personal" },
        environment: [agent("rubato-lead"), isolated],
      },
    };
    const aliases = agyUnifiedAccountAliases(instances);
    expect(aliases.get("agy-rubato-lead-main")).toMatchObject({ alias: "main", primary: true });
    expect(aliases.has("agy-rubato-lead-bad")).toBe(false);
  });
});

