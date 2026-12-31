---
name: release-pr
description: Open a new release/vX.Y.Z branch, move the changelog's Unreleased entries under the new version, and open the pull request from main into that branch that carries the release, in riley-wv/appstore-connect-mcp. Use when asked to cut a release, open the release PR, release a version, or "what would the next release ship?". Takes an optional version or bump (/release-pr, /release-pr minor, /release-pr 1.2.0).
---

# Release PR: main → release/vX.Y.Z

Work merges into `main`, and every merge publishes a `dev` build to npm. The
`latest` npm version, the MCP registry, the tag and the GitHub release move only
when something is pushed to a `release/vX.Y.Z` branch: `publish.yml` takes the
version from the branch name, writes it into the package, publishes, tags and
cuts the GitHub release. This skill sets that push up as a pull request, so the
release has a diff to read and a merge button to press:

1. a new release branch, starting from the commit on `main` that the last
   release was cut from;
2. a pull request to `main` that moves the changelog's Unreleased entries under
   the new version;
3. a pull request from `main` into the release branch, which therefore shows
   exactly what `main` gained since the last release.

**Merging the release pull request is the release.** The merge is the push that
publishes. So this skill opens the pull requests and stops; it merges neither.

It releases what is on `main` and nothing else. A change still in an open pull
request is not in this release until that is merged.

Creating a `release/*` branch is limited to repository admins by a ruleset, so
the scripts have to run as an admin.

## Run procedure

1. **Refresh the refs.** Tags too, because the version is counted from them:

   ```
   git fetch origin main --tags
   ```

2. **Plan the release.** This changes nothing:

   ```
   .agents/skills/release-pr/scripts/release-plan.sh [patch|minor|major|X.Y.Z]
   ```

   With no argument it is `main`'s `package.json` version when that is ahead of
   the newest release tag (the version was set on `main` for the coming
   release), and otherwise the patch after the newest release. Pass what the
   user asked for when they named a version or a bump. It prints `VERSION`,
   `BRANCH`, `LAST_TAG`, `BASE`, `COMMITS`, `BRANCH_EXISTS` and `OPEN_PR`.

   - Exit 3: `main` has nothing the last release lacks. Say so and stop.
   - Exit 4: that version is already released. Ask for another.
   - `OPEN_PR` set: this release is already open. Skip to step 4, then
     refresh that pull request instead of creating another.
   - `BRANCH_EXISTS=yes` with no open pull request: the branch is there from an
     earlier attempt. Do not recreate it; look at it
     (`git log --oneline -5 origin/<BRANCH>`, and its runs with
     `gh run list -R riley-wv/appstore-connect-mcp --branch <BRANCH>`) and tell
     the user what you found before opening a pull request into it.

3. **Create the release branch:**

   ```
   .agents/skills/release-pr/scripts/open-release-branch.sh <VERSION> <BASE>
   ```

   Use the script rather than `git push origin <sha>:refs/heads/release/…`.
   Creating a branch is a push, and a plain one would start `publish.yml` on the
   old code and publish it under the new version number. The script puts one
   empty `[skip ci]` commit on the branch so that no workflow starts, then
   watches for a run anyway and cancels any that appears.

   Exit 6 means a run did start and was cancelled. Stop there: open no pull
   request, give the user each run's URL, and check whether anything reached
   npm (`npm view @rileywebb.dev/appstore-connect-mcp versions --json | tail -5`).

   `--dry-run` as the first argument shows what would be pushed.

4. **Give the changelog its heading.** The release takes `CHANGELOG.md` from
   `main`, so this lands there, through a pull request of its own. In a new
   worktree or branch from `origin/main`, never the user's checkout:

   ```
   .agents/skills/release-pr/scripts/changelog-release.mjs <VERSION>
   ```

   It moves everything under Unreleased to a `## [<VERSION>]` heading, leaves
   Unreleased empty above it, and updates the compare links at the bottom.

   - Exit 0 and `git diff` shows a change: commit it, push, and open the pull
     request to `main`, titled `Move the changelog's Unreleased entries under
     <VERSION>`. If one is already open for this version, update that one.
   - Exit 0 and no change: the heading is already on `main`. Go on.
   - Exit 3: Unreleased is empty. Compare it with the pull requests in the
     table (step 5). If one of them changed something users see, write its
     entry under Unreleased and run the script again. If none did, go on
     without a heading and say so in the report.
   - Exit 4: the heading is there, and entries were added under Unreleased
     since. Move them into the matching section under the heading by hand, and
     open the pull request as above.

   Do not wait for it to be merged. While it is open, the release pull request
   stays a draft (step 7), so the release cannot go out without its changelog.

5. **Build the body.** First the table of what ships:

   ```
   BASE=<BASE> .agents/skills/release-pr/scripts/prs-between.sh > /tmp/release-table.md
   ```

   Rows are oldest merge first. `UNMATCHED` lines on stderr are commits on
   `main` with no pull request behind them: they ship too, so tell the user and
   append them under the table as short SHA and subject.

   Then find out what the merge will start, rather than assume it. The
   workflows change, and the ones that run are `main`'s, because that is what
   the release branch becomes:

   ```
   git grep -l 'release/v' origin/main -- .github/workflows
   ```

   Read each one's `on:` block and jobs for what a push to `release/v*` does
   (today: publish to npm and the MCP registry, tag, and cut a GitHub release).

   Write `/tmp/release-body.md`: one line saying what merging does, from what
   you just read, a blank line, and the table.

   ```markdown
   Merging this publishes **v1.2.0** to npm and the MCP registry, tags it, and cuts a GitHub release. Use a merge commit.

   | PR | Title | Author |
   | --- | --- | --- |
   | [#5](https://github.com/riley-wv/appstore-connect-mcp/pull/5) | Add the app pricing tools | @riley-wv |
   ```

   Nothing else. The detail is on the linked pull requests. Do not reword or
   shorten their titles.

6. **Write the title:** `release vX.Y.Z: <summary>`, where the summary names
   what the set adds up to, from the pull request titles:
   `release v1.2.0: pricing tools and the TestFlight fix`. Never put
   `[skip ci]` or one of its variants in it, which could end up in the merge
   commit and stop the release from running.

7. **Open it.** As a draft (`--draft`) while the changelog pull request is open,
   and ready for review, without `--draft`, when there is none to wait for:

   ```
   gh pr create -R riley-wv/appstore-connect-mcp --draft --base release/v<VERSION> --head main \
     --title "release v<VERSION>: …" --body-file /tmp/release-body.md
   ```

   or, for a release that was already open (`OPEN_PR`):

   ```
   gh pr edit <n> -R riley-wv/appstore-connect-mcp --title "release v<VERSION>: …" --body-file /tmp/release-body.md
   ```

   The pull request tracks `main`, so anything merged to `main` before it is
   merged joins the release. Re-run this skill to refresh the table when that
   happens.

   Once the changelog pull request is merged, refresh the table, which now
   lists it, and mark the release ready:

   ```
   gh pr ready <n> -R riley-wv/appstore-connect-mcp
   ```

8. **Report:** the pull request's URL, the changelog pull request's URL and that
   it is merged first, the version, the last release it is
   counted from, how many pull requests it ships, and any `UNMATCHED` commits.
   Say what merging it starts, and that it has to be a merge commit.

## What this skill leaves alone

- **The merges.** Merging the release pull request is the release, and npm
  versions and tags cannot be taken back. The user presses both.
- **Version numbers in the code.** The publish workflow writes the version into
  `package.json`, `package-lock.json`, `server.json` and `src/version.ts` on
  the release branch. Do not bump them in this pull request. Setting them ahead
  on `main` through an ordinary pull request is fine, and step 2 then picks
  that version.
- **The wording of the changelog.** Step 4 moves entries; it does not rewrite
  them.
- **Old release branches.** They are kept: the tag points into them, and a
  failed publish is retried from them.

## After the merge

Merging pushes a merge commit to the release branch, and that push starts
`publish.yml`. It has to be a merge commit, not a squash. The next release
starts from the newest commit that `main` and this release's tag share; a
squash puts the changes on the release branch under a new commit, the two share
nothing newer than this release's own base, and the next release pull request
lists all of this one's changes again.

To follow it: `gh run list -R riley-wv/appstore-connect-mcp --branch release/v<VERSION> --limit 5`.
If it fails partway, `RELEASING.md` says what each kind of failure needs; in
every case the fix is pushed to the same release branch, never a new version
for a release npm has not accepted yet.
