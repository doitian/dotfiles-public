---
id: ca-open-closed
source: "Clean Architecture (Robert C. Martin): Open-Closed Principle"
area: architecture
signals: ["new case added to several switch or if-chains on the same type", "same enum checked in many files", "edit to a stable core file to support one new variant"]
tags: [extension-points, switch-on-type, enum, shotgun-surgery]
---

**Idea.** Adding a variant should mean adding code, not editing every place that already knows the variants. When one
concept is switched on in many places, each new case is a hunt, and the place that gets missed is the bug.

**In a diff.** The PR adds a value and touches a list of files that each branch on it. Or it adds the value and
touches fewer files than the last PR that added one.

**Ask.** How many places must know about a new variant, and what tells the next author they found them all?

**Prove it.** Grep for the neighbouring enum value or type name and compare the hit list with the files in the diff:
every hit the PR skipped is a question. Check whether an exhaustiveness check (a typed switch with no default, a lint
rule) would have failed.

**Let it go when.** There are two or three variants and no sign of more. A registry or plugin layer for that costs
more than the switch.
