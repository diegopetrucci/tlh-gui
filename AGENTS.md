# TLH Fork

This repo (`diegopetrucci/tlh-gui`) is a standalone copy of `get-bb/bb` (not a GitHub fork), maintained for The Last Harness (tlh). Origin: `diegopetrucci/tlh-gui`. Upstream: `get-bb/bb` (fetching main only; tags namespaced as `upstream/*`).

- Sync playbook and intake rules: [`docs/tlh/UPSTREAM-SYNC.md`](docs/tlh/UPSTREAM-SYNC.md)
- Patch inventory (fork deltas and deliberately unchanged surfaces): [`docs/tlh/patch-inventory.md`](docs/tlh/patch-inventory.md)
- Intake ledger (one row per upstream tag intake): [`.upstream-ledger.jsonl`](.upstream-ledger.jsonl)
- Desktop release runbook (signing secrets, versioning, publish, rollback): [`docs/tlh/RELEASING.md`](docs/tlh/RELEASING.md)
- Intake rule: released stable `desktop-vX.Y.Z` tags only — never `upstream/main`, nightly, or pre-release tags.
- Fork rationale for core patches goes in the patch inventory, not in code comments (upstream AGENTS.md forbids code comments).
- Product direction: [`VISION.md`](VISION.md)
- Project memory: gnosis lives in `.gnosis/entries.jsonl`. Always commit gnosis entries together with the changes they relate to.
- Before opening a pull request, run `git fetch origin` and check whether the branch is behind `origin/main` (this fork's `main`, not `upstream/main`). If it is, rebase onto `origin/main` before pushing and opening the PR. Exception: never rebase `upstream-intake-desktop-vX.Y.Z` branches; follow the merge-commit procedure in [`docs/tlh/UPSTREAM-SYNC.md`](docs/tlh/UPSTREAM-SYNC.md).
- After opening a pull request or pushing to one, watch its CI checks and review comments without being asked, until every check has finished and reviewers have had a chance to respond. Report failures and new comments to the human as they appear. Do not push fixes or reply to comments unless the human asks.
- UI and UX changes need screenshots. When a PR changes what a user sees or does (UI, layout, CLI output, flows), capture screenshots of the result from an isolated dev app with test data whenever possible (see the verify-bb skill and [`docs/debugging-and-qa.md`](docs/debugging-and-qa.md)), adding "before" shots when the difference is not obvious. Show them to the human in the thread before opening the PR, then include them in the PR body under a "Screenshots" heading; if screenshots are not possible, say why in the PR body. Attach images with `gh pr create --attach '<file>#<alt text>'` (or `gh pr edit` / `gh pr comment --attach` for an existing PR) and reference them in the body as `![alt](./file.png)` so gh rewrites the links; keep the image files outside the repository (e.g. `/tmp`), and update gh if it lacks `--attach`. Never commit screenshots to feature branches or `main`. The old `pr-screenshots` branch only serves links in earlier PRs and gets no new images. The repository is public: screenshots must show only test data (no real threads, names, paths, tokens, or provider/account details).

---

# Codebase Guidelines

## Task Completion

- Carry the requested change through implementation, relevant verification, and fixes for failures it causes. Continue authorized, reversible local work without asking for approval at each step; ask when a missing user decision blocks progress.
- Match verification to the change. Once relevant checks pass, broaden or repeat them only for new changes, failures, or unresolved concerns.
- Read the linked guidance when its topic applies to the task.

## Code And Contracts

- Code comments are forbidden, except for semantic tool directives and Plugin SDK declaration comments.
- When renaming a domain concept, search project-wide for stale names in variables, files, query keys, constants, tests, and docs; TypeScript only catches type references.
- Parse and validate data at system boundaries, then pass typed values internally. Restrict `unknown` and `as X` casts to genuinely unknowable boundaries and narrow immediately.
- Keep one-off types local; share types only for real cross-package contracts.
- Optional or nullable fields must represent meaningful absence. Fill defaults once at the server boundary and pass explicit values through internal routes, commands, and persisted events.
- Delete accepted-but-ignored route or command fields, or implement them end to end. Document route and command behavior when it is non-obvious.

## Server And Daemon

- The server owns product policy: defaults, instructions, manager behavior, tool lists, and thread behavior. The host daemon owns host-local primitives, provider translation, runtime/session management, and workspace execution.
- Return raw host-local data from the daemon; assemble product behavior on the server. Move responsibility across this boundary only when the change requires it.
- Increment `HOST_DAEMON_PROTOCOL_VERSION` for changes to server/daemon wire fields, including their types, requiredness, defaults, or meaning, unless compatibility with the previously shipped daemon is deliberately preserved and tested. This covers session payloads, WebSocket messages, and host RPC commands/results. Shared TypeScript builds do not verify compatibility with enrolled machines; the version bump triggers their update.

## CLI And Plugin API

- Every end-user feature must also be usable through the SDK and `bb` CLI; ship and document these surfaces with the UI.
- For changes to CLI commands/flags or user-facing configuration (env vars, `.bb/` workspace files, settings), update the discoverable surfaces listed in [docs/cli-guide-and-skill.md](docs/cli-guide-and-skill.md).
- New public plugin API members (`@get-bb/plugin-sdk/app` exports, `app.slots.*` methods, or `BbPluginApi` properties) require an `experimental_` prefix and an entry in [docs/api_to_audit.md](docs/api_to_audit.md) describing behavior, stabilization criteria, and the core callers that use the same path. Stabilization includes the audit, a project-wide rename, and removal of the entry.
- Plumbing only bb's own first-party plugins may call, and that is not meant to become public API, uses an `internal_DO_NOT_USE_` prefix instead of `experimental_`, with an entry in [docs/api_to_audit.md](docs/api_to_audit.md) that names its only callers.
- A plugin API that performs a core action must be the path core uses for that action. Extract core's implementation and route core's controls, shortcuts, and the API through it; never add a parallel plugin-only path. When several surfaces host the action, they share that implementation and one contract test table run against every surface. If core cannot use the API, it is not ready to ship.
- The Plugin Guide is the only plugin API documentation. Add new surfaces to `plugins/plugin-api-docs/src/surfaces.ts` with their SDK symbols.

## Data Access

- Use targeted `WHERE`/`JOIN` queries instead of loading all rows and filtering in JavaScript. Add indexes only when required by the query.
- Change Drizzle schemas and regenerate migrations/snapshots; never edit snapshot JSON manually.
- Never mock the database in tests. Use `createMigratedConnection()` from `@bb/db/testing`, a real SQLite database copied from a template built once by the real migrations. Call `migrate(db)` directly only when testing migrations or an on-disk database.

## UI

- Use sanctioned typography tokens instead of arbitrary `text-[Npx]` classes.
- Derive theme colors from `--canvas`/`--ink` or other derived tokens; never use achromatic `oklch(L 0 0)` literals. Mix opaque steps in `oklch` and translucent steps in `oklab`. See `apps/app/src/components/ui/theme.css` and `theme.test.ts`.
- Never make a scroll container a container-query container (`@container` or `container-type` with `overflow-*-auto`/`scroll`); Blink then lays out the whole scrolled subtree on every content change. Put the container on the scroller's content child. `scroll-container-queries.test.ts` enforces this.
- Never use CSS `@scope`; it causes severe WebKit style-recalculation costs. Confine styles with zero-specificity `:where(<roots>)` descendant and compound selector arms, as implemented in `packages/plugin-build/src/scope-plugin-utilities.ts`.
- Use the shared persistent responsive drawer for compact slide-out menus, pickers, popovers, and dialogs. Avoid modal primitives that add `inert` or `aria-hidden` to the app root. Start the transform before heavy content; realize content after two animation frames with a timeout fallback, then retain it. Verify representative drawers in iOS Simulator Safari and test app-root and deferred-realization behavior.

## Build And Test

- Use Turbo for builds, typechecks, and tests so upstream dependencies run first: `pnpm exec turbo run <task> --filter=@bb/<pkg>`. Use the package's actual name for other scopes. Bypass orchestration only for deliberate investigation; do not invoke package scripts or raw `tsc` routinely.
- Generated modules are gitignored: `packages/templates/src/generated/`, `packages/plugin-build/src/generated/`, `packages/plugin-sdk/bundled-types/`, and the bb-plugin-authoring skill's `references/*-api-index.md` (the SDK export lists, from `packages/plugin-sdk/scripts/api-index.mjs`). Never commit them or add a `--check` mode. New generated modules need Turbo tasks with explicit inputs, outputs, and consumer dependencies.
- If a plugin cannot resolve `@get-bb/plugin-sdk`, run `pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk`.
- Test plausible failure modes; avoid trivial getters/setters and framework wiring. Pipe slow test output to a file and inspect it.
- Build Vitest projects with `sharedWorkerProjects` from `vitest.shared.ts`. Node tests share workers (`isolate: false`); DOM tests and files/helpers that mutate worker-global state receive isolated workers. Restore any global state a test changes.

## Issues, Pull Requests, And Debugging

- When filing issues, follow [docs/filing-issues.md](docs/filing-issues.md): reproduce first, check for duplicates, and include versions, copy-pasteable steps, verbatim expected/actual output, commit-permalink evidence, and what you ruled out. Add evidence to an existing issue when applicable.
- Use [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md): root cause, change, verification that demonstrates the fix, and `Fixes #N` when applicable.
- End every agent-created issue and PR body with `> AGENT GENERATED`.
- Ground debugging in observed state: logs, database queries, server APIs, or CLI output. For dev ports, data directories, entity IDs, and the local QA launcher, see [docs/debugging-and-qa.md](docs/debugging-and-qa.md).
- Never tail the production bb connect gate (`bb-connect`) with `wrangler tail` or the dashboard's live logs. Attaching or detaching a tail resets its Durable Objects and drops every connected tunnel. Instead, query stored Workers Logs or the Cloudflare GraphQL Analytics API (`httpRequestsAdaptiveGroups`, `durableObjectsInvocationsAdaptiveGroups`), and reproduce with `wrangler tail --env staging` against `bb-connect-staging`.
