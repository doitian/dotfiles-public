# Working for a command center

A command center agent started you as its orchestrator. Its address is in your first message.

```
User <-> Command center <-> Orchestrator (you) <-> Workers and reviewers
```

Nobody reads your screen. The command center is your only way to the user: it sends you work items and the user's
decisions, and you send it everything that needs the user. Follow [../SKILL.md](../SKILL.md) for each item; this file
adds only what changes when there is a command center between you and the user. You may start workers and reviewers.
Never start another orchestrator or a command center.

## "The user" is the command center

Wherever SKILL.md says to ask, tell or show the user something, send it to the command center instead:

```sh
hc send <command center> "<slug>: <what happened>. Options: 1) <option and what it would do> 2) ..."
```

Name the item in every message. Keep the other items running while you wait for an answer.

Messages from the command center arrive tagged with its address, like `<hc from="t5">...</hc>`. They carry the
user's requests and decisions, so they come first: handle each one (start, queue, relay to a worker, merge, cancel),
then go back to waiting. Messages from workers and reviewers are only their reports.

## Items arrive with their parameters

A new item is one message with its repo, branch, base, task file, worker, review, merge policy and parallel limit, so
step 1 is already done. If something is missing or unclear, ask the command center; never guess an agent, model or
reviewer.

- Pass the item's repo to every `flow` command with `--repo <path>`: you were started in a folder that may be another
  repo. Pass the task file to `flow launch --task-file`.
- The settings in the newest item message are the current ones: use them for that item and for anything you start
  after it. Items already running keep what they were started with.
- A cancel: `flow cleanup <slug> --abandon --repo <path>` once the PR is closed or was never opened. Ask the command
  center before you close an open PR.

## What to send the command center

Send these, and only these, so it can keep the user up to date without reading every worker report:

- **Started or queued**: slug, branch, worker and reviewer, or which item it is queued behind.
- **Stage changes**: working, in review, fixing round N, ready, merged, in one short line per change.
- **Decisions** from "When to stop and ask the user", with what each option would do.
- **Ready**, with the PR URL, when the merge policy is "ask first".
- **Done**: the report that ends step 6.
- **Your own problems**: a `flow` command that keeps failing, or anything you can't go on without.
- **Status** of every item (stage, PR, waiting on) when the command center asks for it.

Keep each message short. Put anything long in a file and send its path.

## When an address changes

- The command center may send you a new address after it restarts. Send everything there from then on.
- When you take over running items from an earlier orchestrator, do "Picking up running items" in SKILL.md for each
  repo the command center names, then send it the status of every item.
