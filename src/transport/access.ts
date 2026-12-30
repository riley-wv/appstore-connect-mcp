/**
 * Who may call the HTTP server when OAuth is off.
 *
 * With neither OAuth nor a shared token there is no caller check, so the server must only be
 * reachable from this computer: it listens on loopback, and it refuses requests that a web page
 * on another site could make the browser send.
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { isIPv4 } from 'node:net'

/** True for `localhost`, 127.0.0.0/8 and `::1` (with or without brackets). */
export function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1')
  return name === 'localhost' || name === '::1' || (isIPv4(name) && name.startsWith('127.'))
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/**
 * Whether a request to a server with no caller check comes from this computer.
 *
 * The Host check stops DNS rebinding, where another site's name is pointed at 127.0.0.1. The
 * Origin check stops cross-site requests; browsers send Origin on every cross-site POST, and
 * MCP clients that aren't browsers send none.
 */
export function isLocalRequest(
  headers: { host?: string, origin?: string },
  allowedOrigins: string[] = []
): boolean {
  if (!isLoopbackHost(hostnameOf(`http://${headers.host ?? ''}`))) return false
  if (headers.origin === undefined) return true
  return allowedOrigins.includes(headers.origin) || isLoopbackHost(hostnameOf(headers.origin))
}

/** Compares an Authorization header with the shared token in constant time. */
export function hasBearerToken(authorization: string | undefined, token: string): boolean {
  const match = /^Bearer +(.+)$/i.exec(authorization ?? '')
  if (!match) return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(match[1].trim()), digest(token))
}
