# Working for a command center

A command center agent started you as its orchestrator. Its address is in your first message.

Nobody reads your screen. The command center is your only way to the user. Workers ask the user themselves,
through hc-inbox or, without it, the command center, but still report to you. Follow [../SKILL.md](../SKILL.md)
for each item; this file adds only what changes when there is a command center between you and the user. You may
start workers and reviewers. Never start another orchestrator or a command center.

## "The user" is the command center

Wherever SKILL.md says to ask, tell or show the user something, send it to the command center instead:

```sh
hc send <command center> "<slug>: <what happened>. Options: 1) <option and what it would do> 2) ..."
```

Name the item in every message. Keep the other items running while you wait for an answer.

Messages from the command center arrive tagged with its address, like `<hc from="t5">...</hc>`. They carry the
user's requests and decisions, so they come first: handle each one (start, queue, relay to a worker, merge, cancel),
then go back to waiting.

Workers send their own questions through hc-inbox or straight to the command center, and get the answer
themselves. A worker's **Waiting on the user** report pauses only that item. Don't ask again or relay the answer.
When the worker reports the decision, apply it to reviews and later items as in SKILL.md. Pass it to the command
center only when the report names an hc-inbox message: the command center gave every other answer itself. If the worker reports an unreachable address, give it the
current command center ID and ask it to resend any unanswered request. If it still can't send or a permission
prompt has it `blocked`, bring the issue to the command center yourself.

## Items arrive with their parameters

A new item is one message with its repo, branch, base, task file, worker, review, merge policy and parallel limit, so
step 1 is already done. If something is missing or unclear, ask the command center; never guess an agent, model or
reviewer.

- Pass the item's repo to every `flow` command with `--repo <path>`: you were started in a folder that may be another
  repo. Pass the task file to `flow launch --task-file` as the command center wrote it: the work of reading the code,
  deciding the approach and planning belongs to the worker, and you add none of it.
- Add `--user-terminal <command-center-id>` to every `flow launch --role worker`, including replacements. Use the
  latest ID from the command center (e.g. `t5`), not your own `$HC_TERMINAL_ID`.
- The settings in the newest item message are the current ones: use them for that item and for anything you start
  after it. Items already running keep what they were started with.
- A new version of a running item's task: replace the kept copy and tell the worker and any running reviewer what
  changed, as in "What the user decides" in SKILL.md.
- A cancel: `flow cleanup <slug> --abandon --repo <path>` once the PR is closed or was never opened. Close an open PR
  (`gh pr close <url> --comment "<reason>"`) when the cancel says to; otherwise ask the command center first.

## What to send the command center

Send these, and only these, so it can keep the user up to date without reading every worker report:

- **Started or queued**: slug, branch, worker and reviewer, or which item it is queued behind.
- **Stage changes**: working, waiting on the user, in review, fixing round N, ready, merged, in one short line per
  change.
- **Decisions** from "When to stop and ask the user", with what each option would do.
- **User decisions a worker got through hc-inbox**, with the item: the command center never saw them.
- **Ready**, with the PR URL: a merge is the user's call, so this goes to the command center every time unless the
  user said to merge each PR when ready. Merging is theirs to approve; `flow merge` takes `--user-approved` for that.
- **Done**: the report that ends step 6.
- **Your own problems**: a `flow` command that keeps failing, or anything you can't go on without.
- **Status** of every item (stage, PR, waiting on) when the command center asks for it.

Keep each message short. Put anything long in a file and send its path.

## When an address changes

- When the command center gives you a new address, use it for reports and all future worker launches, including
  queued items. Tell each live worker:
  `hc send <slug> "Your user terminal is now <id>. Resend there any unanswered request you sent to the old one; leave hc-inbox requests as they are."`
- When you take over running items from an earlier orchestrator, follow "Picking up running items" in SKILL.md only
  for the repo and slug pairs the command center names. Leave other items in those repos alone. Send the command
  center the status of the items you took over.
