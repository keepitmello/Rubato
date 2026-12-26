import { describe, expect, it, vi } from "vite-plus/test";
import type { BulkThreadActionsPlan } from "@t3tools/client-runtime/state/thread-selection";

import { buildRubatoSelectionBarModel } from "./rubatoSelectionBarModel";

describe("buildRubatoSelectionBarModel", () => {
  it("keeps both save and remove directions for mixed sets and never offers delete or snooze", () => {
    const onWatchLater = vi.fn();
    const plan = {
      primaryAction: "settle",
      secondaryAction: "snooze",
      settle: [{}],
      unsettle: [{}],
      snooze: [{}],
      unsnooze: [],
      pin: [{}],
      unpin: [{}],
      regenerateTitle: [{}],
      markUnread: [{}],
      archive: [{}],
      delete: [{}],
    } as unknown as BulkThreadActionsPlan;

    const model = buildRubatoSelectionBarModel({
      plan,
      selectedCount: 2,
      busy: false,
      watchLaterCount: 1,
      removeCount: 1,
      copy: (key) => key,
      onSettle: vi.fn(),
      onUnsettle: vi.fn(),
      onWatchLater,
      onPin: vi.fn(),
      onUnpin: vi.fn(),
      onArchive: vi.fn(),
    });

    expect(model.save).toBe(true);
    expect(model.canToggle).toBe(true);
    expect(model.moreMenuActions.map((a) => a.id)).toEqual([
      "unsettle",
      "remove",
      "pin",
      "unpin",
      "archive",
    ]);
    model.handleMoreAction({ nativeEvent: { event: "remove" } });
    expect(onWatchLater).toHaveBeenCalledWith(false);
  });
});
