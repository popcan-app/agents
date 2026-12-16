export type Schema = Record<string, unknown>

const OPTIONAL = Symbol("optional")

type Field = Schema & { [OPTIONAL]?: true }

const typed =
  (type: string) =>
  (o?: Schema): Schema => ({ type, ...o })

export const s = {
  string: typed("string"),
  number: typed("number"),
  integer: typed("integer"),
  boolean: typed("boolean"),
  any: (o?: Schema): Schema => ({ ...o }),
  array: (items: Schema, o?: Schema): Schema => ({ type: "array", items, ...o }),
  object: (props: Record<string, Field> = {}, o?: Schema): Schema => {
    const properties: Record<string, Schema> = {}
    const required: string[] = []
    for (const key of Object.keys(props).toSorted()) {
      const field = props[key]
      if (!field) continue
      properties[key] = { ...field }
      delete (properties[key] as Field)[OPTIONAL]
      if (!field[OPTIONAL]) required.push(key)
    }
    return { type: "object", properties, required, additionalProperties: false, ...o }
  },
  record: (values: Schema, o?: Schema): Schema => ({ type: "object", additionalProperties: values, ...o }),
  optional: (x: Schema): Field => ({ ...x, [OPTIONAL]: true }),
  nullable: (x: Schema): Schema => ({ anyOf: [x, { type: "null" }] }),
  enum: (values: unknown[]): Schema => ({ enum: [...values] }),
  literal: (value: unknown): Schema => ({ const: value }),
}
