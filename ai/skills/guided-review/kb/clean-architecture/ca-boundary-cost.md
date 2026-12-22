---
id: ca-boundary-cost
source: "Clean Architecture (Robert C. Martin): boundaries, partial boundaries, and what they cost"
area: simplicity
signals: ["new interface with one implementation", "new abstraction layer, factory or adapter", "generic config or plugin hook with one user", "option nobody passes", "wrapper that only forwards calls"]
tags: [abstraction, yagni, over-engineering, indirection]
---

**Idea.** A boundary costs something every day: more files to read, more indirection to debug, an interface to keep in
step. It pays only where the two sides really change separately. Drawing it too early is as much a mistake as too
late, and there are cheaper halfway forms than a full one.

**In a diff.** An interface, factory or strategy with exactly one implementation and no test double that needs it. A
new layer whose methods forward one to one. Options and hooks for cases the ticket doesn't mention.

**Ask.** What second implementation is this for, and who asked for it? What would the PR look like with this layer
deleted?

**Prove it.** Inline it in the worktree and run the tests: if they pass with fewer lines and nothing was lost, that is
the finding. Check the ticket and design for the case the abstraction serves.

**Let it go when.** The second implementation is in the design or the next ticket, or the boundary isolates a vendor
or a hard-to-test dependency.
