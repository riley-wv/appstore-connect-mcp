/**
 * Where clients that register themselves may send users after sign-in.
 *
 * /register needs no sign-in and creates clients with the server's own Auth0 credentials, so
 * without this list anyone could create a trusted client that sends sign-in codes to their site.
 */

import { isLoopbackHost } from '../transport/access.js'

export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

const DEFAULT_ORIGINS = ['https://claude.ai']
const MAX_REDIRECT_URIS = 10

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

/** HTTPS, or plain HTTP to the user's own computer. */
function isSafeScheme(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))
}

/** Reads the comma-separated OAUTH_REDIRECT_ORIGINS. Throws if an entry is not an origin. */
export function parseRedirectOrigins(value?: string): string[] {
  const entries = (value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)
  if (!entries.length) return DEFAULT_ORIGINS

  return entries.map((entry) => {
    const url = parseUrl(entry)
    if (!url || !isSafeScheme(url) || url.hostname.includes('*') || url.href !== `${url.origin}/`) {
      throw new Error(
        `OAUTH_REDIRECT_ORIGINS: "${entry}" is not an origin such as https://claude.ai (or http://localhost for this computer)`
      )
    }
    return url.origin
  })
}

function isAllowedRedirect(uri: unknown, allowedOrigins: string[]): uri is string {
  // The URL parser drops or rewrites whitespace and backslashes, so what it checks could differ
  // from what Auth0 stores.
  if (typeof uri !== 'string' || /[\s\\]/.test(uri)) return false
  const url = parseUrl(uri)
  // The scheme check also refuses blob: URLs, whose origin is that of the URL inside them.
  if (!url || !isSafeScheme(url) || url.username || url.password || url.hash) return false
  if (allowedOrigins.includes(url.origin)) return true

  // Apps on the user's computer, such as Claude Code, listen on a different port each time, so
  // a loopback origin without a port allows any port (RFC 8252, section 7.3).
  return url.protocol === 'http:' && allowedOrigins.includes(`http://${url.hostname}`)
}

/** The redirect URIs a client asked for, or undefined if any of them is not allowed. */
export function allowedRedirectUris(requested: unknown, allowedOrigins: string[]): string[] | undefined {
  const uris = requested ?? [CLAUDE_CALLBACK]
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECT_URIS) return undefined
  return uris.every((uri) => isAllowedRedirect(uri, allowedOrigins)) ? uris : undefined
}
