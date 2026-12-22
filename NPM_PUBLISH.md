# Publishing to npm

Package: [`@rileywebb.dev/appstore-connect-mcp`](https://www.npmjs.com/package/@rileywebb.dev/appstore-connect-mcp)

Run it with:

```bash
npx -y @rileywebb.dev/appstore-connect-mcp
```

The package's `bin` (`dist/cli.js`) runs the MCP server over stdio. Pass `--http` to run the HTTP server instead.

## Releasing (GitHub Actions, trusted publishing)

`.github/workflows/publish.yml` builds, smoke-tests the packed CLI and publishes when a `v*` tag is pushed, a GitHub release is published, or the workflow is run by hand from `main`. It authenticates with npm trusted publishing (OIDC), so there is no npm token in the repo, and npm attaches provenance automatically.

`main` is protected (changes go through pull requests), so a release is:

1. On a branch, bump the version and open a PR:

   ```bash
   npm version patch --no-git-tag-version   # bumps package.json and package-lock.json
   # keep server.json's version fields in step with package.json
   ```

2. Merge the PR, then tag `main`:

   ```bash
   git switch main && git pull
   git tag "v$(node -p "require('./package.json').version")"
   git push origin --tags
   ```

### One-time setup

1. The `@rileywebb.dev` scope must exist on npm: an npm user or organization named `rileywebb.dev` that you can publish to.
2. npm only lets you add a trusted publisher to a package that already exists, so publish the first version by hand from `main`:

   ```bash
   npm login
   npm publish            # prepublishOnly builds first; publishConfig makes it public
   ```

3. On npmjs.com open the package ➔ **Settings** ➔ **Trusted Publisher** ➔ **GitHub Actions** and enter:
   - Organization or user: `riley-wv`
   - Repository: `appstore-connect-mcp`
   - Workflow filename: `publish.yml`
   - Environment: leave empty
4. Recommended, on the same settings page: under **Publishing access**, choose to require two-factor authentication and disallow tokens. Trusted publishing keeps working, and leaked tokens can no longer publish.
