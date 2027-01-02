/** Tools that reach every endpoint in the App Store Connect API, for what has no tool of its own. */

import { pathId, type AppStoreConnectClient } from '../appstore-client.js'
import {
  API_VERSION,
  bodyAttributes,
  describeOperation,
  findOperation,
  operations,
  requestProblems,
  searchOperations,
  type Operation,
} from './catalogue.js'
import { describeAnswer, excerpt } from './output.js'
import { checkFile, uploadFile } from './upload.js'

const MAX_RESULTS = 30
const MAX_PAGES = 50

const endpoint = {
  type: 'string',
  description: 'The operation ID, or the method and path such as "GET /v1/apps/{id}/builds", from find_endpoints',
}
const id = { type: 'string', description: 'The ID that replaces {id} in the path' }
const query = {
  type: 'object',
  description:
    'Query parameters, such as {"filter[platform]": "IOS", "include": ["build"], "limit": 200}. A list is an array or comma-separated.',
}
const offset = { type: 'integer', description: 'Where to continue a long answer, as given at the end of the last part' }

const ENDPOINT_TOOLS = [
  {
    name: 'find_endpoints',
    description: `Search all ${operations.length} operations of the App Store Connect API (${API_VERSION}), for anything the other tools don't do: screenshots, subscriptions, prices, app events, certificates, devices, profiles, users, Xcode Cloud, Game Center, webhooks, finance reports and more. Then use describe_endpoint, and read_endpoint or write_endpoint.`,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'What to look for, such as "create subscription offer codes". Leave it out to list the kinds of resource.',
        },
        method: { type: 'string', enum: ['GET', 'POST', 'PATCH', 'DELETE'], description: 'Only this method' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'describe_endpoint',
    description: 'Show the query parameters and body that an App Store Connect API endpoint takes.',
    inputSchema: { type: 'object', properties: { endpoint }, required: ['endpoint'] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'read_endpoint',
    description:
      'Call any GET endpoint of the App Store Connect API. The request is checked against Apple\'s specification first. Lists come a page at a time. Reports are unzipped.',
    inputSchema: {
      type: 'object',
      properties: {
        endpoint,
        id,
        query,
        pages: { type: 'integer', description: `How many pages of a list to get (default 1, at most ${MAX_PAGES})` },
        cursor: { type: 'string', description: 'The nextCursor of the last answer, to get the page after it' },
        offset,
      },
      required: ['endpoint'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'write_endpoint',
    description:
      'Call any POST, PATCH or DELETE endpoint of the App Store Connect API. The request is checked against Apple\'s specification first. Use describe_endpoint to see the body.',
    inputSchema: {
      type: 'object',
      properties: {
        endpoint,
        id,
        query,
        body: { type: 'object', description: 'The request body, in the shape that describe_endpoint shows' },
        confirm: {
          type: 'boolean',
          const: true,
          description:
            'Must be true. This changes the App Store Connect account, and some changes reach customers or can\'t be undone. Set it only when the user has asked for this.',
        },
      },
      required: ['endpoint', 'confirm'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'upload_asset',
    description:
      'Upload a file from this computer to App Store Connect, such as a screenshot, app preview, in-app purchase image or build. Reserves the asset, sends the file and commits it.',
    inputSchema: {
      type: 'object',
      properties: {
        endpoint: {
          type: 'string',
          description: 'The endpoint that creates the asset, such as "POST /v1/appScreenshots", from find_endpoints',
        },
        body: {
          type: 'object',
          description: 'Its body, in the shape that describe_endpoint shows. fileName and fileSize are filled in.',
        },
        filePath: { type: 'string', description: 'Absolute path of the file' },
      },
      required: ['endpoint', 'body', 'filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

/** The tools to offer. Over HTTP, `upload_asset` is left out: it reads files from this computer. */
export function endpointTools({ localFiles }: { localFiles: boolean }) {
  return ENDPOINT_TOOLS.filter((tool) => localFiles || tool.name !== 'upload_asset')
}

function summarise(operation: Operation): string {
  return `${operation.method} ${operation.path} (${operation.id})${operation.deprecated ? ' [deprecated]' : ''}`
}

function find(text = '', method?: string): string {
  if (!text.trim()) {
    const counts = new Map<string, number>()
    for (const operation of operations) {
      if (!method || operation.method === method) counts.set(operation.tag, (counts.get(operation.tag) ?? 0) + 1)
    }
    const kinds = [...counts].map(([tag, count]) => `${tag} (${count})`)
    return `Kinds of resource, with how many operations each has. Search for one to see them.\n${kinds.join(', ')}`
  }
  const found = searchOperations(text, method)
  if (found.length === 0) return `Nothing matches "${text}". Call find_endpoints without a query to list the kinds of resource.`
  const rest = found.length - MAX_RESULTS
  return [
    ...found.slice(0, MAX_RESULTS).map(summarise),
    ...(rest > 0 ? [`${rest} more match less well. Use more specific words to see them.`] : []),
  ].join('\n')
}

function getOperation(name: string): Operation {
  const operation = findOperation(name)
  if (operation) return operation
  const similar = searchOperations(name).slice(0, 5).map(summarise)
  throw new Error(
    `The App Store Connect API has no "${name}".${similar.length ? ` Similar endpoints:\n${similar.join('\n')}` : ''}`
  )
}

function toSearchParams(values: Record<string, unknown> = {}): URLSearchParams {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined || value === null) continue
    const items = Array.isArray(value) ? value : [value]
    if (items.some((item) => typeof item === 'object')) throw new Error(`query parameter ${name} must be a value or a list of values`)
    params.set(name, items.join(','))
  }
  return params
}

/** The path and query to request. Throws, before anything is sent, if Apple doesn't document it. */
function buildRequest(operation: Operation, args: Record<string, any>): string {
  const needsId = operation.path.includes('{id}')
  if (needsId && !args.id) throw new Error(`id is required: it replaces {id} in ${operation.path}`)
  if (!needsId && args.id) throw new Error(`${operation.method} ${operation.path} doesn't take an id`)

  const params = toSearchParams(args.query)
  if (args.cursor) params.set('cursor', args.cursor)
  const problems = requestProblems(operation, params, args.body)
  if (problems.length) {
    throw new Error(`Not sent, as it doesn't match Apple's specification of ${operation.id}:\n- ${problems.join('\n- ')}`)
  }
  const path = needsId ? operation.path.replace('{id}', () => pathId(args.id)) : operation.path
  return params.size ? `${path}?${params}` : path
}

async function read(api: AppStoreConnectClient, args: Record<string, any>): Promise<string> {
  const operation = getOperation(args.endpoint)
  if (operation.method !== 'GET') throw new Error(`${operation.method} ${operation.path} changes things: use write_endpoint`)
  const pages = args.pages ?? 1
  if (pages < 1 || pages > MAX_PAGES) throw new Error(`pages must be from 1 to ${MAX_PAGES}`)

  const request = buildRequest(operation, args)
  const text = operation.accept
    ? await api.requestText(request, { accept: operation.accept })
    : describeAnswer(await api.makePagedRequest(request, pages))
  return excerpt(text, args.offset)
}

async function write(api: AppStoreConnectClient, args: Record<string, any>): Promise<string> {
  const operation = getOperation(args.endpoint)
  if (operation.method === 'GET') throw new Error(`${operation.method} ${operation.path} only reads: use read_endpoint`)
  if (args.confirm !== true) throw new Error('Not done: write_endpoint needs confirm: true, once the user has asked for it')
  const request = buildRequest(operation, args)
  return excerpt(describeAnswer(await api.makeRequest(request, { method: operation.method, body: args.body })))
}

async function upload(api: AppStoreConnectClient, args: Record<string, any>): Promise<string> {
  const create = getOperation(args.endpoint)
  const commit = findOperation(`PATCH ${create.path}/{id}`)
  const commitAttributes = commit ? bodyAttributes(commit) : []
  if (create.method !== 'POST' || !bodyAttributes(create).includes('fileSize') || !commitAttributes.includes('uploaded')) {
    throw new Error(`${create.method} ${create.path} doesn't take a file`)
  }
  const file = await checkFile(args.filePath)
  const attributes = { ...args.body.data?.attributes, ...file }
  const body = { ...args.body, data: { ...args.body.data, attributes } }
  buildRequest(create, { body })

  const asset = await uploadFile(api, args.filePath, {
    path: create.path,
    body,
    commitAttributes,
    deletable: findOperation(`DELETE ${create.path}/{id}`) !== undefined,
  })
  return `Uploaded ${file.fileName}. Apple checks it in the background; read it again to see the result.\n${describeAnswer({ data: asset })}`
}

function hasType(value: unknown, type: string): boolean {
  if (type === 'integer') return Number.isInteger(value) && (value as number) >= 0
  if (type === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value)
  return typeof value === type
}

/** Runs an endpoint tool. Resolves to undefined if `name` isn't one that is on offer. */
export async function callEndpointTool(
  api: AppStoreConnectClient,
  name: string,
  args: Record<string, any> = {},
  options: { localFiles: boolean }
): Promise<string | undefined> {
  const tool = endpointTools(options).find((candidate) => candidate.name === name)
  if (!tool) return undefined

  // The SDK's low-level server doesn't check arguments against the schema.
  const { properties, required = [] } = tool.inputSchema as unknown as {
    properties: Record<string, { type: string }>
    required?: string[]
  }
  for (const [key, { type }] of Object.entries(properties)) {
    if (args[key] !== undefined && key !== 'confirm' && !hasType(args[key], type)) {
      throw new Error(`${key} must be ${type === 'integer' ? 'a whole number' : type === 'object' ? 'an object' : `a ${type}`}`)
    }
  }
  for (const key of required) if (key !== 'confirm' && !args[key]) throw new Error(`${key} is required`)

  switch (name) {
    case 'find_endpoints':
      return find(args.query, args.method)
    case 'describe_endpoint':
      return describeOperation(getOperation(args.endpoint))
    case 'read_endpoint':
      return read(api, args)
    case 'write_endpoint':
      return write(api, args)
    case 'upload_asset':
      return upload(api, args)
  }
}
