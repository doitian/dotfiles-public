---
id: ca-single-actor
source: "Clean Architecture (Robert C. Martin): Single Responsibility Principle"
area: maintainability
signals: ["one function or class changed for two unrelated reasons", "shared helper gains a flag for one caller", "boolean parameter selects between behaviors", "copy of a rule edited in one place only"]
tags: [cohesion, shared-code, flags, coupling]
---

**Idea.** A module should answer to one group of people who ask for changes to it. When two actors share one piece of
code, a change one of them asked for breaks the other without anyone noticing, because the code looks reused rather
than coupled.

**In a diff.** A shared function gets a new parameter or branch that only one caller uses. A change made for feature A
sits in code feature B also runs. The same rule exists twice and the PR updates one copy.

**Ask.** Who else calls this, and did they ask for this change? If the two callers' needs drift apart next month, does
this code split cleanly?

**Prove it.** Find every caller of the changed function, including by string name. Run the other callers' tests. Add a
test for the other caller's path with the new default and see whether its behavior moved.

**Let it go when.** The two callers really are the same requirement, and a split would create two copies of one rule.
