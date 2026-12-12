---
name: herdr-pr-flow
description: Orchestrate a work item end to end through herdr-core (hc). Make a new git worktree set up with `git-wta --setup`, start a chosen agent and model on the task there, have it open a PR, get the PR reviewed by a second hc agent or an online review bot, send merge conflicts, CI failures and review comments back to the worker until they are fixed, squash merge when ready, then remove the worktree, its hc terminals and Herdr space, and its branches. Use when asked to hand a task to an agent and see it through to a merged PR, or to resume or check on such a flow.
---

# Orchestrate a work item to a merged PR with herdr-core

You are the orchestrator. One worker agent does the change in its own worktree. A reviewer (an hc agent or an online
bot) reviews the PR. You run the loop between them, and you merge. Never edit the worker's code yourself: send it
the problems.

`scripts/flow.mjs` (JavaScript, no dependencies) does every step that has a right answer. Run it from the base repo
or pass `--repo <path>`. Its output is JSON. Below, `flow` means
`bun ~/.agents/skills/herdr-pr-flow/scripts/flow.mjs`, with `node` in place of `bun` when bun isn't installed. Each work item has a slug (its branch, shortened for hc
names) and a state file in the repo's `.git/herdr-flow/<slug>.json`. `flow list` shows the items, so you can pick a
flow back up after a restart.

Read `hc --skill` first if you haven't this session. You need to run inside herdr-core (`$HC_TERMINAL_ID` set), with
`gh` signed in to the repo's GitHub host. Everything here runs on this computer.

## 1. Ask what's missing

Before starting, settle these with the user. Ask in one go for anything they didn't say:

- **The task.** A tracker link or a written description: whatever the worker needs to start.
- **Worker agent and model**, e.g. `claude` with `opus`, `codex` with `gpt-6.1-sol`, `pi`, `opencode`. Use one of
  `hc templates` only if one fits.
- **Review**: either an **agent** (which agent and model; a different model from the worker's catches more), or an
  **online** reviewer: the bot's login (e.g. `copilot`, `coderabbitai`), and whether it reviews on its own or must
  be asked (by `gh pr edit <n> --add-reviewer <login>` or a comment such as `@coderabbitai review`).
- **Branch name**: propose one (`<ticket>-<short-summary>`, lowercase, dashes). **Base**: default branch unless
  they say otherwise.

## 2. Make the work item

```sh
flow new --branch <branch> [--base <base>] --review agent
flow new --branch <branch> --review online --reviewer <login>
```

This fetches the base, adds the worktree at `<worktrees.directory>/<repo>/<branch>` (Herdr's own layout, default
`~/.herdr/worktrees`) on a new branch from `<remote>/<base>`, runs `git-wta --setup <base repo> .` in it, and
opens a Herdr space named after the slug without taking focus. Setup can take a while: run it through `hc run
--timeout 1800 bun ... new ...` if your shell tool would block on it. It refuses a branch that already exists
locally or on the remote. If setup fails, the worktree stays: show the user the output.

## 3. Start the worker

Copy `references/worker.md` to a temp file and replace `{{TASK}}` with the task: the issue's full text or the user's
words, plus any constraints they gave. Leave the other `{{...}}` placeholders; `launch` fills them. Then:

```sh
flow launch <slug> --role worker --agent claude --model opus --message-file <file>
flow launch <slug> --role worker --agent codex --model <m> --arg <codex flag> --message-file <file>
flow launch <slug> --role worker --template <name> --message-file <file>
```

It starts the agent with `hc run --bg` in the worktree, named `<slug>`, labeled `flow.item=<slug>`, in the item's
Herdr space, with `--outlive-parent` so the work survives your session. Claude Code gets `--permission-mode auto`
unless you pass `--mode`; codex gets `--no-daemon`; use `--arg` for other agents' flags (repeatable). The worker
must be able to commit, push, and run `gh` without a person.

## 4. Run the loop

Repeat until the verdict is `merged`, `closed`, or something needs the user:

1. Wait without polling: `hc wait --children any` returns on the next report or state change from the worker or
   reviewer. While nobody is working (CI running, waiting on a bot), run a watcher and wait on it instead:

   ```sh
   hc run --bg --rm --name <slug>-w -- bun <abs path to flow.mjs> watch <slug> --repo <repo> --interval 60
   hc wait --children any
   ```

   `watch` exits once there is something to act on or the PR's state changes (124 after 30 minutes with no
   change). One `hc wait` per tool call; end the call to receive messages.
2. Run `flow status <slug>` and act on its `verdict`:

| Verdict | Do |
|---|---|
| `no_pr` | The worker is still working, or stopped without opening a PR: read its screen (`hc read <slug> --lines 80`) and tell it what's missing. |
| `wait` | Look at `waiting`. `needs_review`: start or re-run the review (below). `ci_pending`, `mergeable_unknown`, `worker_busy`: wait. |
| `fix` | Send every item of `problems` to the worker in one message (below), then wait. |
| `blocked` | Read `needsUser`. A worker that's `blocked` is asking for a permission or a decision: read its screen and ask the user; don't press keys for them. `protected`: branch protection needs something like a human approval; tell the user. |
| `ready` | Merge (step 5). |
| `merged` | Clean up (step 6). |
| `closed` | Ask the user whether to abandon the item, then step 6 with `--abandon`. |

### Review

The PR must be reviewed on its current head before it can be `ready`.

- **Agent review.** Once the PR exists and the worker is idle, run `flow status <slug>` (this records the PR
  number and head), copy `references/reviewer.md` to a temp file, and start the reviewer:

  ```sh
  flow launch <slug> --role reviewer --agent claude --model <m> --message-file <file>
  ```

  It reviews the head commit, posts one review with inline comments, and ends the body with a
  `<!-- herdr-flow-review head=<sha> verdict=pass|changes -->` marker. `status` reads the newest marker:
  `needs_review` with `stale: true` means the worker pushed since. Ask for a re-review in the same terminal so it
  keeps its context: `hc send <slug>-rv "Re-review head <sha>"`.
- **Online review.** Trigger the bot if it needs it, once per round. Its review counts once it has posted
  anything on the PR. If it never reviews pushes after its first review, its open threads still gate the merge,
  but don't wait on a re-review it won't give.

Unresolved review threads from anyone (bots, people) are problems in both modes.

### Sending problems to the worker

One message per round, listing each problem with what it needs. Pass details through, don't paraphrase them away:

- `conflicts` / `behind`: "Merge `<remote>/<base>` into your branch, resolve the conflicts, run the checks, push."
- `ci_failing`: each failing check's name and URL. The worker reads the logs itself.
- `review_threads`: each thread's id, file and line, author, and body.
- `review_changes`: the review URL. Findings it didn't post inline are in the review body.
- `changes_requested`: the reviewer's review. Ask the worker to address it, and tell the user if a person must
  re-review.
- `uncommitted`, `out_of_sync`, `draft`: the worker stopped with work unpushed or the PR still a draft.

```sh
hc send <slug> "Round 2. Fix these, push, and report: 1) CI 'test (ubuntu)' fails: <url> 2) Thread <id> on src/x.rs:42 by coderabbitai: <body> ..."
```

Then `hc wait --children any`. When the worker reports, read its report (it may decline a finding with a reason).
A decline you disagree with goes back to it with your reason. If it touches what the user asked for, ask the user.

### When to stop and ask the user

- A worker or reviewer is `blocked` or `error`, or exited.
- The same problem comes back after two fix rounds, or there have been 4 review rounds without a pass.
- The worker and reviewer disagree on something about scope or design.
- Anything would need a force-push to the base, closing the PR, or changing branch protection or CI settings.

## 5. Merge

```sh
flow merge <slug>
```

It re-checks the status and merges only when it is `ready`, with `gh pr merge --squash --match-head-commit <head>`.
A push after that check makes it fail instead of merging unseen commits. GitHub's default squash title and body
are used. If it fails, run `flow status <slug>` and continue the loop.

## 6. Clean up

```sh
flow cleanup <slug>              # the PR is merged
flow cleanup <slug> --abandon    # the user chose to drop it (PR closed, or none opened)
```

In order, it:

1. Ends and removes the item's hc terminals (by the `flow.item` label).
2. Closes its Herdr space.
3. Runs `mbx clean` for a cargo worktree.
4. Runs `git worktree remove`.
5. Runs `git branch -D <branch>`.
6. Deletes the remote branch when it still exists and points at the PR's head.
7. Deletes the state file.

It stops without removing anything when:

- the PR is still open, or closed without `--abandon`;
- another live terminal is still in the worktree;
- the worktree has uncommitted or untracked files;
- the local branch has commits the PR never had.

Show the user that reason. Pass `--force` only when they say to. Kill the watcher you started (`hc kill <slug>-w`)
if it's still running.

End by telling the user: PR URL, merged commit, review rounds, what was fixed along the way, and anything left
over (a kept remote branch, a step that failed).
