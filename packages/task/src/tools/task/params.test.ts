import { describe, expect, test } from "bun:test"

import { TASK_SUMMARY_MAX_LENGTH } from "../../task-summary"
import { buildTaskToolParams, TaskToolParams } from "./params"

describe("TaskToolParams", () => {
  test("#given the schema #when inspected #then it exposes prompt model XOR preset effort summary and fast", () => {
    expect(TaskToolParams.type).toBe("object")
    expect(Object.keys(TaskToolParams.properties)).toEqual(["prompt", "tier", "model", "preset", "effort", "summary", "fast"])
  })

  test("#given the schema #when fast is inspected #then it is an optional boolean", () => {
    expect(TaskToolParams.properties.fast.type).toBe("boolean")
    expect(TaskToolParams.required).not.toContain("fast")
  })

  test("#given the schema #when properties are inspected #then removed public fields are absent", () => {
    const propertyKeys = Object.keys(TaskToolParams.properties)

    expect(propertyKeys).not.toContain("category")
    expect(propertyKeys).not.toContain("subagent_type")
    expect(propertyKeys).not.toContain("run_in_background")
    expect(propertyKeys).not.toContain("load_skills")
    expect(propertyKeys).not.toContain("reasoning")
    expect(propertyKeys).not.toContain("tasks")
    expect(propertyKeys).not.toContain("task_summary")
    expect(propertyKeys).not.toContain("description")
    expect(propertyKeys).not.toContain("name")
  })

  test("#given the schema #when required fields are read #then prompt is required", () => {
    expect(TaskToolParams.required).toEqual(["prompt"])
  })

  test("#given the schema #when summary is inspected #then it sits after effort with the schema length limit", () => {
    const keys = Object.keys(TaskToolParams.properties)
    expect(keys.indexOf("summary")).toBe(keys.indexOf("effort") + 1)
    expect(TaskToolParams.properties.summary).toMatchObject({ maxLength: TASK_SUMMARY_MAX_LENGTH })
  })

  test("#given effort controls #when schemas are inspected #then only public Agent efforts are exposed", () => {
    const levels = TaskToolParams.properties.effort.anyOf.map((entry) => entry.const)
    expect(levels).toEqual(["minimal", "low", "medium", "high", "xhigh", "max"])
  })

  test("#given live models #when the schema is built #then model admission is encoded as an enum", () => {
    const schema = buildTaskToolParams(["xai/grok-4.7", "openai/gpt-5.6-sol"])
    expect(Reflect.get(schema.properties.model, "enum")).toEqual(["openai/gpt-5.6-sol", "xai/grok-4.7"])
  })

  test("#given a late live registry #when the schema is read #then the enum reflects its current models", () => {
    let models: readonly string[] = []
    const schema = buildTaskToolParams(() => models)
    expect(Reflect.get(schema.properties.model, "enum")).toBeUndefined()

    models = ["xai/grok-4.7"]
    expect(Reflect.get(schema.properties.model, "enum")).toEqual(["xai/grok-4.7"])
  })
})
