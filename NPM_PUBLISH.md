# Publishing to npm

Package: [`@rileywebb.dev/appstore-connect-mcp`](https://www.npmjs.com/package/@rileywebb.dev/appstore-connect-mcp)

Run it with:

```bash
npx -y @rileywebb.dev/appstore-connect-mcp
```

The package's `bin` (`dist/cli.js`) runs the MCP server over stdio. Pass `--http` to run the HTTP server instead.

## Releasing (GitHub Actions)

`.github/workflows/publish.yml` builds, smoke-tests the packed CLI and publishes with provenance when a `v*` tag is pushed, a GitHub release is published, or the workflow is run by hand.

```bash
npm version patch   # bumps package.json and creates the v1.0.x tag
# keep server.json's version fields in step with package.json
git push --follow-tags
```

### One-time setup

1. The `@rileywebb.dev` scope must exist on npm: an npm user or organization named `rileywebb.dev` that you can publish to.
2. Auth, one of:
   - **Trusted publishing (preferred):** on npmjs.com open the package ➔ Settings ➔ Trusted Publisher ➔ GitHub Actions, repository `riley-wv/appstore-connect-mcp`, workflow `publish.yml`. npm only offers this for a package that already exists, so do the first publish with a token or by hand.
   - **Token:** create a granular access token with read/write on the `@rileywebb.dev` scope and add it as the `NPM_TOKEN` repository secret.

## Publishing by hand

```bash
npm login
npm publish            # prepublishOnly builds first; publishConfig makes it public
```
