import { describe, expect, test } from "bun:test"
import { agyAccountRawLabel, AgyAccountConfigurationError, parseAgySettings, primaryAgyInstance } from "./agy-accounts.mjs"
import { agyInstance, agySelectionCases } from "./__fixtures__/agy-accounts"

describe("AGY primary account selection", () => {
  for (const { name, settings, expected } of agySelectionCases) {
    test(name, () => expect(primaryAgyInstance(settings)?.[0]).toBe(expected))
  }
  test("generic isolated labels fall back to the instance ID", () => {
    expect(agyAccountRawLabel("isolated", agyInstance("Antigravity", true))).toBe("isolated")
  })
  test("public diagnostics cannot be replaced by arbitrary error messages", () => {
    const error = new AgyAccountConfigurationError("no-eligible-account")
    const authored = AgyAccountConfigurationError.publicMessage(error)
    error.message = "secret"
    expect(AgyAccountConfigurationError.publicMessage(error)).toBe(authored)
    expect(AgyAccountConfigurationError.publicMessage(new Error("secret"))).toBeUndefined()
    expect(AgyAccountConfigurationError.publicMessage({ name: error.name, message: authored })).toBeUndefined()
  })
  for (const raw of ["{secret", "null", "[]"]) {
    test(`invalid settings ${raw}`, () => {
      expect(() => parseAgySettings(raw)).toThrow(AgyAccountConfigurationError)
      expect(() => parseAgySettings(raw)).toThrow("invalid JSON")
    })
  }
})
