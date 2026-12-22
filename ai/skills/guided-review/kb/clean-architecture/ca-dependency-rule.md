---
id: ca-dependency-rule
source: "Clean Architecture (Robert C. Martin): the Dependency Rule, Dependency Inversion"
area: architecture
signals: ["business rule imports a framework, ORM, HTTP or SDK type", "inner layer names an outer layer's class", "service constructs a concrete client it could be handed", "new import from a feature folder into shared code"]
tags: [layering, dependency-direction, dependency-inversion, imports]
---

**Idea.** Source dependencies point toward the code that states policy, and away from the code that does I/O. The
parts that change for technical reasons depend on the parts that change for business reasons, never the reverse. Where
control has to flow outward, an interface owned by the inner side turns the dependency around.

**In a diff.** A new import that crosses layers in the wrong direction. A rule that can no longer be read without
knowing the database, the queue or the web framework. A core module that now knows the name of one of its callers.

**Ask.** If the database, the transport or the vendor changed, which of these files would have to change? Should this
one be on that list?

**Prove it.** List the imports the PR adds (`git diff` filtered to import lines) and place each on the codebase's own
layer map. Try to unit-test the changed rule without starting the framework or a database: needing them is the
evidence.

**Let it go when.** The codebase has no such layering and the PR follows what is there. One PR is not the place to
introduce it: raise it as a judgment item at most.
