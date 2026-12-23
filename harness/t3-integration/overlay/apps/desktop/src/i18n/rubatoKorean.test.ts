import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import * as ElectronApp from "../electron/ElectronApp.ts";
import dictionary from "@t3tools/shared/rubatoI18n.ko.json" with { type: "json" };
import { applyLanguage, m } from "./messages.ts";
import { RUBATO_MENU_WORDING } from "./rubatoKorean.ts";
import english from "./translations/en.json" with { type: "json" };
import korean from "./translations/ko.json" with { type: "json" };

// applyLanguage reads only the system languages, and only when the setting is "system".
const electronApp = {
  preferredSystemLanguages: Effect.succeed(["en-US"]),
} as unknown as ElectronApp.ElectronApp["Service"];
const switchTo = (language: string) =>
  Effect.runPromise(applyLanguage(language).pipe(Effect.provideService(ElectronApp.ElectronApp, electronApp)));

describe("the desktop's Korean wording", () => {
  it("keeps the menu bar's names, then Rubato's dictionary, then T3's Korean", async () => {
    await switchTo("ko");
    // Layer 1: macOS menu bar wording takes precedence over T3 and general dictionary.
    expect(m(msg`Reload`)).toBe(RUBATO_MENU_WORDING.exact.Reload);
    expect(m(msg`Close Window`)).toBe(RUBATO_MENU_WORDING.exact["Close Window"]);
    expect(m(msg({ context: "Edit menu item" })`Select All`)).toBe(RUBATO_MENU_WORDING.exact["Select All"]);
    expect(m(msg({ context: "menu bar title" })`Edit`)).toBe(RUBATO_MENU_WORDING.exact.Edit);
    expect(m(msg`About ${{ appName: "Rubato" }}`)).toBe("Rubato 정보");
    // Layer 2: Rubato's shared dictionary overrides T3's Korean.
    const dict = dictionary.exact as Record<string, string>;
    expect(m(msg`Cancel`)).toBe(dict.Cancel);
    expect(m(msg({ context: "button, grants a site permission" })`Allow`)).toBe(dict.Allow);
    // Neither has it: T3's Korean.
    const hash = Object.entries(english).find(([, source]) => source === "Bring All to Front")![0];
    expect(m(msg`Bring All to Front`)).toBe((korean as unknown as Record<string, string>)[hash]);

    await switchTo("en");
    expect(m(msg`Reload`)).toBe("Reload");
  });
});
