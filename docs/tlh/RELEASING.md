# Releasing the tlh desktop app

Runbook for publishing the macOS Apple Silicon (arm64) tlh desktop app from `diegopetrucci/tlh-gui`. The pipeline is `.github/workflows/tlh-release-desktop.yml` (see the patch inventory row "TLH macOS desktop release workflow"). Upstream `build-desktop.yml` and `publish-bb-app.yml` stay disabled and are never used for tlh releases.

**Real publishing (`publish=true`) needs explicit human authorization.** It creates a public release and moves the `desktop-latest` feed that every installed tlh app reads for updates. Dry runs (`publish=false`) are always safe.

## Prerequisites

- **CMake on the Mac that builds the app.** The bundled dictation plugin builds its whisper.cpp `whisper-cli` helper for macOS arm64 as part of `desktop:build` (through `@bb/bundled-plugins#build`), and a missing CMake fails that build with `Install CMake with: brew install cmake`. To build without the helper, at the cost of dictation reporting that it is unavailable, run the build with `TLH_DICTATION_SKIP_HELPER=1`; a release must not set it, and the workflow fails when the packaged app has no executable `builtin-plugins/dictation/dist/bin/whisper-cli`. See the patch inventory row "Bundled on-device dictation plugin".
- An Apple Developer ID Application certificate for the team, exported from Keychain Access as a `.p12` with a password.
- An app-specific password for the Apple ID that notarizes the app, and the Apple team ID.
- **The `tlh-release` environment with a `main`-only deployment branch rule is the actual secret boundary.** Create it and verify the rule (`gh api repos/diegopetrucci/tlh-gui/environments/tlh-release` shows `custom_branch_policies: true`, and `gh api repos/diegopetrucci/tlh-gui/environments/tlh-release/deployment-branch-policies` lists only `main`) BEFORE adding any secrets or enabling the workflow. The in-workflow main guards are defense in depth, not the boundary.
- A GitHub Environment named `tlh-release` holding six secrets (not repository secrets), with deployment branches restricted to `main`. Both the build job and the publish job use this environment, so signed dry runs also only run from `main`; other refs fail fast. The workflow fails early if any secret is missing; releases are always signed and notarized:

| Secret                       | Value                                                        |
| ---------------------------- | ------------------------------------------------------------ |
| `MACOS_CERTIFICATE_P12`      | base64 of the `.p12` (`base64 -i cert.p12 \| pbcopy`)        |
| `MACOS_CERTIFICATE_PASSWORD` | password set when exporting the `.p12`                       |
| `MACOS_CERTIFICATE_NAME`     | identity without the prefix, for example `Jane Doe (TEAMID)` |
| `APPLE_ID`                   | Apple ID used for notarization                               |
| `APPLE_APP_PASSWORD`         | app-specific password for that Apple ID                      |
| `APPLE_TEAM_ID`              | Apple team ID                                                |

- `MACOS_CERTIFICATE_NAME` must NOT include the `Developer ID Application:` prefix; electron-builder rejects it.
- Create the environment and restrict it to `main` (UI: Settings > Environments > New environment `tlh-release` > Deployment branches and tags > Selected branches and tags > add `main`; add required reviewers if wanted). With gh:

```bash
gh api -X PUT repos/diegopetrucci/tlh-gui/environments/tlh-release \
  --input - <<< '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
gh api -X POST repos/diegopetrucci/tlh-gui/environments/tlh-release/deployment-branch-policies \
  -f name=main -f type=branch
```

- Add the six secrets to the environment, for example `gh secret set MACOS_CERTIFICATE_NAME --env tlh-release` (repeat per secret). Remove any same-named repository secrets.
- Enable the `TLH Release Desktop` workflow in repo settings (Actions), or run `gh workflow enable tlh-release-desktop.yml`. Other upstream workflows stay disabled.

## Versioning

- The tlh desktop version (`apps/desktop/package.json`) is independent from the bb-app version it is based on (0.50.1 at the first release). The app shows "tlh X (based on bb Y)".
- Bump desktop-only with `node scripts/bump-version.mjs --desktop <version>` or `--desktop --patch|--minor|--major`. Plain (non-`--desktop`) bumps change the bb-app version and belong to upstream intakes.
- Use stable `X.Y.Z` only. Never decrease a version and never reuse one: the updater compares versions, and the workflow never modifies an existing `tlh-gui-v<version>` release and refuses to move `desktop-latest` backward (see Retry and promotion guard).
- Installs reporting a 0.50.x desktop version (pre-0.1.0 local fork builds) must manually install 0.1.0 once: the updater does not treat 0.1.0 as newer than 0.50.x.
- Semver: patch for fixes, minor for features and upstream intakes, major for breaking changes to user data or setup.

## Steps

1. Add a `## <version>` section to `docs/tlh/CHANGELOG.md` (exact heading, for example `## 0.1.1`), moving the entries from `## Unreleased (tlh-gui)` into it and leaving a fresh empty Unreleased heading above. The workflow publishes everything up to the next `## ` heading as the release notes and fails if the section is empty.
2. Bump the desktop version (see Versioning).
3. Open a PR, get it reviewed and merge it to `main`.
4. Dry run: Actions > TLH Release Desktop > Run workflow on `main` with `publish` unchecked, or `gh workflow run tlh-release-desktop.yml --ref main -f publish=false`.
5. Download the `tlh-desktop-macos-arm64` artifact and inspect it: `.dmg`, `.zip`, `.blockmap`, `latest-mac.yml`, `desktop-version.json` all carry the new version. The run already verified codesign, spctl and stapler on the app and the app inside the dmg.
6. With explicit human authorization, publish: run the workflow on `main` with `publish=true` (`-f publish=true`). It is refused from any other ref.

## Retry and promotion guard

- Publishing is retryable. If `tlh-gui-v<version>` already exists (tag or release), the publish job requires that the tag points at the run's commit and the release has every expected asset, then skips creation and continues to promotion. Any mismatch fails the run and nothing is modified. An existing versioned release is never edited.
- The publish job performs no public mutation (including creating the versioned release) until every lookup succeeds and the guard passes. It fails closed when:
  - `gh release view` fails for any reason other than "release not found";
  - `tlh-gui-v<version>` exists but its tag is not the run's commit, its release is missing or a draft, or any expected asset is not in state `uploaded`;
  - `desktop-latest` exists but has no `desktop-version.json`;
  - `desktop-latest` is at a greater version than the one being published;
  - `desktop-latest` is at the same version but its tag is not the run's commit (only same-commit repair is allowed).
- Tag commits are read from `git ls-remote` by exact ref: `refs/tags/<tag>^{}` when present, else `refs/tags/<tag>`.
- On retry, the job downloads the assets of the already-published `tlh-gui-v<version>` release and promotes those, so `latest-mac.yml` checksums match the published binaries. On a fresh publish it promotes the artifact it just uploaded.
- Repairing a `desktop-latest` without `desktop-version.json`: upload the `desktop-version.json` that matches the assets it should serve, for example from the intended versioned release: `gh release download tlh-gui-v<version> --pattern desktop-version.json --dir /tmp/feed && gh release upload desktop-latest /tmp/feed/desktop-version.json`. If its version is lower than the new release, rerun the publish. If it is equal, `desktop-latest` must also point at the run's commit.
- Promotion order: move the `desktop-latest` tag, upload new assets with `--clobber` (binaries first, then `latest-mac.yml` and `desktop-version.json` last), then delete only assets not in the new set. There is no window where the feed release is emptied.

7. Verify:
   - Release `tlh-gui-v<version>` exists, is marked latest, and has the expected notes and assets: `gh release view tlh-gui-v<version>`.
   - `desktop-latest` has exactly the same assets (stale ones are removed last): `gh release view desktop-latest --json assets --jq '.assets[].name'`, and `desktop-version.json` reports `<version>`.
   - Download the dmg from `https://github.com/diegopetrucci/tlh-gui/releases/latest`, drag the app out, confirm it opens without Gatekeeper warnings and shows the new version.
   - Auto-update: from an older installed tlh, Settings > Updates detects and installs the new version.

## How the workflow works

- electron-builder's generic update provider has no uploader, so `--publish` only ever writes `latest-mac.yml`. The publish job owns release creation.
- electron-builder notarizes and staples the `.app` and leaves the `.dmg` wrapper unsigned. The workflow therefore verifies the notarized app inside the mounted dmg, which is what users drag out.
- Tag SHA lookup prefers the peeled `^{}` ref, then the plain ref.
- Release lookups fail closed except for "release not found". All lookups and guards run before any public mutation.

## Undo and rollback

- Broken release: delete it and its tag: `gh release delete tlh-gui-v<version> --cleanup-tag --yes`. Installed apps keep running; this only stops new downloads.
- Re-point `desktop-latest` at the previous release. The workflow only creates the feed from a fresh build, so restore it by hand: download the previous release's assets (`gh release download tlh-gui-v<previous> --dir /tmp/prev`), then `gh release upload desktop-latest /tmp/prev/* --clobber` (binaries first, `latest-mac.yml` and `desktop-version.json` last) and `gh release delete-asset desktop-latest <name> --yes` only for assets not in the previous release; move the tag with `git tag -f desktop-latest <previous-commit> && git push --force origin refs/tags/desktop-latest`.
- Do not reuse a version, even after deleting its release: apps that already updated would not downgrade. Fix forward with a new patch version and a new changelog section.
- Because of the backward-promotion guard, rolling `desktop-latest` back is manual only (the workflow will not do it). Workflow or secrets problems: disable the workflow in repo settings; nothing is published without a `publish=true` run.
