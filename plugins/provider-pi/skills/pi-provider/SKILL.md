---
name: pi-provider
description: "Inspect BB Pi provider support for message editing and context compaction."
---

# Pi provider

Pi supports editing and rerunning eligible user messages and compacting idle or
errored threads through the core `bb thread edit-message` and `bb thread compact`
commands. Inspect the thread first and use live command help for arguments.
Provider confirmation determines whether the operation completed.

Use the target host's provider catalog for available models and execution options.

## Subscription usage

`tlh` and `tlh-main` report TLH subscription usage; `pi` reports none. It needs
a TLH release that includes `tlh usage`, and an older TLH reports "Update TLH
to see usage." Inspect it without the app with
`bb settings usage --json --machine <id-or-name>` for the host-local provider
view, or
`bb plugin rpc inspect provider-pi provider-usage.v1.listResources --json` for
the Usage card's rows (one Claude row and one ChatGPT row per machine and TLH
flavor). Reading usage never changes TLH login state: bb runs only
`tlh usage --json` and never reads TLH auth files or refreshes its tokens.

## Provider ids

The plugin supplies three providers: `tlh` (The Last Harness; always shown and
the fresh-install default), `tlh-main` (a main-branch build; shown only where
the `tlh-main` CLI is installed) and `pi` (upstream Pi; shown only where the
`pi` CLI is installed). Choose one with `--provider <id>`, for example
`bb thread spawn --provider tlh-main`, and check `bb provider list` for what a
machine offers. `BB_PI_BRIDGE_COMMAND` and `BB_PI_BRIDGE_ARGS` affect only `pi`;
`tlh` and `tlh-main` always launch their own CLI.

## Reload

`/reload` restarts a thread's Pi process from its session file so changed
extensions, skills, prompts and settings are picked up. Send it from the
composer `/` menu (listed for `tlh`, `tlh-main` and `pi`) or with
`bb thread tell <id> "/reload"`. The model and thinking level are kept, and it
starts no run; a "TLH reloaded." note appears just after it completes. It is
rejected while a turn is running, while another reload is in progress and while
background agents are running; wait or stop them, then retry. A failed reload
keeps the previous session usable, and stopping the thread cancels a reload.
Reloaded commands work as soon as they are typed. New ones show in that
thread's `/` menu shortly after the reload, because the thread publishes its own
Pi process's command list. They reach other threads and the new-thread composer
through the server's cache of the project catalog. In the reloaded thread,
removed or re-described commands linger until that cache refreshes. In other
threads, a removed command stays listed until that thread's Pi process loads its
commands again: the process starts again, the thread is sent `/reload`, or an
extension command calls `ctx.reload()`. An ordinary turn or an unrelated command
does not remove it.
`bb thread commands <id>` prints the thread's published list.
