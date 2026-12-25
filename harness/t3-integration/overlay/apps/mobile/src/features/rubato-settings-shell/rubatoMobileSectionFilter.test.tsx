// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  matchesRubatoMobileRowFilter,
  matchesRubatoMobileSectionFilter,
  RubatoMobileSettingsScope,
  useRubatoHideProjectOverrides,
  useRubatoMobileSectionFilter,
  useRubatoNestedSettingsPage,
  useRubatoSuppressChromeNotice,
} from "./rubatoMobileSectionFilter";

function DummyRow(_props: { readonly target?: string }) {
  return null;
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

describe("matchesRubatoMobileSectionFilter", () => {
  it("filters sections by excludeTitles and onlyTitles", () => {
    expect(
      matchesRubatoMobileSectionFilter("Preview browser", <DummyRow />, {
        excludeTitles: new Set(["Preview browser"]),
      }),
    ).toBe(false);
    expect(
      matchesRubatoMobileSectionFilter("Default workspace", <DummyRow />, {
        excludeTitles: new Set(["Preview browser"]),
      }),
    ).toBe(true);
    expect(
      matchesRubatoMobileSectionFilter("Language", <DummyRow />, {
        onlyTitles: new Set(["Project grouping"]),
      }),
    ).toBe(false);
    expect(
      matchesRubatoMobileSectionFilter("Project grouping", <DummyRow />, {
        onlyTitles: new Set(["Project grouping"]),
      }),
    ).toBe(true);
  });

  it("suppresses untitled single-row sections whose only row target is excluded", () => {
    const filter = { excludeRowTargets: new Set(["SettingsLanguage"]) };
    expect(
      matchesRubatoMobileSectionFilter(undefined, <DummyRow target="SettingsLanguage" />, filter),
    ).toBe(false);
  });

  it("keeps multi-row sections when only one row target is excluded", () => {
    const filter = { excludeRowTargets: new Set(["SettingsThreadRows"]) };
    expect(
      matchesRubatoMobileSectionFilter(
        undefined,
        [
          <DummyRow key="usage" />,
          <DummyRow key="rows" target="SettingsThreadRows" />,
        ],
        filter,
      ),
    ).toBe(true);
    expect(matchesRubatoMobileRowFilter("SettingsThreadRows", filter)).toBe(false);
    expect(matchesRubatoMobileRowFilter("SettingsLanguage", filter)).toBe(true);
  });
});

describe("RubatoMobileSettingsScope", () => {
  function Probe() {
    const nested = useRubatoNestedSettingsPage();
    const filter = useRubatoMobileSectionFilter();
    const hideProjectOverrides = useRubatoHideProjectOverrides();
    const suppressChromeNotice = useRubatoSuppressChromeNotice();
    return (
      <div
        data-nested={String(nested)}
        data-exclude-titles={[...(filter?.excludeTitles ?? [])].join(",")}
        data-exclude-rows={[...(filter?.excludeRowTargets ?? [])].join(",")}
        data-hide-overrides={String(hideProjectOverrides)}
        data-suppress-notice={String(suppressChromeNotice)}
      />
    );
  }

  it("defaults to non-nested with no filters outside a scope", () => {
    act(() => root.render(<Probe />));
    const el = container.firstElementChild as HTMLElement;
    expect(el.dataset.nested).toBe("false");
    expect(el.dataset.excludeTitles).toBe("");
    expect(el.dataset.excludeRows).toBe("");
    expect(el.dataset.hideOverrides).toBe("false");
    expect(el.dataset.suppressNotice).toBe("false");
  });

  it("propagates nested, filter, hideProjectOverrides, and suppressChromeNotice flags", () => {
    act(() =>
      root.render(
        <RubatoMobileSettingsScope
          excludeTitles={["Preview browser"]}
          excludeRowTargets={["SettingsLanguage"]}
          hideProjectOverrides
          suppressChromeNotice
        >
          <Probe />
        </RubatoMobileSettingsScope>,
      ),
    );
    const el = container.firstElementChild as HTMLElement;
    expect(el.dataset.nested).toBe("true");
    expect(el.dataset.excludeTitles).toBe("Preview browser");
    expect(el.dataset.excludeRows).toBe("SettingsLanguage");
    expect(el.dataset.hideOverrides).toBe("true");
    expect(el.dataset.suppressNotice).toBe("true");
  });
});
