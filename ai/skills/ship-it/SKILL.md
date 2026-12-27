---
name: ship-it
description: Wrap up the current task — commit, push, ship through a PR or straight to the default branch, close out the source task, reply to the requester, and clean up
argument-hint: "[ff | pr]"
disable-model-invocation: true
---
# Ship it

Finish the current task end to end. Work through the steps in order and skip
any that don't apply. Stop and report if a step fails rather than pressing on.

## Modes

- `ff`: skip the PR and fast-forward the default branch.
- `pr`: always use a feature branch and a PR.
- No argument: push the current branch; open a PR only if the user asked.

## 1. Commit and push

- Review `git status` and the diff. Commit only the task's changes; leave
  unrelated work in the tree untouched and mention it.
- Commit using the **git-commit** skill, or **split-commit** if the changes
  span several concerns.
- If a PR is wanted and you are on the default branch, branch first.
- Push the branch, with `-u` if it has no upstream. For `ff`, go to step 2.

## 2. Ship

### `ff`

Never force-push the default branch or bypass its protection.

1. Fetch, and rebase onto the remote default branch if it has moved. Stop if
   `origin/<default>..HEAD` includes commits from outside the task.
2. `git push origin HEAD:<default>`, then fast-forward the local default
   branch.
3. If the work was on a feature branch, switch off it and delete it locally
   and on the remote, once all its commits are on the default branch.

### PR

Create it with the **create-pr** skill, or update the branch's open PR.
Link the source task (issue, ticket, thread) in the body only if everyone
who can see the PR can also see the source task, or the user explicitly
approves sharing the link. If visibility is uncertain, omit the link and
report the omission. Never copy private source details into a more widely
visible PR.

## 3. Close the source task

If the task came from an external system — GitHub issue, Jira, Notion, Google
Tasks, etc. — mark it done there. Where the system supports comments, link
the commit or PR only if everyone who can see the task can also see the
commit or PR, or the user explicitly approves sharing the link. If visibility
is uncertain, omit the link and report the omission.

Don't close it if the PR still needs review and the system tracks review
separately (e.g. move to "In Review" instead).

## 4. Reply to the requester

If someone other than the user requested the work (a Slack thread, email,
issue comment), reply in the same place: what changed, the commit/PR link,
and anything they need to do. Keep it brief. Show the draft to the user
before sending unless they already approved sending.

## 5. Clean up

Revert everything done only to get the task done:

- Temporary files, scripts, logs, and scratch output.
- Debug code, stray `console.log`/prints, and commented-out experiments.
- Configuration or environment changes (env vars, local config overrides,
  feature flags, installed tools) made for the task.
- Background processes, dev servers, containers, and worktrees you started.
- Merged or abandoned local branches created for the task.

Look before deleting; leave anything you didn't create.

## Done when

Report a short summary: commit(s), PR URL, task status, reply sent, and what
was cleaned up — plus anything skipped and why.
