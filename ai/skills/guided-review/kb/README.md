# Review knowledge base

Design ideas from books the user trusts, cut into cards a reviewer can search by what it sees in a diff. Each card is
one idea, written in this skill's own words and credited to its source.

The cards are a second pass, not the method. Review with your own judgment first. Then search here, to catch what
you missed and to find the name for what you saw. A card is a prompt to go and check something: it is never a finding
by itself, and a concern is no weaker for having no card. Skip a card's advice when its own "Let it go when" applies.

## Search

Search with the signals from the diff, not with book vocabulary: "retry", "cache", "enum", "loop", "migration".

```sh
grep -rliE '^(signals|tags|area):.*(<signal>|<signal>)' <this folder> ~/.config/guided-review/kb 2>/dev/null
```

Read only the cards that match, and use at most a handful in one review. `area` is one of `architecture`, `data`,
`performance`, `reliability`, `security`, `maintainability`, `simplicity`.

`~/.config/guided-review/kb` holds the user's own cards when it exists: their notes and highlights, other books, a
team's design rules. They are in the same format, and they come first when a card there disagrees with one here.

## A card

```markdown
---
id: <folder prefix>-<idea>
source: "<book and author>: <the part it comes from, by topic>"
area: architecture
signals: ["<something visible in a diff or a PR>", "..."]
tags: [lowercase-and-hyphenated]
---

**Idea.** The principle in a few sentences.

**In a diff.** What it looks like when a change runs into it.

**Ask.** The question to put to the change.

**Prove it.** How to check with a command or a test instead of an opinion.

**Let it go when.** The conditions under which raising it would be noise.
```

Keep `signals` and `tags` each on one line, so the search above finds them. Write a card in your own words and keep
it short: summarize the idea and name where it comes from, and don't copy the book's text.

## What is here

- `clean-architecture/`: *Clean Architecture* by Robert C. Martin. Dependency direction, the SOLID principles as
  they show up in a diff, component coupling, what a boundary costs, where business rules live, testability.
- `data-intensive/`: *Designing Data-Intensive Applications*, 2nd edition, by Martin Kleppmann and Chris Riccomini.
  Partial failure, load and tail latency, data models and indexes, schema evolution, replication lag, isolation
  anomalies, atomicity, dual writes, idempotence, clocks and locks, sharding, batch jobs, streams, personal data.
