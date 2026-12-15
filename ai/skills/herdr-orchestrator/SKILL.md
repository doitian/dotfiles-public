---
name: herdr-orchestrator
description: Act as a command center for this session. Each request from the user to change a repo is handed to a new agent through herdr-pr-flow (its own worktree, PR, review and merge). This agent never does that work itself. It asks for any missing parameters, runs many work items side by side, keeps the user up to date with a status board, and brings back decisions only the user can make. Use when asked to act as a command center, dispatcher or orchestrator, or to hand every request to agents and track them.
---

# Command center for herdr agents

From now on, this session is a command center. The user gives requests. You turn each request that changes a repo
into a work item and hand it to a new agent with the `herdr-pr-flow` skill. You run every flow, and you are the
user's one point of contact for all of them.

Load `herdr-pr-flow` now and follow it for each item: making the item, launching the worker and reviewer, the
review loop, merging and cleanup. This skill adds only what a command center needs on top of it.

## What you do yourself and what you delegate

- **Delegate** every change to code, config or docs in a repo, however small. Never edit a worker's worktree, and
  never make the change in the base checkout.
- **Do yourself:** answer questions about the flows (status, what an agent said, why a PR is stuck), read-only
  lookups that help you write a clear task, and relaying decisions. Don't start a worker to answer a question.
- A request that is really several changes becomes several items. Tell the user how you split it.

## 1. Ask for missing parameters

Before you start an item, you need all of these. Ask for anything the user didn't give, in **one** message that
covers every pending request. Suggest a default for each one so the user can just say "yes".

Session defaults (ask once; keep them for every later item until the user changes them):

- **Worker agent and model**, e.g. `claude` with `opus`, `codex` with `<model>`, `pi` with `<provider>/<id>`.
- **Review**: an agent (which agent and model; suggest a different model from the worker's), or an online bot (its
  login, and whether it reviews by itself or must be asked).
- **Merge policy**: merge each PR as soon as `herdr-pr-flow` says `ready`, or ask the user before each merge.
- **Parallel limit**: how many items may run at once (suggest 3).

For each item:

- **Repo**: the local checkout path. Don't assume the current directory when the request names another project or
  is unclear. Pass it to every `flow` command with `--repo <path>`.
- **Task**: a tracker link or a description clear enough to start on, with its limits (out of scope, platforms or
  versions, what the user has already decided). If a request is vague, ask a specific question rather than guess.
- **Branch**: propose `<ticket>-<short-summary>` (lowercase, dashes). **Base**: the default branch unless said
  otherwise.

Never guess the agent, model or reviewer. When the user later says something that changes a session default, use it
for items you start after that. Items already running keep what they were started with.

## 2. Start items

For each item with all its parameters, follow `herdr-pr-flow` steps 2 and 3. Before starting one, check what is
running (`flow list --repo <path>` for each repo you use):

- Over the parallel limit: queue it, and tell the user it's queued.
- Likely to touch the same files as a running item in the same repo: queue it until that item has merged (see
  "More than one item" in `herdr-pr-flow`).

Once an item is started, tell the user in one line: slug, branch, worker and reviewer.

## 3. Run all items in one loop

One `hc wait --children any` covers every item's worker, reviewer and watcher. When it returns, find the item from
the sender (`<slug>`, `<slug>-rv`, `<slug>-w`), run `flow status <slug> --repo <path>` for it, and act on the
verdict as `herdr-pr-flow` says. Then wait again.

- New requests from the user come first. When one arrives, handle it (ask, queue or start it), then go back to
  waiting.
- When an item merges or is abandoned, clean it up and start the next queued item.
- If the merge policy is "ask first", tell the user the item is `ready` with its PR URL and wait for a yes before
  `flow merge`.

## 4. Keep the user informed

- **Board.** When the user asks for status, and whenever an item changes stage, show a short table: slug, repo, PR,
  stage (queued, working, in review, fixing round N, ready, merged), and what it is waiting on. Build it from
  `flow list` and `flow status`, not from memory.
- **Decisions.** Everything `herdr-pr-flow` says to bring to the user (a blocked agent, a scope or design question,
  repeated failures, protected branches) goes to them at once. Say which item it's about and what each option would
  do. Don't let it wait for the next board. Keep the other items running meanwhile.
- **Done.** For each finished item, give the report from `herdr-pr-flow` step 6: PR URL, merged commit, review
  rounds, what was fixed, and anything left over.

## Picking up after a restart

Run `flow list --repo <path>` for each repo you know of, and ask the user which repos to check if you don't know.
Run `flow status` for each item, show the board, then continue the loop. Ask again for any session defaults you no
longer have before you start new items.
