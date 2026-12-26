# tlh-gui release notes

## Unreleased (tlh-gui)

### Node.js security updates

- Node 22 support has ended. For source builds and machine services, upgrade to Node 24.24.0+ on 24.x or 26.15.1+ on 26.x. Check the Node path in existing service registrations and restart the services after upgrading.
- The desktop app now bundles Node 24.24.0 through Electron 44.13.3. Install the updated app to receive the December security fixes.

### Temp files

- TLH and Pi threads no longer leave a new compiled copy of the bb extension behind each time the provider bridge starts.
- tlh and Pi no longer leave an empty `bb-pi-` folder in your temporary directory for each agent process that connected to the app: the folder is deleted as soon as it connects. A process that never connects before the app shuts down can still leave one, and folders already there are not cleaned up.

### Launching from a Rex terminal

- Starting tlh from a Rex pane no longer passes that pane to the app and its agents: agents are no longer told they run in a Rex terminal, so they stop renaming your Rex session, and on macOS commit signing keeps working after the pane closes because the pane's SSH agent socket is swapped for the one a Finder launch gets.

### Setup guide

- Sign in to TLH from the setup guide now types `/login` in the terminal for you, as it already did for Pi, and the sign-in and expired-session hints tell you to run the command and then type `/login`.
- The guide types `/login` once, shortly after the terminal first prints, so a prompt before the editor (such as Pi's migration "Press any key") can swallow it; type `/login` in the visible terminal then. Sign in only appears while TLH has no signed-in provider, so adding a second provider still needs the terminal.

### On-device dictation

- Voice input can now transcribe on your Mac with a bundled plugin, so dictation works without a provider that offers it: Whisper large-v3-turbo runs through whisper.cpp with the Metal backend, audio never leaves the machine, and nothing about the audio, the prompt or the transcript is logged. It needs a one-time download of about 575 MB of models, from Settings > Plugins > On-device dictation, the command palette, or `bb dictation download`; `bb dictation status` reports whether it can transcribe yet and `bb dictation remove` deletes the models. The download resumes after an interruption and both files are checked against pinned SHA-256 digests before use.
- Automatic now falls back to dictation instead of being pinned to it: a provider that is signed in and can transcribe is used first and the mic records with no prompt, dictation transcribes when nothing else is ready, and choosing a voice service yourself still wins. Pressing the mic while no service is ready offers the dictation download instead of recording audio nothing can transcribe, and a recording that fails because no service could run now offers Open settings for the plugin that blocks it.
- Dictation needs macOS on Apple silicon through the tlh desktop app, which ships the `whisper-cli` helper; elsewhere the plugin says so and is not offered. Its vocabulary setting, with a small default list, corrects the words and names you dictate most.

### Provider usage

- The Usage card and the usage page under bb settings now show TLH subscription usage: a Claude row and a ChatGPT row per machine and TLH flavor, with plan, windows and reset times, and `bb settings usage --json` lists the same accounts. This needs a TLH release that includes `tlh usage`; with an older TLH the Usage card shows its generic error and only `bb settings usage --json` reports "Update TLH to see usage.", and an issuer you have not logged in to TLH is left out. bb only runs `tlh usage --json`: it never reads TLH's login files or refreshes its tokens, so a usage read cannot log you out or renew a session. Only when TLH reported no subscription logins at all may a later login need an app restart before its row appears in the card.
- On the usage page, a row for a machine is now titled with the account it belongs to (Claude, ChatGPT) and shows the account email beneath it.
- The usage button still starts in the sidebar footer's More menu; move it back to the footer row with Settings > Appearance > Sidebar footer. Add `--machine <id-or-name>` to `bb settings usage` to read another machine.

### Developer toolchain

- The repository now pins Node 22.23.4 and pnpm 9.15.0 in a root `mise.toml`, the versions `.nvmrc` and `packageManager` already require, so `pnpm install` runs in new worktrees on machines where mise shims lead `PATH`. It stays tools-only on purpose: other sections such as `[settings]` or `[env]` make mise ask for trust in every directory, and each worktree is a new directory. mise's paranoid trust mode still asks before it uses the file in a fresh clone or worktree (`mise trust`). `node scripts/tlh/check-mise-toolchain.mjs`, run by tlh CI, fails when the pins drift from `.nvmrc` and `packageManager`.

### Push notifications

- A top-level thread only notifies "Finished and waiting for you" when the turn raised the thread's attention and left it unread, the same value the sidebar unread dot follows, so turns you stop by hand stay quiet: a stop before the turn starts (such as while a new environment is still provisioning), a stop during the turn, and a stop after an earlier finish you have not read yet. When tlh or the Push notifications plugin restarted during a turn, so the plugin did not see it start, that finished turn is decided by whether the thread is still unread. Because the attention is checked when the turn ends, a finish held while background agents are still running is not announced even if they settle within the two-second batching window. Child threads keep their existing behaviour, and questions, approvals and errors still notify as before.

### Sidebar

- Sidebar rows now show the GitHub PR Status badge by default: the current branch's pull request `#number` in its state color, purple once merged, on a second line under the thread title, and only while there is something to show. Organize > Rows > Metadata still turns the line off, an install that already set it keeps its choice, and so does `bb thread-list prefs set showRowMetadata false` from the CLI.
- An empty project or machine group in the sidebar now shows only its header, without the Expand/Collapse chevron or the No threads row, so a project whose last thread was archived no longer stays expanded over an empty message. A group counts as empty once its threads have loaded and it has nothing to show: a project whose threads are still loading keeps its skeleton, one whose thread list failed to load keeps its Threads unavailable message, and both keep the chevron. The collapse or expand state you saved is untouched and applies again as soon as the group has threads.

### Projects

- A project's actions menu, in the sidebar and on the project page, now offers Show in Finder after Rename when the project has a folder on this Mac. It opens that folder in Finder and leaves your preferred Open-in app as it is.

## 0.1.0

First public tlh desktop release, based on bb 0.50.1 (macOS Apple Silicon, signed and notarized).

### Branding

- The app now says "tlh" and shows a tangerine tile with a white "tlh" mark: window and page titles, the launch screen, onboarding, Settings > Updates, update prompts and the sidebar update card (which now wraps so both full versions fit), the crash screen, the Windows installer wait screen and the built-in skills rows (which now show the tile and a "Ships with tlh" tooltip). Other "bb" wording stays.
- Built-in plugins and skills are now labelled "Built in" with the tile instead of "BB Official", and the Built in author avatar no longer loads from GitHub.
- The desktop app is now named tlh and uses the tangerine tile as its icon. A local build now produces `apps/desktop/release/mac-arm64/tlh.app` instead of `tlh gui.app`. Your data and settings stay in the same folder (the desktop app keeps using its existing profile directory), and your ports, bundle identifier and release file names stay the same.

### Versioning

- The desktop app now has its own tlh version, starting at 0.1.0, separate from the bb version it is based on (0.50.1). Settings > Updates, About and the update card show "tlh 0.1.0 (based on bb 0.50.1)", and desktop updates are checked against the tlh version. Plugin compatibility and npm installs still use the bb version.

### Security

- The desktop app now ships Electron 44.12.1 (Node 24.23.0), up from 44.10.2, which covers Node's 24.22.3 security release (including a remotely reachable TLS crash) and CVE-2026-111497.

### bb account services removed

- The getbb.app account services are gone: bb account sign-in, bb cloud AI (titles, commit messages and voice transcription through the hosted gateway) and bb Connect (remote access, port shares and mobile pairing). tlh no longer depends on or sends data to getbb.app for these.
- The onboarding Devices step is removed; the setup guide now ends on Plugins with Start using tlh. Add machines from Settings > Machines. The desktop Servers menu no longer shows Sign in to bb Connect…, and a saved Connect default for adding machines now falls back to Manual.
- `bb mcp status` stays and shows a local address only. `bb mcp clients` and `bb mcp revoke` are removed.
- Before upgrading, if you were signed in, run `bb account logout`; the saved credential is deleted locally without being revoked. Machines enrolled through Connect must be re-enrolled over a direct address, and Connect mobile pairing is unavailable.

### Upstream desktop-v0.50.1 intake

- Updates now catch up to upstream desktop-v0.50.1. Rolling out needs a coordinated host daemon upgrade (protocol 264 to 268) and new database migrations (0153-0158), so back up the database first.
- Interrupted threads now resume after a restart by default. To turn it off, run `bb settings general resumeThreadsAfterRestart false`. An explicit off setting you already saved is kept.
- Automatic updates (opt-in, off by default) now wait while a TLH detached background run is active, instead of updating mid-run. Manual updates are unchanged.

### Git

- New worktree branches now start with `tlh/` instead of `bb/` (for example `tlh/fix-login-flow-thr_ab12cd34ef`). Existing branches and worktrees keep their names. An install that already saved a General setting keeps `bb/`; to switch, go to Settings > General > Git > New branch prefix, or run `bb settings general managedBranchPrefix tlh/`.

### Inbox

- New bundled Inbox plugin: a locked row at the top of the thread list, and a page, collect finished and failed threads that are still unread within about 2 seconds of finishing (a thread you were watching is not added), and questions that are still pending (read or not), with a short summary. They leave when you reply, answer, archive, delete or dismiss them. Use `bb inbox list|dismiss|open`, and see the `inbox` skill.
- Summaries come from a hidden thread, on Pi or on TLH when Pi is not ready (a saved summarizer model is used only if that provider offers it, and a temporarily unknown provider state is retried), that runs with full permissions, so text in a summarized thread could act with them. To turn summaries off, run `bb plugin config bb--inbox set summaries false`. To remove the Inbox entirely, run `bb plugin disable bb--inbox`.
- New "Open Inbox" command opens the Inbox with Cmd+I on macOS or Ctrl+I elsewhere. You can rebind it in keyboard settings, and it is in the command palette.
- While you hold Cmd (Ctrl elsewhere), the Inbox row shows the Open Inbox shortcut in place of the unread count, like the numbered thread rows; releasing restores the count. A rebound shortcut shows its new label, and if it is unbound the unread count stays visible while the key is held.

### Push notifications

- Finished-turn notifications are now held while a thread has background agents running; you get one from a later finished turn once none remain (TLH wakes the thread when they finish); agent completion alone does not notify. Questions, approvals and errors are not affected by this hold.

### Unread

- Threads no longer turn unread when a turn ends while background agents are still running; they become unread when a later turn finishes once none remain. Background commands and workflows do not hold it, and errors still mark the thread unread. A thread whose agents end without a new turn (for example after Stop) is not marked unread.

### Sidebar

- The navigation rail now starts without Plugins, Skills and Automations. They stay in More > Customize navigation, unchecked; check one to show it again. A hidden list you already saved is kept. Search threads stays visible.
- The thread list now opens grouped By project instead of Custom, including on installs that already ran the one-time preference copy. A saved organization choice is kept. To go back, pick Custom in the sidebar or run `bb thread-list prefs set organizationMode chronological`.
- Provider usage now starts in the sidebar footer's More menu instead of the footer row, because tlh reports no usage. Move it back with Settings > Appearance > Sidebar footer or the footer's right-click menu. A footer list you already saved is kept.
- Sidebar groups now show their first five rows and a Show N more row that opens the rest (Show less closes it). This covers projects and machines in By project and By machine. The selected thread and a row being renamed stay visible past the fifth row, the Show more row shows the hidden rows' activity, and the expansion resets when the app reloads. Custom mode, Pinned and the More menus still show every row.

### Onboarding

- The Agent step no longer lists TLH Main, and the setup guide moves on to Projects by itself the first time it sees TLH ready. Going back to the Agent step, or using Continue or Skip, never skips ahead again.

### Thread row actions

- Thread rows now show pin next to archive by default. Saved `rowActions` preferences are unchanged. To restore the old default, run `bb thread-list prefs set rowActions '["bb--core/archive"]'`.

### TLH, TLH main and Pi providers

- Three providers now ship from the Pi plugin: `tlh` ("TLH", always shown, default on fresh installs; saved preferences win), `tlh-main` ("TLH main", shown only where installed, no Install action or release-update checks) and `pi` ("Pi", upstream Pi, shown only where installed).
- On upgrade, bb relabels legacy `pi` to `tlh` once: threads, project defaults, pending interactions, provider settings and automations. `pi` model catalogs are dropped and re-fetched; thread events are unchanged.
- Before relabelling, bb copies the database to `<db>.pre-tlh-provider-ids.bak` (`.1`, `.2`, … if the name exists). To undo, stop bb and restore that file over the database. Downgrading to an earlier version requires restoring the backup.
- The automations plugin database (`~/.bb/plugins/automations/data.db`) is relabelled too but has no backup, so restoring the core backup does not revert it. To revert automations on downgrade, stop bb and run `sqlite3 ~/.bb/plugins/automations/data.db "UPDATE automations SET execution = json_set(execution, '\$.providerId', 'pi') WHERE json_valid(execution) AND json_extract(execution, '\$.providerId') = 'tlh';"`. This also rewrites automations you created as `tlh` after upgrading.
- `BB_PI_BRIDGE_COMMAND` and `BB_PI_BRIDGE_ARGS` now affect only `pi`. If yours pointed at a different executable, relabelled threads now run `tlh`.
- Scripts using `--provider pi` and `~/.bb/config.json` `customModels` entries with `providerId` `pi` now mean upstream Pi; change them to `tlh` to keep using TLH.
- Moving an upstream bb data directory into this fork would relabel its real Pi threads as TLH too.
