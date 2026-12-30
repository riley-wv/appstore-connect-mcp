/**
 * Descriptions of errors and requests that are safe to log: no tokens, secrets or tool arguments.
 */

/**
 * An error's message, unless it comes from parsing JSON. Those messages quote the text that
 * failed to parse, and body-parser attaches the whole request body to the error.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  const { type } = error as Error & { type?: string }
  if (error.name === 'SyntaxError' || type === 'invalid-json') return 'invalid JSON'
  return error.message
}

/**
 * An error answer from Auth0. The Management API explains itself in `message`; the token
 * endpoint's `error_description` is left out, as that request carries a secret.
 */
export function describeAuth0Error(status: number, body: any): string {
  return [status, body?.error, body?.errorCode, body?.message]
    .filter((part) => typeof part === 'string' || typeof part === 'number')
    .join(' ')
}

/** What an MCP request asks for, such as `tools/call list_apps`, without its arguments. */
export function describeMcpRequest(body: any): string {
  if (Array.isArray(body)) return `batch of ${body.length}`
  if (typeof body?.method !== 'string') return 'response'
  const tool = body.method === 'tools/call' ? body.params?.name : undefined
  const text = typeof tool === 'string' ? `${body.method} ${tool}` : body.method
  return JSON.stringify(text.slice(0, 100))
}
