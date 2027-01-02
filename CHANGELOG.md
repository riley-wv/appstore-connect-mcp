# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Tools that reach every operation in Apple's App Store Connect API specification (4.6.1):
  `find_endpoints`, `describe_endpoint`, `read_endpoint` and `write_endpoint`. Requests are checked
  against the specification before they are sent. `write_endpoint` needs `confirm: true`.
- `upload_asset` uploads screenshots, previews, builds and other files. It reads a file from the
  server's computer, so the HTTP server leaves it out.
- `APPLE_VENDOR_NUMBER`, which sales reports need.

### Changed

- `get_analytics` lists the analytics reports Apple generates for an app, and downloads one by its
  `reportId`. It showed installs, sessions and retention, which Apple's API doesn't return.
- `get_sales_data` gives units and proceeds per currency, in total and by product, and takes a
  `frequency` and `vendorNumber`. Without a date it uses the newest daily report.

### Fixed

- `get_sales_data` always failed: it sent the issuer ID as the vendor number, left out the report
  subtype, and read the gzipped report as JSON.
- `list_apps` and `get_app_info` showed the SKU as the App Store ID and the locale as the platform.
- `get_app_pricing` shows prices and proceeds by territory, which were always missing.
- `get_app_availability` lists the territories. It always said "All territories".
- `get_app_info_details` shows the categories and kids age band, and covers the next version too.
- `get_in_app_purchases` no longer says that every purchase isn't available in all territories.
- Version tools use `appVersionState`, as Apple deprecated `appStoreState`.
- `add_tester_to_beta_group` works with an email address that contains `+`, and creates a new
  tester in the group.
- Lists of apps, versions, beta groups and in-app purchases include every page.
- `get_review_status` and `submit_for_review` no longer fail with "You cannot include
  appStoreVersionExperiment and appStoreVersionExperimentV2 at the same time" when the app has an
  open submission.

## [1.1.2]

### Added

- App Review tools, for fixing a rejection and resubmitting: `get_review_status`,
  `get_review_details`, `update_review_details`, `add_review_attachment`,
  `attach_build_to_version`, `resolve_review_item`, `remove_review_item`, `submit_for_review` and
  `cancel_review`. Removing, submitting and cancelling need `confirm: true`.
  `add_review_attachment` reads a file from the server's computer, so the HTTP server leaves it out.
  Apple's API doesn't include App Review's messages; copy those from App Store Connect.

### Changed

- Errors from Apple list every reason, including those for related resources, instead of raw JSON.

### Fixed

- Requests that Apple answers with no content no longer fail. `add_tester_to_beta_group` reported
  an error after adding the tester.
- `get_builds` shows each build's app version and build number. It gave the build number as the
  version, and "undefined" as the build. It also lists the 50 newest builds, newest first, with
  their platform and whether they have expired.

## [1.1.1]

### Security

- The HTTP server (`--http`) no longer accepts calls from the network or from other websites
  when OAuth is off. Before, it listened on every interface with no caller check, so anyone who
  could reach it could use your App Store Connect key. The default stdio mode was not affected.
  Without OAuth it now listens on `127.0.0.1`, and refuses requests whose `Host` or `Origin` is
  not this computer. Reported by Bot2Bot Labs (@Bot2BotLabs) - https://bot2botlabs.com
- The Auth0 Management API credentials that `POST /register` uses in OAuth mode are no longer in
  the source. They come from `AUTH0_MANAGEMENT_CLIENT_ID` and `AUTH0_MANAGEMENT_CLIENT_SECRET`,
  and `/register` answers 503 without them. Versions up to 1.1.0 contain the old credentials.
- In OAuth mode, a rejected JWT is no longer checked again with `/userinfo`, which could accept a
  token issued for another API.
- In OAuth mode, a JWT with an unknown key ID no longer stops the server.
- `POST /register` only creates clients that redirect to an allowed origin, `https://claude.ai` by
  default, and at most 10 per address and 30 in total every 15 minutes. Before, anyone who could
  reach the server could create trusted Auth0 clients that redirect to any site.
- The HTTP server no longer logs request headers and bodies, Auth0's full answers (which can hold a
  client secret), the start of refused tokens, or users' names and emails.
- In OAuth mode, an accepted token is no longer accepted from the cache after it expires, and the
  cache holds at most 1,000 tokens.

### Added

- `MCP_AUTH_TOKEN`: a shared bearer token for the HTTP server, for use without OAuth.
- `OAUTH_REDIRECT_ORIGINS`: the origins that clients registered through `/register` may redirect to.

### Changed

- The HTTP server refuses to start on a `HOST` other than this computer's unless
  `MCP_AUTH_TOKEN` or `OAUTH_ENABLED=true` is set. If you copied `HOST=0.0.0.0` from
  `.env.example`, remove it or set a token.
- Claude Code can register with a server in OAuth mode only if `OAUTH_REDIRECT_ORIGINS` includes
  `http://localhost`. Clients that are already registered keep working.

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

[Unreleased]: https://github.com/riley-wv/appstore-connect-mcp/compare/v1.1.2...HEAD
[1.1.2]: https://github.com/riley-wv/appstore-connect-mcp/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/riley-wv/appstore-connect-mcp/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/riley-wv/appstore-connect-mcp/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/riley-wv/appstore-connect-mcp/releases/tag/v1.0.1
