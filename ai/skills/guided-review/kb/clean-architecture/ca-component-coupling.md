---
id: ca-component-coupling
source: "Clean Architecture (Robert C. Martin): component principles (acyclic and stable dependencies, common closure)"
area: architecture
signals: ["new import between packages or top-level modules", "import cycle", "one change edits many packages", "stable shared package now depends on a feature package", "lazy import or require inside a function"]
tags: [packages, cycles, modules, monorepo, build]
---

**Idea.** Components should form a graph without cycles, with dependencies pointing toward the parts that change
least. Things that change together belong together. A cycle means the parts can no longer be built, tested or reasoned
about apart, and a shared package that depends on a feature is rebuilt and retested by every feature's change.

**In a diff.** A package edge that did not exist before. An import moved inside a function, or a type-only import, to
get around a cycle. One small feature that edits five packages.

**Ask.** Is this edge new? Does it point from something widely used to something that changes often? Why did one
requirement need changes in this many places?

**Prove it.** Run the repo's dependency or boundary check if it has one. Otherwise list package-to-package imports
before and after and diff the lists. Build or typecheck only the lower package: it should still pass alone.

**Let it go when.** The repo is one deployable with folders rather than components, and nothing is built or released
separately.
