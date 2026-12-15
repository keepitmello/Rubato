import { availableParallelism } from "node:os"
import { describe, expect, test } from "bun:test"

import {
  DEFAULT_GLOBAL_CONCURRENCY,
  DEFAULT_RESIDENCY_MAX_CHILDREN,
  resolveRubatoTaskSettings,
} from "@rubato/config-core"

describe("task settings", () => {
  test("#given no residency override #when settings parse #then defaults residency and global caps to at least thirty or cpu multiple", () => {
    // given
    const expected = Math.max(DEFAULT_RESIDENCY_MAX_CHILDREN, availableParallelism() * 3)

    // when
    const settings = resolveRubatoTaskSettings({})
    const twoCpuSettings = resolveRubatoTaskSettings({}, () => 2)
    const sixteenCpuSettings = resolveRubatoTaskSettings({}, () => 16)

    // then
    expect(settings.residency_max_children).toBe(expected)
    expect(twoCpuSettings.residency_max_children).toBe(DEFAULT_RESIDENCY_MAX_CHILDREN)
    expect(sixteenCpuSettings.residency_max_children).toBe(48)
    expect(twoCpuSettings.global_concurrency).toBe(DEFAULT_GLOBAL_CONCURRENCY)
    expect(resolveRubatoTaskSettings({}, () => 20).global_concurrency).toBe(40)
    expect(resolveRubatoTaskSettings({ global_concurrency: 3 }, () => 6).global_concurrency).toBe(3)
  })
})
