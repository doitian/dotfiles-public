---
id: ca-depend-on-what-you-use
source: "Clean Architecture (Robert C. Martin): Interface Segregation and Common Reuse principles"
area: maintainability
signals: ["whole context, config or service object passed where one field is used", "new import of a large module for one helper", "widened parameter type", "utility module growing unrelated exports", "test needs many mocks to call one function"]
tags: [interfaces, parameters, coupling, mocks, god-object]
---

**Idea.** Code should not depend on things it doesn't use. A function that takes the whole world can be broken by any
part of it and can only be tested by building the whole world. The same holds for packages: importing one helper from
a module drags in all of its reasons to change.

**In a diff.** A function signature that takes a request context, a full user record or a service container to read
one value. A test that sets up ten mocks. A new dependency between packages for a three-line helper.

**Ask.** What is the least this function needs to do its job? What would its test look like if it took only that?

**Prove it.** Count what the function reads from each wide parameter. Look at what the new or changed tests had to
mock: every mock nothing asserts on is a dependency the code doesn't need.

**Let it go when.** The wide object is the framework's standard handler signature at the outermost layer, and it is
unpacked right there.
