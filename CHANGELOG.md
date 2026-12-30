# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- The Auth0 Management API credentials that `POST /register` uses in OAuth mode are no longer in
  the source. They come from `AUTH0_MANAGEMENT_CLIENT_ID` and `AUTH0_MANAGEMENT_CLIENT_SECRET`,
  and `/register` answers 503 without them. Versions up to 1.1.0 contain the old credentials.
- In OAuth mode, a rejected JWT is no longer checked again with `/userinfo`, which could accept a
  token issued for another API.
- In OAuth mode, a JWT with an unknown key ID no longer stops the server.

### Fixed

- JWT access tokens work in OAuth mode: requests with one used to hang. They must be issued for
  the audience in `STYTCH_PROJECT_ID`, which was ignored in favour of a built-in list.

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
