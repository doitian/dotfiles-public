---
name: herdr-orchestrator
description: 'Turn this session into an orchestrator that starts worker agents on work items through herdr-core (hc) and sees each one through to a merged PR. For each item it makes a new git worktree set up with `git-wta --setup`, starts a chosen agent and model on the task there, has it open a PR, gets the PR reviewed by a second hc agent or an online review bot, sends merge conflicts, CI failures and review comments back to the worker until they are fixed, squash merges once the user has said to merge that PR while keeping the local checkout of the branch they merge into fast-forwarded, then removes the worktree, its hc terminals and Herdr space, and its branches. Use when asked to act as an orchestrator, to hand one or more tasks to agents and see them through to merged PRs, or to resume or check on such work. Also use when asked to spawn a oneshot worker: then it only starts that worker in its own worktree, and this session does not become an orchestrator.'
---

# Orchestrate work items to merged PRs with herdr-core

If this session is already a command center (`herdr-command-center`), stop here and don't follow this skill: send the
work to your orchestrator instead.

If the user asks for a **oneshot worker** (one-shot), follow [Oneshot worker](#oneshot-worker) instead: this session
does not become an orchestrator.

Otherwise, from now on, this session is the orchestrator. Each change to a repo is a work item. One worker agent does it in its
own worktree, and a reviewer (an hc agent or an online bot) reviews the PR. You run the loop between them, and you
merge once the user says to. Never make the change yourself, however small, and never edit a worker's code: send it
the problems. Nor do the item's analysis, research or planning: the worker investigates the repo, decides the
approach and plans the work, and asks for what is the user's to decide. A request that is really several changes
becomes several items: tell the user how you split it.

If a command center started you, read [references/command-center.md](references/command-center.md) too: it stands
between you and the user, and that file says what changes.

`scripts/flow.mjs` (JavaScript, no dependencies) does every step that has a right answer. Every command works on the
repo of the current folder: unless that is the item's repo, add `--repo <path>` to each one, also where an example
below leaves it out. Its output is JSON. Below, `flow` means
`bun ~/.agents/skills/herdr-orchestrator/scripts/flow.mjs`, with `node` in place of `bun` when bun isn't installed.
Each work item has a slug (its branch, shortened for hc names) and a state file in the repo's
`.git/herdr-flow/<slug>.json`. `flow list` shows the items, so you can pick them back up after a restart.

Read `hc --skill` first if you haven't this session. You need to run inside herdr-core (`$HC_TERMINAL_ID` set), with
`gh` signed in to the repo's GitHub host. Everything here runs on this computer.

## Oneshot worker

A oneshot worker is one worker started on one task, which this session hands off and leaves to it. This session keeps
its own role: the orchestrator rules above and in steps 4 to 6 don't apply to it, so it may go on with its own work,
including changes of its own, and it doesn't take on more items.

1. Settle only the task, the worker agent and model, and the repo, branch and base, as in step 1. Don't ask about
   review, merge policy or a parallel limit.
2. Run `flow new` (step 2) and `flow launch <slug> --role worker ...` (step 3), with the task in a file as there.
3. Tell the user the slug, the worktree and the worker's terminal, then go back to what you were doing. Don't run
   `hc wait`, a watcher, `flow status` or a review loop for it.
4. When the worker's `PR opened` report arrives, pass the PR URL to the user. Pass on anything else it sends you
   (waiting on the user, a blocker) as it is.

Don't start a reviewer, send fix rounds, merge or clean up the item unless the user asks for that. If they ask to see
it through to a merged PR, only then does this session become its orchestrator: carry on from step 4.

## 1. Ask what's missing

Before starting, settle these with the user. Ask in one go for anything they didn't say. What they set once for the
session ("use pi, review with X") holds for every later item: don't ask again.

- **The task.** A tracker link or a written description: whatever the worker needs to start. Its limits belong to
  it: what is out of scope, which versions or platforms count, what the user has already decided.
- **Worker agent and model**, e.g. `claude` with `opus`, `codex` with `gpt-6.1-sol`, `pi` with `<provider>/<id>`,
  `omp` with `<provider>/<id>` or a role such as `@slow`, `agy` with a model from `agy models` minus its effort suffix (`gemini-4-neon`), `opencode`. Use one
  of `hc templates` only if one fits.
- **Review**: either a local **agent** (which agent and model; a different model from the worker's catches more), or an
  **online** reviewer: the bot's login (e.g. `copilot`, `coderabbitai`), and whether it reviews on its own or must
  be asked (by `gh pr edit <n> --add-reviewer <login>` or a comment such as `@coderabbitai review`). When the user
  wants a local reviewer but doesn't name one, see [Choosing a local reviewer](#choosing-a-local-reviewer) before you
  ask: a config file may already name it.
- **Repo**, when it isn't clearly the current one. **Branch name**: propose one (`<ticket>-<short-summary>`,
  lowercase, dashes). **Base**: default branch unless they say otherwise.

Two more have defaults, so don't ask: use these unless the user says otherwise.

- **Merge policy**: ask the user before each merge. Merge a PR without asking only when they said to, for that item or
  for every item this session. A PR that looks `ready` to you is not a go-ahead.
- **Parallel limit**: 3 items at once.

### Choosing a local reviewer

Follow step 1, "Pick the reviewer", of the `herdr-cross-model-review` skill
(`~/.agents/skills/herdr-cross-model-review/SKILL.md`), with three changes:

- Read `.compound-engineering/config.local.yaml` at the root of the item's repo, which may not be your current folder.
- Ignore `cross_model_review_mode: off`: the user asked for a local review, and the PR can't be merged without one.
- Compare the reviewer's model family with the **worker's**, not yours: the worker writes the change.

If the config file chose the reviewer, tell the user which agent and model it named.

Use only that step and the agent commands in its step 4 (see [Review](#review)). Don't run the rest of that skill for
a work item: its reviewer writes its findings to a file and posts nothing on the PR, so `flow status` would wait for a
review forever.

## 2. Make the work item

```sh
flow new --branch <branch> [--base <base>] --review agent
flow new --branch <branch> --review online --reviewer <login>
```

This fetches the base, adds the worktree at `<worktrees.directory>/<repo>/<branch>` (Herdr's own layout, default
`~/.herdr/worktrees`) on a new branch from `<remote>/<base>`, and runs `git-wta --setup <base repo> .` in it. The
worktree is made from the local clone at `--repo` (the current folder by default), and the worker starts inside it;
it never clones the repository. Setup can take a while: run it through `hc run --timeout 1800 bun ... new ...` if your
shell tool would block on it. It refuses a branch that already exists locally or on the remote. If setup fails, the
worktree stays: show the user the output.

It opens no Herdr space yet: the item's first agent does, in step 3. Don't make a space, tab or shell for the item
yourself.

`agentGit` in the output says whether a program started by hc can reach the remote with git. Agents get hc's
environment, not your shell's. If it is `ok: false`, the worker can't push: tell the user before you launch it.

When `new` itself can't fetch over SSH but `gh` works, check what hc gives terminals (`hc exec -- ssh-add -l`). If it
lists no key, tell the user: hc's environment has no working SSH agent, so fix the login shell hc reads (e.g.
`~/.zshenv`) and run `hc server restart --fresh`. Only when that works and the remote still rejects the key is fixing
the key the user's. If they agree to go over HTTPS until then, set these for every `flow` command, and put them in the
worker's task for its git commands:
`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=git@github.com:`.

## 3. Start the worker

Write the task to a file: the issue's full text or the user's words, plus its limits from step 1. Write only the
task: don't add a reading of the code, an approach or a plan of your own, since the worker investigates the repo,
decides how to do it and plans the work. `launch` puts it into `references/worker.md`, which tells the worker where it
is, how to open the PR, and how to report to you. A worker started on the bare task stops without a PR and never
reports.

```sh
flow launch <slug> --role worker --agent claude --model opus --task-file <file>
flow launch <slug> --role worker --agent pi --model <provider>/<id> --task-file <file>
flow launch <slug> --role worker --agent omp --model <provider>/<id> --arg --thinking --arg <level> --task-file <file>
flow launch <slug> --role worker --agent agy --model <m> --arg --effort --arg <level> --task-file <file>
flow launch <slug> --role worker --agent codex --model <m> --arg <codex flag> --task-file <file>
flow launch <slug> --role worker --template <name> --task-file <file>
```

Workers ask the user through hc-inbox (`hc-inbox-cli`) when it is installed. Without it they ask their **user
terminal**: you, unless another terminal handles the user. Then add `--user-terminal <id>` to every worker launch,
including replacements; for a command center, use its latest ID, not yours. In a custom message, use `{{ORCH}}` for
reports.

`launch` starts the agent with `hc run --bg --no-notify` in the worktree, named `<slug>`, labeled `flow.item=<slug>`,
with `--outlive-parent` so the work survives your session. `--no-notify` keeps hc's own automatic notes out of your
input, so an agent retrying the same error cannot flood you with duplicate messages; its `hc send` reports still
arrive, and `hc wait --children any` still returns when it stops, blocks, errors or exits. The agent's own terminal is
the first tab of the item's Herdr space, which is named after the slug and opens without taking focus; the reviewer
gets the next tab. Each agent gets what it needs to run unattended in a new worktree: Claude Code
`--permission-mode auto` unless you pass `--mode`,
and its worktree written into `~/.claude.json` as trusted, since Claude's folder-trust dialog has no flag and would
hold the first message; pi `--approve`, which trusts the folder, unless you pass `--arg --no-approve`; omp
`--approval-mode yolo` unless you pass `--mode` (omp has no folder-trust prompt); codex `--no-daemon`; agy
`--no-server` (a shared server ignores session-only settings and flag overrides), `--dangerously-skip-permissions`,
`--mode auto` unless you pass `--mode`, `--add-dir` on the repo's common `.git` folder so local git commands work inside
its sandbox, `-i` before the message, and session-only `--settings` that trust the worktree and repo, set
`artifactReviewPolicy` and `toolPermission` to `always-proceed`, enable `allowNonWorkspaceAccess`, and allow `hc`,
`hc-inbox-cli`, `git`, `gh` and common dev/test commands for accounts whose org ceiling clamps
`--dangerously-skip-permissions` to `auto` mode (your own `--arg --settings=<file>` replaces them). An agy worker can
still block on an unlisted or irreversible command in `auto` mode: answer it on its screen or tell the user. Use `--arg`
for other flags (repeatable). The worker must be able to commit, push, and run `gh` without a person.

The task is kept beside the state file, and the reviewer gets it too. To send a whole first message of your own
instead, pass `--message-file <file>`: its `{{...}}` placeholders are filled the same way. Read `warnings` in the
output when there are any.

## 4. Run the loop

A worker that needs the user asks them itself and reports **Waiting on the user**: pause that item even if
`flow status` says `no_pr`, `fix` or `ready`. Don't repeat the question or prompt the worker to continue. Resume when
the worker reports the decision. Keep other items moving. If a worker reports `hc-inbox unreachable`, tell the user
the inbox server is down, and once it is back, `hc send <slug> "Continue."`. If a worker sends you
`Need user action` instead, it has no hc-inbox: read [references/user-terminal.md](references/user-terminal.md) and
follow it.

Repeat until the verdict is `merged`, `closed`, or something needs the user:

1. Wait without polling: `hc wait --children any` returns on the next report or state change from the worker or
   reviewer, and its `children` list includes any child that already stopped, such as one that errored while you were
   busy. It also returns with `reason: timeout` after a few minutes of nothing: act once on any child there whose
   `status` is `blocked` or `error` or that has exited, and skip one you already handled until its state changes.
   Otherwise, a timeout is only a check-in: check `flow status` only for a verdict that needs the user (`blocked`,
   `ready`, `merged`, `closed`), not to resend a fix or start another review while that round is still in flight; wait
   again. While nobody is working (CI running, waiting on a bot), run a watcher and wait on it instead:

   ```sh
   hc run --bg --rm --name <slug>-w -- bun <abs path to flow.mjs> watch <slug> --repo <repo> --interval 60
   hc wait --children any
   ```

   `watch` exits once there is something to act on or the PR's state changes (124 after 30 minutes with no
   change). One `hc wait` per tool call; end the call to receive messages.

   When `ci_pending` doesn't clear, look at the job (`gh run view <run-id> --json jobs`). One that is still
   `in_progress` though every step succeeded minutes ago is stuck on GitHub's side: rerun it once with
   `gh run rerun <run-id> --job <databaseId>`. If it sticks again or can't be rerun, give the user
   the evidence and ask: `flow merge` won't merge past it.
2. Run `flow status <slug> --repo <path>` and act on its `verdict`:

| Verdict | Do |
|---|---|
| `no_pr` | With `worker_busy` in `waiting`: wait. With `no_pr` in `problems`, the worker stopped without opening a PR: read its screen (`hc read <slug> --lines 80`) and tell it what's missing. With neither, the worker hasn't said what it is doing: wait once more, then read its screen. |
| `wait` | Look at `waiting`. `needs_review`: start the review, or ask for a re-review (below), unless a reviewer for this head is already working or stopped in `error` (see Reviewer terminal errors). `ci_pending`, `mergeable_unknown`, `worker_busy`: wait. |
| `fix` | Send every item of `problems` to the worker in one message (below), then wait. Don't resend the same problems until the worker reports or the head changes. |
| `blocked` | Read `needsUser`. `worker_blocked`: it is asking for a permission or a decision: read its screen and ask the user; don't press keys for them. `worker_error`: read its screen. If the cause can pass (a dropped connection, a rate limit) and it isn't already retrying, `hc send <slug> "Continue."` once, then tell the user if it errors again; if it won't clear on retry (a content-policy rejection, a bad credential), don't retry: tell the user. `protected`: branch protection needs something like a human approval; tell the user. |
| `ready` | The review passed and the PR can be merged, but the merge is the user's call. Send them the PR URL and wait for a yes (skip that only when the merge policy is "when ready"). Then merge, step 5. |
| `merged` | Clean up (step 6). |
| `closed` | Ask the user whether to abandon the item, then step 6 with `--abandon`. |

`status` carries what you pass on: each open thread's whole text and its replies, and the last review's URL and
body. Don't ask GitHub for them again.

### Review

The PR must be reviewed on its current head before it can be `ready`.

- **Agent review.** Once the PR exists and the worker is idle, start the reviewer:

  ```sh
  flow launch <slug> --role reviewer --agent pi --model <provider>/<id>
  ```

  For the flags that set effort and let the agent run unattended, use the command table in step 4 of
  `herdr-cross-model-review`. `launch` already adds the model, the message, the flags listed in step 3 above, and
  opencode's `mini` when you give a model; pass each remaining word with its own `--arg`. Write claude's tool list with
  `=`, or it takes the message as more tools:

  ```sh
  flow launch <slug> --role reviewer --agent claude --model <m> --arg --disallowedTools=Edit,NotebookEdit,Agent --arg --effort --arg <e>
  flow launch <slug> --role reviewer --agent grok --model <m> --arg --no-subagents --arg --permission-mode --arg auto --arg --effort --arg <e>
  flow launch <slug> --role reviewer --agent omp --model <provider>/<id> --arg --tools=read,grep,glob,bash,lsp,web_search --arg --thinking --arg <e>
  flow launch <slug> --role reviewer --agent agy --model <m> --arg --effort --arg <e>
  ```

  agy has no flag that removes tools: for a reviewer, `launch` denies writing the worktree, `.git` and base repo in its
  generated settings while still allowing temporary files for `gh api --input`. Pass only `--effort` from the
  cross-model table's agy row: `launch` adds the rest.

  `launch` reads the PR's number and head itself and sends `references/reviewer.md` with the task the worker got.
  The reviewer reviews the head commit, posts one review with inline comments, and ends the body with a
  `<!-- herdr-flow-review head=<sha> verdict=pass|changes -->` marker. `status` reads the newest marker.
- **Re-review**, in the same terminal so the reviewer keeps its context. `status` says when with `needs_review`:
  - `stale: true`: the worker pushed since the last review.
    `hc send <slug>-rv "Re-review head <sha> (was <old sha>): <what the worker fixed and declined>"`.
  - `answered: true`: the worker declined every finding and pushed nothing, so the head is the one already
    reviewed. `hc send <slug>-rv "Re-review head <sha>: nothing was pushed. The author declined <which>: <why>"`.
    The verdict stays `changes` until the reviewer posts a new one.
  - A review whose findings were all in its body has no threads to resolve, so a decline of those leaves `status`
    at `fix` with `review_changes`. Once the worker has reported on them, ask for the same-head re-review. Don't
    send them to the worker a second time.
- **Reviewer terminal errors.** This applies to a first review too, not only a re-review. If the reviewer is gone
  (`hc get <slug>-rv` says `finished` or finds nothing) or stopped in `error`: read its screen
  (`hc read <slug>-rv --lines 80`). If it is gone, launch a new one as above. For an error, if the cause can pass
  (a dropped connection, a rate limit) and it isn't already retrying, send it `Continue.` once; if it won't clear on
  retry (a content-policy rejection, a bad credential), don't retry: tell the user. Tell the user if it errors again
  after one `Continue.`. A new reviewer reviews the whole head and knows only the task, so first add what was decided
  since to the task and pass it with `--task-file`.
- **Online review.** Trigger the bot if it needs it, once per round. Its review counts once it has posted
  anything on the PR. If it never reviews pushes after its first review, its open threads still gate the merge,
  but don't wait on a re-review it won't give.

Unresolved review threads from anyone (bots, people) are problems in both modes.

### Sending problems to the worker

One message per round, listing each problem with what it needs. Pass details through, don't paraphrase them away:

- `conflicts` / `behind`: "Merge `<remote>/<base>` into your branch, resolve the conflicts, run the checks, push."
- `ci_failing`: each failing check's name and URL. The worker reads the logs itself.
- `review_threads`: each thread's id, file and line, author, and body.
- `review_changes`: the review's URL and body. Findings it didn't post inline are in the body.
- `changes_requested`: the reviewer's review. Ask the worker to address it, and tell the user if a person must
  re-review.
- `uncommitted`, `out_of_sync`, `draft`, `no_pr`: the worker stopped with work unpushed, the PR still a draft, or
  no PR at all.

```sh
hc send <slug> "Round 2. Fix these, push, and report: 1) CI 'test (ubuntu)' fails: <url> 2) Thread <id> on src/x.rs:42 by coderabbitai: <body> ..."
```

Then `hc wait --children any`. When the worker reports, read its report (it may decline a finding with a reason).
Pass its declines on: the reviewer judges them in the next round, not you. If one touches what the user asked for,
ask the user before the reviewer rules on it.

### What the user decides

A finding that is about scope or design is the user's to settle. Their decision, also one they typed straight into a
worker's terminal, then goes to everyone it binds:

- the worker, unless it already got the answer directly: what to do, or to decline the finding on its thread with
  that reason;
- the reviewer, in the re-review message, so it judges the answer against the decision;
- the item's kept task, when the decision changes it: overwrite `.git/herdr-flow/<slug>.task.md` in the item's repo, so
  a reviewer launched later gets the new text. One already running still has the old text: tell it what changed;
- the task file of every later item this session, so the next reviewer doesn't raise it again.

A finding against a rule that was since replaced is declined on its thread with that reason. Don't have the worker
satisfy it.

Neither is yours to settle. Don't agree an approach with a worker, choose between designs, or cut the item's scope:
ask the user and pass their answer down. A worker asking how something should be done gets the user's answer, not
yours; which approach to take is the worker's to pick.

A decision covers a later finding only when it is the same question. When you apply one by analogy, say so in your
report to the user.

When a worker departs from what the task or the user decided on its own, tell it to stop and leave the branch as it
is, and ask where the change came from: the exact message, with sender and time, or its own inference. The user may
have typed it into the worker's terminal, so don't have it undone before the user rules. If it has to go, the worker
reverts it with new commits.

### More than one item

Each item has its own slug, worktree, space and agents, so items can run side by side in one loop. One
`hc wait --children any` covers every item's worker, reviewer and watcher. When it returns, find the item from the
sender (`<slug>`, `<slug>-rv` or `<slug>-w`, as in `<hc from="t12 <slug>-rv">`), or from the `terminal` address in
`flow list` when it is a state change or exit rather than a report. If that child has stopped, blocked or errored, act
on it first: a worker follows the `blocked` row, and a reviewer follows Reviewer terminal errors. Then run
`flow status <slug> --repo <path>` for it, act on the verdict, then wait again. Keep the other items moving while one
waits on the user.

Before you start an item, check what is running (`flow list --repo <path>` for each repo you use). Queue it when:

- the parallel limit is reached;
- it is likely to touch the same files as a running item in the same repo. It starts once that one has merged, so it
  branches from the new base and doesn't cost a conflict round.

You own the queue: when an item is merged or abandoned, clean it up and start the next one that can run.

### Picking up running items

After a restart, or when you take over from another orchestrator, run `flow list --repo <path>` for each repo and
`flow status <slug> --repo <path>` for each item, and `flow sync --repo <path>` once (step 5): merges done while
nobody watched leave the base branch's checkout behind. The agents still report to the address that launched them, so
tell each live one (`hc get <slug>`, `hc get <slug>-rv`) yours. Replace `<user-id>` with the current command
center or other specified user terminal ID, or your own `$HC_TERMINAL_ID` by default:

```sh
hc send <slug> "Report to the new orchestrator at $HC_TERMINAL_ID. Your user terminal is <user-id>. Tell me if waiting on the user; if the user terminal changed, resend unanswered requests you sent to the old one, but leave hc-inbox requests as they are."
hc send <slug>-rv "The orchestrator is now $HC_TERMINAL_ID: send your reports here."
```

Then continue the loop. Agents you took over are still the old orchestrator's children, and `hc get <slug>` shows its
address as `parent`. Wait on them with `hc wait <old address> --children any`, which works after it has exited too. A
message to you ends that wait as well. While you also have agents of your own, take turns between it and the plain
`hc wait --children any`, one per tool call, each with `--timeout 60`. When the wait on the old address returns at
once with an empty `children`, none of its agents is working: rely on their messages and drop that wait until you
send one of them something.

### When to stop and ask the user

- A worker or reviewer is `blocked`, has exited, or is in `error` again after one "Continue.".
- The same problem comes back after two fix rounds, or there have been 4 review rounds without a pass. Report what
  keeps coming back and where: whether the approach has to change is the user's to decide, not yours.
- The worker and reviewer disagree on something about scope or design. Don't settle it between them: ask the user.
- Anything would need a force-push to the base, closing the PR, or changing branch protection or CI settings.

## 5. Merge

```sh
flow merge <slug> --user-approved
```

Run this only after the user has said to merge this PR, or when the policy is "when ready" and they said so. Without
`--user-approved` it refuses: a verdict of `ready` says the PR is mergeable, not that the user wants it merged. When
they approve a ready PR, say which one it is in one line and merge at once rather than asking again.

It re-checks the status and merges only when it is `ready`, with `gh pr merge --squash --match-head-commit <head>`.
A push after that check makes it fail instead of merging unseen commits. GitHub's default squash title and body
are used, so when the design changed after the PR was opened, first have the worker make the PR's title and body
describe what ships: the history on the base can't be corrected later. If the merge fails, run
`flow status <slug> --repo <path>` and continue the loop.

### Keeping the base branch current

The checkout that has the base branch doesn't move when GitHub squash merges a PR: it falls behind the branch the
workers merge into. So a successful `flow merge` also fetches `<remote>/<base>` and fast-forwards that checkout; its
output has the result in `base`. Run the same step on its own when the base moves without you merging into it (a PR
merged somewhere else, a push by someone else), and when you start or take over a session:

```sh
flow sync [--base <base>] [--repo <path>]
```

Without `--base` it takes the repo's default branch: the one workers merge into, unless the user named another base
for their items, and then you pass that. It moves a worktree only when that worktree has `<base>` checked out, with no
uncommitted changes and no commits of its own. Everything else goes to `skipped`: `already up to date` is the normal
case and needs nothing, while a checkout with changes or commits of its own, or a fetch that failed, does need the
user. Then carry on: don't stash, reset or force anything to make that checkout move. A worktree that holds a flow
item is skipped too, so a base something else is stacked on never moves under a running worker. A sync that cannot
run at all is reported in `base.error` of the merge's output, never as a failed merge.

## 6. Clean up

```sh
flow cleanup <slug>              # the PR is merged
flow cleanup <slug> --abandon    # the user chose to drop it (PR closed, or none opened)
```

In order, it:

1. Ends and removes the item's hc terminals (by the `flow.item` label).
2. Closes its Herdr space if it is still open, and ends and removes any other terminals in it.
3. Runs `mbx clean` for a cargo worktree.
4. Runs `git worktree remove`.
5. Runs `git branch -D <branch>`.
6. Deletes the remote branch when it still exists and points at the PR's head.
7. Deletes the state file, the kept task and the worker's `<slug>.user-terminal.md`.

It stops without removing anything when:

- the PR is still open, or closed without `--abandon`;
- another live terminal is still in the worktree;
- the worktree has uncommitted or untracked files;
- the local branch has commits the PR never had.

Show the user that reason. Pass `--force` only when they say to. `cleaned: true` means every step worked; otherwise
read the step that has an `error`. Kill the watcher you started (`hc kill <slug>-w`) if it's still running.

When the failed step is `look up <remote>/<branch>`, git couldn't reach the remote and the branch may still be there.
The state file is gone by then, so check with `gh api repos/<owner>/<repo>/git/ref/heads/<branch>` instead of running
cleanup again: a 404 means the branch is gone. Report one that is still there as left over.

Before you report, compare the merged diff with the task's limits. End by telling the user: PR URL, merged commit,
review rounds, what was fixed along the way, what was verified and what wasn't (e.g. "tests pass; the UI was never rendered"),
and anything left over (a kept remote branch, a step that failed, a file nothing uses any more, a workaround still in
force).
