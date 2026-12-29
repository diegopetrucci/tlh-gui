# Pi provider

First-party plugin for the [Pi coding agent](https://github.com/earendil-works/pi/tree/main/packages/coding-agent).
The plugin registers three providers that share one bridge:

| Id         | Label    | Command    | Shown                        | Install / updates                                       |
| ---------- | -------- | ---------- | ---------------------------- | ------------------------------------------------------- |
| `tlh`      | TLH      | `tlh`      | Always; default on fresh installs (saved preferences win) | TLH installer, `tlh update`, release checks |
| `tlh-main` | TLH main | `tlh-main` | Only where installed         | No Install action, no release-update checks             |
| `pi`       | Pi       | `pi`       | Only where installed         | Upstream npm install/update                             |

Pi is user-installed (`npm install -g @earendil-works/pi-coding-agent`, 0.84.0
or newer); the plugin ships no agent tree.

What lives here:

- `server.ts` — the plugin's runtime: one `bb.providers.register` per flavor
  (`tlh`, `tlh-main`, `pi`; `src/declaration.ts`, `src/bridge-options.ts`).
- `src/host.ts` — the `bb.host` artifact, two surfaces in one file: the
  provider bridge (`src/bridge/`, a thin bridge over `pi --mode rpc` plus the
  bb extension pi loads) and the host entry that answers `resolveNativeRoots`
  (`src/native-roots.ts`) and `getTlhUsage` (`src/host-contract.ts`).
- `src/delta-translation.ts` — pi's session events become bb's thread deltas.
- `src/bridge/provider-maintenance.ts` — the install gate (`pi --version`
  ≥ 0.84.0) and the install/update actions: install through npm; update a
  pi.dev managed install (`src/bridge/pi-managed-install.ts`) with
  `pi update --self`, a Bun or npm global install through that package
  manager, and any other install with `pi update --self`.
- `src/bridge/extension-ui.ts` — pi extension dialogs reach the user:
  `ctx.ui.select/confirm/input/editor` inside a pi extension arrive as pi RPC
  `extension_ui_request` lines, the bridge forwards each dialog as a
  `provider-pi/extension-ui` interaction request, and the plugin's pending
  interaction renderer (`app.tsx`) shows it and returns the answer to pi.
  Fire-and-forget requests (`notify`, `setWidget`, `setTitle`,
  `set_editor_text`, and `setStatus` other than the keys below) are accepted
  and dropped. A dialog left pending when the
  session closes is answered cancelled. Requests that fail validation are
  answered cancelled, never forwarded. Select answers must match an offered
  option. Helper sessions without a dialog handler automatically cancel dialogs
  so extensions cannot block helper startup waiting for user input.

## Status line (`provider-pi/status`)

The bridge forwards two Pi `setStatus` keys as the extension state kind
`provider-pi/status` (`src/extension-kinds.ts`), payload `{ fast, usage }`:

- `fast`: boolean, true while the `fast` status key is set.
- `usage`: preformatted single-line text from the `tlh-usage` key (control
  characters stripped, capped at 200 characters), or `null`.

Nothing is emitted when a session is constructed. The first allowlisted
`setStatus` (`fast` or `tlh-usage`) of each session always publishes a snapshot,
even if it equals `{ fast: false, usage: null }`, which clears stale persisted
state; later requests publish only when the state changes.
The contract: TLH publishes preformatted usage text with
`ctx.ui.setStatus("tlh-usage", text)` in RPC mode. That TLH-side change is not
yet implemented, so `usage` stays `null` until it ships.

The state is exposed as the `tlhStatus` field of the server thread timeline
response (`GET /api/v1/threads/:id/timeline`) and the SDK's
`bb.sdk.threads.timeline(...)`, and the app shows it as a second muted line
under the follow-up composer. The `bb` CLI does not print `tlhStatus`: `bb
thread log` renders only timeline rows, and its `--json` output returns the raw
thread events, where the `thread/extensionState/updated` events with kind
`provider-pi/status` carry the state.

## Subscription usage (`provider/usage`)

`tlh` and `tlh-main` declare `maintenance.usage` (`src/declaration.ts`, from
`options.maintenance === "tlh"`); `pi` keeps it off. Their usage therefore
appears in `bb settings usage --json` (`bb.sdk.system.usageLimits()`) and in
the Usage card. The bridge answers `provider/usage` from `tlh usage --json`
(`src/bridge/provider-usage.ts`, collector `src/bridge/tlh-usage.ts`) and needs
a TLH release that includes `tlh usage` and advertises the wrapper's
`usage-json` capability in `<command> version --json`: without the capability
it reports "Update TLH to see usage." and never runs the command, and a
missing command reports `not_installed`. Known limitation: with an old TLH
the card shows its generic error, while `bb settings usage --json` shows
"Update TLH to see usage."

Accounts arrive ordered anthropic then openai-codex; the top-level result is
the first account that is `ok`, else the first account, else
`unauthenticated`. Every account also travels as `usage.accounts`
(`{ issuer, accountKey, observedAt, usage }`), which the protocol passes
through additively without a version bump.

The card and settings page rows come from this plugin's own usage source
(`src/usage-source.ts`, registered from `server.ts` with a byte-identical copy
of provider-usage's contract in `src/usage-contract.ts`): two fixed rows per
machine and TLH flavor, `Claude` (anthropic) and `ChatGPT` (openai-codex),
each measured through the host entry's `getTlhUsage` for that issuer only
(`src/host-contract.ts` merges that contract with
`experimental_nativeRootsHostContract`). An issuer with no TLH login is hidden,
an `ok` row is reused for 60 seconds unless refreshed, and a rate-limited
account is not asked again until its retry window.

bb runs only `tlh usage --json`: it never reads TLH's auth files and never
refreshes TLH tokens, so reading usage cannot change TLH login state. Inspect
it with `bb settings usage --json --machine <id-or-name>` for the host-local
view and
`bb plugin rpc inspect provider-pi provider-usage.v1.listResources --json` for
the card's rows.

## Skills

Pi's skill layout is the plugin's fact, so bb lists pi's skills beside its
own and core holds no pi policy. The registration declares the documented
directories (`experimental_nativeSkillRoots`):

- `user`: `<agent dir>/skills` and `.agents/skills` under the host's home. The
  agent dir is `~/.the-last-harness/agent` for `tlh`,
  `~/.the-last-harness-main/agent` for `tlh-main`, and `~/.pi/agent` for `pi`.
- `project`: `.pi/skills` and `.agents/skills` under the workspace.

The directories only a host knows are the host entry's answer
(`experimental_resolvesNativeRoots`): when bb lists skills on a host it asks
the plugin's host entry there, which reads `<agentDir>/settings.json`'s
`skills` entries (absolute, `~`-relative, or relative to the agent dir) and
adds `<agentDir>/skills` when `PI_CODING_AGENT_DIR` moves the pi agent dir
(`tlh` and `tlh-main` ignore `PI_CODING_AGENT_DIR`). Each
host answers for itself, from its own files, at listing time (bb caches the
answer briefly). A settings entry that names a declared directory is listed
once: bb scans each directory once, and the declared root wins.

Not listed, by design:

- Skills pi loads through `packages` (npm/git installs pi manages itself) and
  `!pattern` disable entries: pi still applies them, bb does not show them.
- A settings entry naming a single `.md` file (`SKILL.md` or any other
  markdown file pi loads as one skill): it has no directory root to scan.
- The trusted project's `.pi/settings.json` `skills` entries: the host entry
  reads the user settings only.
- `.agents/skills` in ancestor directories of the workspace (pi walks up to
  the git root): the declared `project` roots resolve against the workspace
  only.

## Commands

bb gets Pi's extension commands and prompt templates from Pi's `get_commands`,
in two ways. Both apply the same filtering and caps, and both put a `reload`
entry first, which wins over an extension or prompt command of the same name.

- **Project catalog** (`commands/list`): each request starts a short-lived Pi
  process without a session. The server caches the answer. This is what the
  new-thread composer's `/` menu and `bb project commands` use.
- **Thread list** (`bb/provider-commands`): each thread's own Pi process is
  asked after a start, resume, fork or session restart, after a successful
  `/reload`, and after a prompt that Pi handles without an agent run. The list
  is published when it changes; a failed or malformed reply keeps the last one.
  `bb thread commands <id>` prints this list.

A thread's `/` menu shows the project catalog plus the thread list's commands
whose names the catalog does not have.

## Reload (`/reload`)

Sending `/reload` as the whole message restarts the thread's Pi process from
its session file, so changed extensions, skills, prompts and settings are read
again. It does not use Pi's `ctx.reload()`: the model and thinking level are
kept. It starts no run and adds nothing to the conversation except a
"TLH reloaded." note, sent just after the `/reload` turn completes so it stays
visible at thread level. It is rejected while a turn is running, during another
reload and while background agents are running. A failed reload keeps the
previous session usable, and stopping the thread cancels a reload in progress.
From the CLI: `bb thread tell <id> "/reload"`.

Reloaded commands work as soon as they are typed. New ones show in that
thread's `/` menu shortly after the reload, from its thread list. They reach
other threads and the new-thread composer through the server's cache of the
project catalog: once an entry is older than 60 seconds, the next read still
returns it and refreshes it in the background.

In the reloaded thread, removed or re-described commands linger until that cache
refreshes. In other threads, a removed command stays listed until that thread's
Pi process loads its commands again: the process starts again, the thread is
sent `/reload`, or an extension command calls `ctx.reload()`. An ordinary turn
or an unrelated command does not remove it.

## Environment

`BB_PI_BRIDGE_COMMAND` and `BB_PI_BRIDGE_ARGS` point the `pi` provider's bridge
(and its version probe) at a pi executable other than the `pi` on `PATH` — a
pinned install in a temporary prefix, say. They do not affect `tlh` or
`tlh-main`, which always launch their own command. The plugin declares them as environment
passthrough, so a value set on the host daemon's environment reaches the
bridge process; bb strips every other inherited `BB_*` variable.

## Provider-id relabel on upgrade

Before the three-provider split, the fork's `pi` provider id meant TLH. On the
first start after upgrading, bb relabels legacy `pi` to `tlh` once: threads,
project execution defaults, pending interactions, provider settings
(`providerOrder`, `defaultProviderId`, `disabledProviderIds`,
`providerCompletedTurnDisplay`), and automations' `execution.providerId`. `pi`
model catalogs are dropped and re-fetched; thread events are unchanged. Before
changing anything, bb copies the database to `<db>.pre-tlh-provider-ids.bak`
(`.1`, `.2`, … if that name exists). To undo, stop bb and restore that file
over the database; downgrading requires the same restore. The automations
plugin database (`~/.bb/plugins/automations/data.db`) is relabelled without a
backup, so that restore does not revert it. To revert automations on downgrade,
stop bb and run:

```sh
sqlite3 ~/.bb/plugins/automations/data.db "UPDATE automations SET execution = json_set(execution, '\$.providerId', 'pi') WHERE json_valid(execution) AND json_extract(execution, '\$.providerId') = 'tlh';"
```

This also rewrites automations you created as `tlh` after upgrading. A fresh
install gets no relabel and no backup.

## Extension file

The bridge writes the bb extension pi loads to
`bb-pi-extension-<hash of its source>.mjs` in the plugin's persistent bridge
data directory and reuses it across starts, so pi compiles it once per version.
Files from other versions are kept, because an older GUI may still use them.

## Bridge channel

Besides pi's RPC stdin and stdout, the injected extension talks to the bridge
over its own channel: tool calls and results, fork and leaf requests, and
settlement reports. The bridge listens on a Unix socket in a private temporary
directory (a named pipe on Windows) and passes its address and a one-time token
to pi in `BB_PI_BRIDGE_CHANNEL` and `BB_PI_BRIDGE_CHANNEL_TOKEN`. The extension
removes both from its environment, connects once per pi process, and sends the
token first; the bridge drops any connection that does not. The bridge deletes
the temporary directory as soon as that connection is authenticated, or when the
channel closes if pi never connected; a bridge that exits before pi connects
leaves the directory behind. Environment variables survive launchers, so pi
works behind `cmd.exe` shims (npm, pnpm, the Pi installer), Bun's `pi.exe`, and
wrappers that start pi as a child process, none of which forward extra stdio
descriptors.

## Tests

The bridge tests drive `src/bridge/fake-pi-rpc.mjs`, a scripted
`pi --mode rpc` that loads the real bb extension the way pi does and speaks
pi's framing (LF-delimited JSON, raw U+2028 and U+2029). Its prompts script a
turn: `/tool <name> <json>` runs an extension tool, `/hold` keeps the run open
until `abort` or a steer, `/fail-run` ends it with an assistant error, `/ui
<json>` opens an extension dialog, `/reload-extension` reloads the extension
while idle and answers `handled` without a run, as pi's `ctx.reload()` does from
a command, and `/die` exits mid-run.
`FAKE_PI_*` environment variables select the rest: the reported version
(`crash` for a broken install), logs of spawns, arguments, commands, prompts,
and tools, and the faults the lifecycle and steering tests inject.

`bridge.bun-runtime.test.ts` runs the same fake under Bun when it is
installed: pi ships as a Bun standalone binary, so the extension's channel
socket has to work under Bun's `node:net` as well as Node's.

The recorded-conformance replay of bb's committed pi recordings
(`packages/provider-bridge-protocol/recordings/pi`) runs in
`@bb/provider-parity` (`pi-recorded-conformance.test.ts`), because the
recordings live outside the plugin.
