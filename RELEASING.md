# Releasing

Publishing is driven entirely by a release branch. Pushing `release/vX.Y.Z` runs
[`.github/workflows/publish.yml`](.github/workflows/publish.yml), which writes the branch's
version into the version-bearing files, commits that update to the branch, publishes to npm
and the [MCP registry](https://registry.modelcontextprotocol.io), creates the matching
`vX.Y.Z` tag, and cuts a GitHub release. The tag is only created after both registries accept
the release, so a failed publish never tags an unpublished commit.

Nothing is released from `main`. Merging to `main` publishes a pre-release build to npm under
the `dev` tag, and that is all: `latest` on npm, the MCP registry, the tag and the GitHub
release change only when `main` is merged into a release branch. See
[Pre-releases from main](#pre-releases-from-main).

Pull requests and pushes to `main` also run [`.github/workflows/ci.yml`](.github/workflows/ci.yml):
typecheck, build, the built CLI over stdio on Node 22 and 20, the tarball's
contents, and `server.json` against `package.json` and the registry schema.

## One-time setup

Publishing uses **npm trusted publishing** (OIDC) and the MCP registry's `github-oidc` login,
so there is no long-lived credential in this repository at all — no `NPM_TOKEN`, no registry PAT.

### 1. Bootstrap the npm package (done)

Trusted publishing cannot perform a package's *first* publish: npmjs.com only exposes the
Trusted Publisher setting on a package that already exists
([npm/cli#8544](https://github.com/npm/cli/issues/8544)). `1.0.1` was published by hand
for that reason.

### 2. Register the trusted publisher (done)

On npmjs.com → the package → **Settings → Trusted Publisher → GitHub Actions**:

| field | value |
|---|---|
| Organization or user | `riley-wv` |
| Repository | `appstore-connect-mcp` |
| Workflow filename | `publish.yml` |
| Environment | *(leave empty)* |

Every field is case-sensitive and matched exactly, the workflow filename is a bare filename
(no `.github/workflows/` prefix), and npm does **not** validate any of it when you save — a
typo only surfaces as a failed release. `package.json`'s `repository.url` must also match the
GitHub repository exactly; it is `git+https://github.com/riley-wv/appstore-connect-mcp.git`.

### 3. Lock out tokens

Once a release has published from a release branch, set **Settings → Publishing access →
"Require two-factor authentication and disallow tokens"**. OIDC keeps working; this only closes
the token path. Then revoke any token used for the bootstrap publish.

### 4. MCP registry

Nothing to configure. `mcp-publisher login github-oidc` authenticates from the repository's own
GitHub identity, which is why `server.json`'s name must stay under `io.github.riley-wv/`. The
registry matches this namespace case-sensitively against the GitHub owner returned by OIDC.

### 5. Repository rules

Four rulesets protect what the release depends on (repository → Settings → Rules):

- **Protect main: pull requests only**: changes land by pull request only; no direct push,
  force-push or deletion. Nobody can bypass it, admins included.
- **Protect main: reviews**: a pull request needs one approval from someone other than the last
  pusher, stale approvals are dismissed, every review thread must be resolved, and only an admin
  can merge. Admins are exempt, so they can merge without a review, and GitHub doesn't record
  those merges as bypasses. Anyone who can update `main` can publish a `dev` build, so this
  matters.
- **Release branches**: only admins can create, delete or force-push `release/*`. Pushing a
  release branch publishes, so creating one is a release.
- **Tags: immutable**: no tag can be moved or deleted, by anyone. npm versions are immutable,
  and so are their tags.

### What the workflow relies on

- `permissions: id-token: write` — the OIDC token is the credential for both npm and the MCP
  registry.
- **Node 24** — trusted publishing needs >= 22.14.0.
- **npm >= 11.5.1** — the first version that can exchange an OIDC token. `setup-node` ships
  whatever npm came with that Node release, which is often older, so the workflow runs
  `npm install -g npm@latest` and then asserts the version. Skipping that assert is how you get
  an `ENEEDAUTH` or `E404` that points nowhere near the real cause.
- **GitHub-hosted runners only** — self-hosted runners cannot use trusted publishing.
- No `--provenance` flag: provenance is generated automatically on a trusted publish from a
  public repo.

## Cutting a release

The version comes from the release branch name. The workflow writes it to every
version-bearing file and commits the result before publishing:

| file | field |
|---|---|
| `package.json` | `version` |
| `package-lock.json` | `version` and `packages[""].version` |
| `server.json` | `version` **and** `packages[0].version` |
| `src/version.ts` | `VERSION` (what `--version` and the MCP server report) |

A release is a pull request from `main` into a new `release/vX.Y.Z` branch, and **merging it
is the release**. The pull request lists every pull request `main` gained since the last
release, so there is a diff to read before anything publishes.

The `release-pr` agent skill ([`.agents/skills/release-pr`](.agents/skills/release-pr/SKILL.md),
also linked at `.claude/skills`) does all of it, the changelog heading included: ask an agent
to "cut a release" or run `/release-pr` (optionally `/release-pr minor` or `/release-pr 1.2.0`). By hand:

```sh
git fetch origin main --tags

# 1. plan: prints VERSION and BASE (the commit on main the last release was cut from)
.agents/skills/release-pr/scripts/release-plan.sh            # or: patch, minor, major, 1.2.0

# 2. open release/vVERSION at BASE with an empty [skip ci] commit, so creating it publishes nothing
.agents/skills/release-pr/scripts/open-release-branch.sh <VERSION> <BASE>

# 3. on a branch from main, move the changelog's Unreleased entries under the version, then
#    open a pull request to main and merge it before the release pull request
.agents/skills/release-pr/scripts/changelog-release.mjs <VERSION>

# 4. open the release pull request
gh pr create --base release/v<VERSION> --head main --title "release v<VERSION>: …" \
  --body "$(BASE=<BASE> .agents/skills/release-pr/scripts/prs-between.sh)"
```

The version can also be set on `main` ahead of time, in an ordinary pull request
(`node .github/scripts/set-release-version.mjs v1.2.0`). The workflow sets it either way.

Merge the release pull request with a **merge commit**, never a squash: the next release counts
from the commit `main` and this release's tag share, and a squash leaves them sharing nothing
newer than this release's base, so the next release pull request would list this one's changes again.

Only admins can create a `release/*` branch (see [Repository rules](#5-repository-rules)).

The workflow derives the version from the branch name, synchronizes the version declarations,
and pushes a `chore(release)` commit when they changed. It then checks the result and runs the
typecheck, build and built-CLI test *before* publishing anything, because npm versions and git
tags are immutable once out.

Any later push to the same release branch starts the workflow again. Once its tag exists, it
must still point to that branch's commit; the workflow refuses to move an existing release tag.

**A release branch with nothing new releases nothing.** The workflow first asks
`.github/scripts/release-gate.mjs` whether the branch holds anything the latest release doesn't.
It doesn't when its commit is already part of an earlier release, or when its files are those
of the latest one: a branch made by hand at an old commit, or one opened at the last release
with `main` not merged in yet. The run then ends green, having published nothing, so old code
can't go out as a new version.

The `chore(release)` version commit is pushed with the workflow's own token, and GitHub starts
no workflow for a push made with that token, so it doesn't publish again.

## Pre-releases from main

Changes land on `main` by pull request. Every push to it that changes the package (a merged pull
request, usually) runs the same `publish.yml` and publishes a pre-release build to npm:

```sh
npx -y @rileywebb.dev/appstore-connect-mcp@dev --version   # appstore-connect-mcp 1.1.1-dev.12
```

- **The version** is `<next version>-dev.<run number>` (`.github/scripts/prerelease-version.mjs`).
  The next version is the patch after the newest release on npm, or `package.json`'s own version
  when it has been set ahead of npm for the coming release. The run number makes each build newer
  than the last, and a pre-release of `X.Y.Z` sorts below `X.Y.Z`, so the real release still wins.
- **The tag** is `dev`, never `latest`: `npx @rileywebb.dev/appstore-connect-mcp` keeps giving the
  last release.
- **Nothing else happens.** No commit (the version is written into the runner's checkout only),
  no git tag, no GitHub release, nothing sent to the MCP registry.
- **Only when the package changed.** A push that touches only docs or CI files the tarball isn't
  built from publishes nothing; the run's summary says which it was.
- It runs the same typecheck, build and built-CLI test as a release before publishing.

It uses the same trusted publisher as a release (same workflow file, no environment), so there
is nothing more to set up on npmjs.com.

Re-running a run publishes nothing new: the version is the run's, and it is already on npm. To
take a bad build out of circulation, point the tag back at a good one
(`npm dist-tag add @rileywebb.dev/appstore-connect-mcp@<version> dev`) or deprecate it
(`npm deprecate`).

## If it fails halfway

- **Failed before `npm publish`** — fix the release branch and push it again. Nothing was
  published or tagged.
- **npm succeeded, the registry step failed** — do not bump the npm version. Fix the release
  branch and push again, or run **Actions → Publish → Run workflow** with the same tag. The
  workflow detects the existing npm version and skips publishing it again when its `mcpName`
  matches; `mcp-publisher` can then retry the registry release.
- **Registry `403 Forbidden` with a differently cased allowed namespace** — set
  `package.json#mcpName` and `server.json#name` to the exact namespace reported by the registry.
  If npm already accepted the version with the wrong `mcpName`, create a new release version;
  npm packages are immutable and the workflow will refuse to reuse it.
- **`ENEEDAUTH` or `E404` on `npm publish`** — almost always trusted publishing, not a missing
  token. Check, in order: the workflow filename registered on npmjs.com is exactly `publish.yml`;
  `id-token: write` is present; npm is >= 11.5.1 (the workflow asserts this); the runner is
  GitHub-hosted; and `repository.url` matches the repo.
- **`E403` "cannot publish over the previously published version"** — that version is already
  on npm. Release a new version.
- **"Package validation failed"** from the registry — the registry could not find the version on
  npm with a matching `mcpName`. The workflow already waits up to 5 minutes for npm to serve the
  new version; if it still fails, check `mcpName` in the published package
  (`npm view @rileywebb.dev/appstore-connect-mcp@X.Y.Z mcpName`).

## Verifying

```sh
npx -y @rileywebb.dev/appstore-connect-mcp@latest --version
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.riley-wv/appstore-connect-mcp" | jq
```
