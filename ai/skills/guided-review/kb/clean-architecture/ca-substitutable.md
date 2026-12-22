---
id: ca-substitutable
source: "Clean Architecture (Robert C. Martin): Liskov Substitution Principle"
area: architecture
signals: ["instanceof or type check before calling an interface method", "implementation throws not-supported", "override that ignores or narrows the base behavior", "second provider added behind an existing interface", "if (provider === ...) around a generic call"]
tags: [interfaces, polymorphism, providers, contracts]
---

**Idea.** Anything used through an interface must keep that interface's promises: what it accepts, what it returns,
what it throws, what it leaves behind. Callers that need to know which implementation they hold are no longer using an
interface, and the special cases spread.

**In a diff.** A new implementation of an existing interface, with a check for it at a call site. A method that
returns null or throws where the others return a value. Different error types, units, ordering or idempotence between
implementations.

**Ask.** What does every caller assume about this interface, and does the new implementation hold all of it: empty
results, errors, ordering, repeat calls?

**Prove it.** Run the existing implementation's contract tests against the new one. If there are none, write one call
sequence a caller really makes and run it against both.

**Let it go when.** The interface is one-method glue with a single caller that owns both sides.
