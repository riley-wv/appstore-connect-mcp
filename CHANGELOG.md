# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0]

### Added

- `appstore-connect-mcp --version` prints the version, and the MCP server reports the same
  version in `initialize` (it said `2.0.0` regardless).
- Releases go out from `release/vX.Y.Z` branches to npm (`latest`) and the MCP registry, with a
  git tag and a GitHub release; every merge to `main` publishes a `dev` pre-release to npm.
  See [RELEASING.md](RELEASING.md).

### Changed

- `server.json` follows the current MCP registry schema (2025-12-11) and lists only the
  environment variables the stdio server reads.
- Requires Node 20 or later.

### Removed

- Unused source files, the Vercel and Next.js deployment leftovers, and the unused
  `@supabase/supabase-js` and `axios` dependencies. The published package is about half the size.

## [1.0.1]

### Fixed

- `npx -y @rileywebb.dev/appstore-connect-mcp` runs the server: the package declares a `bin`
  (`appstore-connect-mcp`) that serves MCP over stdio, with logs on stderr. `--http` starts the
  HTTP server instead.

### Changed

- Published as `@rileywebb.dev/appstore-connect-mcp` (was `@ryaker/appstore-connect-mcp`).

[Unreleased]: https://github.com/riley-wv/appstore-connect-mcp/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/riley-wv/appstore-connect-mcp/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/riley-wv/appstore-connect-mcp/releases/tag/v1.0.1
