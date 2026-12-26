# Learning from reviews

Each review should make the next one cheaper and better aimed. What is learned is kept as small files in two
stores: `~/.config/guided-review/compound/<project>/` for the project under review, where `<project>` is the folder
name of its main clone unless you were told another, and `~/.config/guided-review/compound/_shared/` for what holds
in any project.

A store is searched before a review, added to after it, and corrected when the decisions of the person you review
for come in. Keep it small. Ten learnings that are read beat a hundred that are skipped.

Whoever reviews does **Search** and **Capture**. Whoever hears how the review's calls held up (the person's own
decisions, the author's answer) does **Close-out**. In a review done with the user in the session, that is all you.

## What a learning is

One lesson in one file, at `<store>/<kind>/<slug>.md`:

| Kind | What it holds | Who writes it |
|---|---|---|
| `calibration` | What this person wants brought to them, and what they want decided without them | Close-out |
| `recipe` | How to check something in this project that took effort to find out: the command, the setup, the trap | Capture |
| `invariant` | A fact about the project that settles a whole class of concern, and where the code guarantees it | Capture |
| `pattern` | A kind of defect that got through here, or keeps coming back, and how to spot it in a diff | either |
| `process` | How the review's own steps should work better | either |

```markdown
---
title: <the lesson as one sentence>
kind: recipe
date: 2026-01-31
last_confirmed: 2026-01-31
applies_when: ["<what in a diff or a PR makes this relevant>"]
paths: ["<path fragment or glob it applies under; leave empty for the whole project>"]
tags: [lowercase-and-hyphenated]
source: ["<PR URL>, round 1"]
confidence: verified | told-by-user | inferred
---

**Lesson.** <one paragraph>

**Why.** <what happened that taught it: the wrong belief, the wasted check, the user's decision>

**How to apply.** <what to do next time, concretely: the command, the question, the place to look>
```

Optional frontmatter: `retire_when` (the change that would make it untrue, and how to check for it), and
`status: stale` with `stale_reason` and `stale_date`.

Quote a frontmatter value that contains `: ` or ` #`, or starts with a YAML indicator such as `[`, `*`, `&`, `!`
or `` ` ``. Keep a learning under forty lines. Cite a PR by URL, and code by path and function name instead of a line
number.

## Search

Do this before reviewing, in both stores.

1. Take keywords from the change: the folders and modules it touches, the technology (a queue, a migration, a
   GraphQL schema), the kind of change (a rename, a new endpoint, a backfill). Add what you are about to do: run the
   tests, read CI, check a rebase.
2. Filter on frontmatter before reading anything. Run several of these at once, case-insensitive:
   ```sh
   grep -rliE '^(title|tags|applies_when|paths):.*(<keyword>|<keyword>)' <store>
   ```
3. More than about twenty-five hits: narrow the keywords. Fewer than three: search the whole text.
4. Read the frontmatter of the hits, and read in full only the ones that apply.
5. Scan the `title` and `applies_when` of every `calibration` and `process` learning, whatever the keywords: they apply
   by situation, which a search on the diff misses.
   ```sh
   grep -rE '^(title|applies_when):' <store>/calibration <store>/process
   ```
   Read in full those that fit this review now. Note in `notes.md` those that fit a later step, such as writing the
   guide or drafting the decision, and read them at that step.

Then use what you found as a lead:

- **Check it still holds** before relying on it. Code moves, and so do people's preferences.
- **It held**: set `last_confirmed` to today.
- **It no longer holds**: don't delete it. Set `status: stale` with the reason and the date, and say so in your
  result. A stale learning is still shown to later reviews, labeled.
- A learning marked `inferred` weighs less than one marked `verified` or `told-by-user`.

## Capture

Do this when the review's result is written.

**The bar.** Write a learning only when both hold:

1. This review corrected a belief, or cost real investigation, in a way a careful reviewer starting from the repo
   and this skill would run into again.
2. The lesson isn't already in the repo's code, tests, rules or docs, or in a store.

The test: without this file, would the next review repeat the mistake or redo the work? If not, write nothing. A
long review or a large diff is no reason by itself. These never qualify: a summary of the review, the findings
themselves (they live on the PR), and anything the repo's own rules already say.

**Where it goes.**

- A lesson that would hold the repo's authors better than it holds reviewers belongs in the repo: a test, a lint
  rule, a line in its rules. A review doesn't change the repo, so propose it as a suggestion, and keep a learning
  with `retire_when` naming that change until it exists.
- The project store by default. `_shared` only when the lesson is true whatever the project: about reviewing, about
  a tool, about a kind of defect. Nothing in `_shared` names a project, a person or its code, its `source`
  included: say there what kind of review taught it, without the PR's URL.

**Writing it.**

1. Search for the same lesson first. If one exists, update that file: add the source, set `last_confirmed`, fix
   what changed. Two files with one lesson drift apart.
2. One lesson per file. A review that taught three things writes three files.
3. Check every claim about code against the tree before you write it, and say where the code guarantees it.
4. No secrets, credentials, customer data or long code. A learning is read by every later review.
5. Name the file after the lesson, in lowercase with hyphens, without a date.
6. List every path you wrote or changed in your result, so the person can veto it. Nobody reviews these files
   otherwise.

## Close-out

A review only knows its own opinion. What makes the stores worth having is how its calls held up, so close a review
out once that is known: when the person has decided, when the author has answered a change request, when the change
comes back for another round.

Collect what happened:

- **Their decision on each attention item**: what they said, and what they did on the PR.
- **The author's answer to a change request**: what they fixed, what they disputed, and who turned out right.
- **What they raised that the review didn't.**
- **Later trouble on an approved change**: a revert, a hotfix or an incident that names it.

Turn each signal into at most one learning, in this file's format and past its bar:

| Signal | Learning |
|---|---|
| They settled an item at a glance, or say it didn't need them | `calibration`: decide this kind yourself, under these conditions |
| They say an item should have blocked, or should have reached them and didn't | `calibration`: the opposite |
| The author showed a blocking item was wrong | `invariant` or `recipe`: what would have shown that beforehand |
| They found something the review missed | `pattern`: the signal in the diff that should have raised it |
| An approved change caused trouble | `pattern`, and if a step of the review should change, `process` |
| An unproven item turned out to be checkable | `recipe`: how |

Write a calibration as conditions, not as a single case: "a rename with no behavior change in generated clients"
and never "PR 1234 was fine". When a signal is unclear, ask one question, such as which of these items didn't need
them. Mark what they tell you `told-by-user`, and what you concluded from their actions `inferred`. Then tell them
which learnings were written or changed, by path. They can delete any of them.
