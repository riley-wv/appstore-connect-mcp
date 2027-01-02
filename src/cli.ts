#!/usr/bin/env node
/**
 * CLI entry point (the package's `bin`).
 *
 * Default: run the MCP server over stdio, which is what `npx` and MCP clients
 * such as Claude Desktop, Cursor and Windsurf expect.
 * `--http` (or MCP_TRANSPORT=http): run the HTTP server instead.
 */

// In stdio mode stdout carries the MCP protocol, so any log line written there
// corrupts it. Send console.log/info/debug to stderr before loading anything
// else (static imports would run first, so the server is imported dynamically).
import { VERSION } from './version.js';

const args = process.argv.slice(2);
const transport = (process.env.MCP_TRANSPORT || '').toLowerCase();
const useHttp = args.includes('--http') || transport === 'http' || transport === 'http-sse';

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`appstore-connect-mcp ${VERSION}\n`);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  process.stderr.write(`appstore-connect-mcp - App Store Connect MCP server

Usage:
  npx -y @rileywebb.dev/appstore-connect-mcp          run over stdio (default)
  npx -y @rileywebb.dev/appstore-connect-mcp --http   run the HTTP server (PORT, default 3001)
  npx -y @rileywebb.dev/appstore-connect-mcp --version

Required environment:
  APPLE_KEY_ID, APPLE_ISSUER_ID, APPLE_PRIVATE_KEY (PEM text or base64)
Optional:
  APPLE_BUNDLE_ID, APPLE_APP_STORE_ID, APPLE_VENDOR_NUMBER (for sales reports)
HTTP server only (it also requires APPLE_BUNDLE_ID):
  PORT             default 3001
  HOST             default 127.0.0.1, or 0.0.0.0 with OAUTH_ENABLED=true; any address other
                   than this computer's needs MCP_AUTH_TOKEN or OAUTH_ENABLED=true
  MCP_AUTH_TOKEN   shared token that callers send as "Authorization: Bearer <token>"
  CORS_ORIGIN      web origin allowed to call the server
`);
  process.exit(0);
}

if (!useHttp) {
  const toStderr = (...parts: unknown[]) => console.error(...parts);
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}

async function run(): Promise<void> {
  const { createMcpServer, main } = await import('./index.js');

  if (useHttp) {
    await main();
    return;
  }

  const required = ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_PRIVATE_KEY'];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    console.error(`Missing required environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }

  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const server = createMcpServer({ localFiles: true });
  await server.connect(new StdioServerTransport());
  console.error('App Store Connect MCP server running on stdio');

  const shutdown = async () => {
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

run().catch((error) => {
  console.error('Failed to start App Store Connect MCP server:', error);
  process.exit(1);
});
