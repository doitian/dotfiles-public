---
id: ca-details-at-the-edge
source: "Clean Architecture (Robert C. Martin): the database, the web and frameworks are details; crossing boundaries"
area: architecture
signals: ["ORM document or row returned from an API resolver", "request or response object passed into a service", "SQL or query-builder call in a business rule", "framework decorator or base class on a domain type", "API shape mirrors a table"]
tags: [boundaries, dto, orm-leak, framework-coupling]
---

**Idea.** Storage, delivery and frameworks are replaceable mechanisms. What crosses a boundary is plain data in the
shape the inner side wants, not a database row, a request object or a framework type. Otherwise the storage schema
silently becomes the API, and every schema change is a contract change.

**In a diff.** A persistence object handed straight to a serializer or a client. A service taking the HTTP context as
a parameter. A field added to a model that now appears in an API response nobody decided to change.

**Ask.** Did the PR mean to change what callers see, or did a storage change leak out? Which fields became visible
that were not before?

**Prove it.** Diff the public schema or the serialized output before and after (many projects can print it). Grep for
the model's fields in response types. Call the endpoint locally and compare the payload with the base commit's.

**Let it go when.** The layer is a thin admin or internal tool built as CRUD over the table on purpose, and the PR
keeps to that.
