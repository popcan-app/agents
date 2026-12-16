import { expect, test } from "bun:test"
import { s } from "./schema"

test("object sorts its keys and lists the required ones", () => {
  expect(JSON.stringify(s.object({ b: s.number(), a: s.optional(s.string({ maxLength: 3 })) }))).toBe(
    '{"type":"object","properties":{"a":{"type":"string","maxLength":3},"b":{"type":"number"}},"required":["b"],"additionalProperties":false}',
  )
})

test("the optional mark never reaches the schema", () => {
  const field = s.optional(s.integer())
  const { properties } = s.object({ a: field }) as { properties: { a: object } }
  expect(Object.getOwnPropertySymbols(properties.a)).toEqual([])
})

test("the other builders are plain JSON Schema", () => {
  expect(s.array(s.boolean())).toEqual({ type: "array", items: { type: "boolean" } })
  expect(s.record(s.any())).toEqual({ type: "object", additionalProperties: {} })
  expect(s.nullable(s.string())).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] })
  expect(s.enum([1, "a"])).toEqual({ enum: [1, "a"] })
  expect(s.literal(null)).toEqual({ const: null })
})
