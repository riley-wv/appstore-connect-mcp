/**
 * Every operation in the App Store Connect API, and the checks that a request matches what Apple
 * documents. catalogue.json comes from Apple's OpenAPI specification: `npm run update-api`.
 */

import { readFileSync } from 'node:fs'

interface Schema {
  /** The name of a schema in the catalogue. */
  $ref?: string
  type?: string
  format?: string
  enum?: string[]
  nullable?: boolean
  minimum?: number
  maximum?: number
  required?: string[]
  deprecated?: boolean
  properties?: Record<string, Schema>
  additionalProperties?: Schema
  items?: Schema
  oneOf?: Schema[]
  anyOf?: Schema[]
}

interface QueryParameter {
  /** Left out for a comma-separated list, which most are. */
  type?: string
  /** Index into the catalogue's `enums`. */
  enum?: number
  maximum?: number
  required?: boolean
}

export interface Operation {
  id: string
  method: string
  path: string
  tag: string
  deprecated?: boolean
  /** The type of the answer, when it isn't JSON. */
  accept?: string
  query?: Record<string, QueryParameter>
  body?: Schema
}

interface Catalogue {
  version: string
  enums: string[][]
  schemas: Record<string, Schema>
  operations: Operation[]
}

const catalogue: Catalogue = JSON.parse(readFileSync(new URL('./catalogue.json', import.meta.url), 'utf8'))

export const API_VERSION = catalogue.version
export const operations = catalogue.operations

const byName = new Map<string, Operation>()
for (const operation of operations) {
  byName.set(operation.id, operation)
  byName.set(`${operation.method} ${operation.path}`, operation)
}

/** Finds an operation by its ID or its method and path, such as `GET /v1/apps/{id}`. */
export function findOperation(name: string): Operation | undefined {
  const normal = name.trim().replace(/\s+/g, ' ').replace(/\{[^}]*\}/g, '{id}')
  return byName.get(normal) ?? byName.get(normal.replace(/^\w+(?= )/, (method) => method.toUpperCase()))
}

const VERBS: Record<string, string> = {
  add: 'POST',
  create: 'POST',
  submit: 'POST',
  upload: 'POST',
  change: 'PATCH',
  edit: 'PATCH',
  replace: 'PATCH',
  set: 'PATCH',
  update: 'PATCH',
  delete: 'DELETE',
  remove: 'DELETE',
  download: 'GET',
  get: 'GET',
  list: 'GET',
  read: 'GET',
  show: 'GET',
}
const FILLER = new Set(['a', 'all', 'an', 'and', 'for', 'from', 'in', 'my', 'of', 'on', 'the', 'to', 'v', 'with'])

/** The words in a name or phrase, lower case and singular: `betaTesters` gives beta and tester. */
function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !FILLER.has(word))
    .map((word) => word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1'))
}

const searchable = operations.map((operation) => {
  const path = operation.path.replace(/^\/v\d+\//, '')
  return { operation, words: [...new Set(words(path))], relationship: path.includes('/relationships/') }
})

/** Operations whose path matches the words of `query`, best first. */
export function searchOperations(query: string, method?: string): Operation[] {
  const all = words(query)
  const wanted = all.filter((word) => !(word in VERBS))
  const verbs = new Set(all.map((word) => VERBS[word]).filter(Boolean))

  return searchable
    .filter(({ operation }) => !method || operation.method === method)
    .map(({ operation, words: own, relationship }) => {
      const exact = wanted.filter((word) => own.includes(word)).length
      const partial = wanted.filter(
        (word) => word.length > 2 && !own.includes(word) && own.some((other) => other.startsWith(word))
      ).length
      const matched = exact + partial / 2
      const score =
        matched * 10 -
        (own.length - matched) * 2 +
        (verbs.has(operation.method) ? 4 : 0) -
        (relationship ? 3 : 0) -
        (operation.deprecated ? 3 : 0)
      return { operation, score, matches: wanted.length === 0 ? verbs.has(operation.method) : matched > 0 }
    })
    .filter(({ matches }) => matches)
    .sort((a, b) => b.score - a.score)
    .map(({ operation }) => operation)
}

function resolve(schema: Schema): Schema {
  if (!schema.$ref) return schema
  const { $ref, ...rest } = schema
  return { ...resolve(catalogue.schemas[$ref]), ...rest }
}

const allowed = (values: string[]) => values.join(', ')

/**
 * What is wrong with a request body, or nothing if it has the documented shape. `partial` is for a
 * schema that describes only some of the properties, and so can't tell which ones don't exist.
 */
function bodyProblems(value: unknown, reference: Schema, at: string, partial = false): string[] {
  const schema = resolve(reference)
  if (value === null) return schema.nullable ? [] : [`${at} can't be null`]

  const options = schema.oneOf ?? schema.anyOf
  if (options) {
    // Beside properties of its own, a schema's options only say which of those go together.
    const { oneOf, anyOf, ...own } = schema
    const combined = own.properties !== undefined
    const results = options.map((option) => bodyProblems(value, option, at, partial || combined))
    // The closest option is the one the caller most likely meant.
    const closest = results.reduce((best, problems) => (problems.length < best.length ? problems : best))
    return combined ? [...bodyProblems(value, own, at, partial), ...closest] : closest
  }

  switch (schema.type) {
    case 'array':
      if (!Array.isArray(value)) return [`${at} must be an array`]
      return value.flatMap((item, index) => (schema.items ? bodyProblems(item, schema.items, `${at}[${index}]`, partial) : []))

    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return [`${at} must be an object`]
      const entries = Object.entries(value as object).filter(([, item]) => item !== undefined)
      const names = entries.map(([name]) => name)
      const properties = schema.properties ?? {}
      return [
        ...(schema.required ?? []).filter((name) => !names.includes(name)).map((name) => `${at}.${name} is required`),
        ...entries.flatMap(([name, item]) => {
          const property = Object.hasOwn(properties, name) ? properties[name] : schema.additionalProperties
          if (property) return bodyProblems(item, property, `${at}.${name}`, partial)
          if (partial || !schema.properties) return []
          return [`${at}.${name} isn't documented; use ${allowed(Object.keys(properties))}`]
        }),
      ]
    }

    case 'integer':
    case 'number':
      if (typeof value !== 'number' || (schema.type === 'integer' && !Number.isInteger(value))) {
        return [`${at} must be ${schema.type === 'integer' ? 'an integer' : 'a number'}`]
      }
      if (schema.minimum !== undefined && value < schema.minimum) return [`${at} must be at least ${schema.minimum}`]
      if (schema.maximum !== undefined && value > schema.maximum) return [`${at} must be at most ${schema.maximum}`]
      return []

    case 'boolean':
      return typeof value === 'boolean' ? [] : [`${at} must be true or false`]

    case 'string':
      if (typeof value !== 'string') return [`${at} must be a string`]
      if (schema.enum && !schema.enum.includes(value)) return [`${at} must be one of ${allowed(schema.enum)}`]
      return []

    default:
      return []
  }
}

function queryProblems(operation: Operation, query: URLSearchParams): string[] {
  const documented = operation.query ?? {}
  const problems = Object.entries(documented)
    .filter(([name, parameter]) => parameter.required && !query.get(name))
    .map(([name]) => `query parameter ${name} is required`)

  for (const [name, value] of query) {
    // Apple's links to the next page carry a cursor, which the specification leaves out.
    if (name === 'cursor' && documented.limit) continue
    if (!Object.hasOwn(documented, name)) {
      const names = Object.keys(documented)
      problems.push(`query parameter ${name} isn't documented; use ${names.length ? allowed(names) : 'none'}`)
      continue
    }
    const { type, enum: index, maximum } = documented[name]
    const values = type ? [value] : value.split(',')
    if (type === 'integer') {
      const number = Number(value)
      if (!/^\d+$/.test(value) || number < 1) problems.push(`${name} must be a whole number above 0`)
      else if (maximum !== undefined && number > maximum) problems.push(`${name} must be at most ${maximum}`)
    }
    if (type === 'boolean' && !['true', 'false'].includes(value)) problems.push(`${name} must be true or false`)
    if (index !== undefined) {
      const unknown = values.filter((item) => !catalogue.enums[index].includes(item))
      if (unknown.length) {
        problems.push(`${name} can't be ${allowed(unknown)}; use ${allowed(catalogue.enums[index])}`)
      }
    }
    // Not in the specification: Apple answers 400 when asked for both versions of a relationship.
    if (name === 'include') {
      for (const item of values) {
        if (values.includes(`${item}V2`)) problems.push(`include can't have both ${item} and ${item}V2`)
      }
    }
  }
  return problems
}

/** What Apple's specification has against a request, or nothing if it matches. */
export function requestProblems(operation: Operation, query: URLSearchParams, body?: unknown): string[] {
  const problems = queryProblems(operation, query)
  if (operation.body) {
    problems.push(...(body === undefined ? ['a body is required'] : bodyProblems(body, operation.body, 'body')))
  } else if (body !== undefined) {
    problems.push("this endpoint doesn't take a body")
  }
  return problems
}

/** The names of the attributes that an operation's body can set. */
export function bodyAttributes(operation: Operation): string[] {
  const data = operation.body && resolve(operation.body).properties?.data
  const attributes = data && resolve(data).properties?.attributes
  return Object.keys((attributes && resolve(attributes).properties) ?? {})
}

/** The properties that a schema requires, such as `attributes.name`. */
function requiredPaths(reference: Schema, at = ''): string[] {
  const schema = resolve(reference)
  const inner = Object.entries(schema.properties ?? {}).flatMap(([name, property]) => requiredPaths(property, `${at}${name}.`))
  const own = (schema.required ?? []).map((name) => at + name)
  return [...own.filter((name) => !inner.some((path) => path.startsWith(`${name}.`))), ...inner]
}

/** A schema in the style of a TypeScript type, which takes far less room than JSON Schema. */
function describeSchema(reference: Schema, indent = ''): string {
  const schema = resolve(reference)
  const orNull = schema.nullable ? ' | null' : ''
  const options = schema.oneOf ?? schema.anyOf
  if (options && schema.properties) {
    const { oneOf, anyOf, ...own } = schema
    const sets = options.map((option) => `${indent}//   ${requiredPaths(option).join(', ')}`)
    return `${describeSchema(own, indent)}\n${indent}// The above needs one of these sets of properties:\n${sets.join('\n')}`
  }
  if (options) return `(${options.map((option) => describeSchema(option, indent)).join(' | ')})${orNull}`
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' | ') + orNull
  if (schema.type === 'array') return `Array<${schema.items ? describeSchema(schema.items, indent) : 'any'}>${orNull}`
  if (schema.type === 'object') {
    if (!schema.properties) {
      return `{ [name: string]: ${schema.additionalProperties ? describeSchema(schema.additionalProperties, indent) : 'any'} }${orNull}`
    }
    const inner = `${indent}  `
    const lines = Object.entries(schema.properties).map(([name, property]) => {
      const optional = schema.required?.includes(name) ? '' : '?'
      const note = resolve(property).deprecated ? ' // deprecated' : ''
      return `${inner}${name}${optional}: ${describeSchema(property, inner)}${note}`
    })
    return `{\n${lines.join('\n')}\n${indent}}${orNull}`
  }
  const range = schema.maximum !== undefined && schema.maximum < Number.MAX_SAFE_INTEGER
  return `${schema.type ?? 'any'}${schema.format ? ` (${schema.format})` : ''}${range ? ` (${schema.minimum ?? 0} to ${schema.maximum})` : ''}${orNull}`
}

export function describeOperation(operation: Operation): string {
  const parameters = Object.entries(operation.query ?? {}).map(([name, { type, enum: index, maximum, required }]) => {
    const values = index === undefined ? '' : `: ${allowed(catalogue.enums[index])}`
    const kind = type ? ` (${type}${maximum === undefined ? '' : `, at most ${maximum}`})` : ''
    return `  ${name}${required ? ' (required)' : ''}${kind}${values}`
  })
  return [
    `${operation.method} ${operation.path}`,
    `Operation ID: ${operation.id}`,
    operation.deprecated && 'Deprecated: Apple still documents it, but look for a replacement first.',
    operation.path.includes('{id}') && 'Needs id.',
    operation.accept && `Answers with ${operation.accept}, given back as text.`,
    parameters.length > 0 && `Query parameters (lists are comma-separated or arrays):\n${parameters.join('\n')}`,
    operation.body && `Body:\n${describeSchema(operation.body)}`,
  ]
    .filter(Boolean)
    .join('\n')
}
