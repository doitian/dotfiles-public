---
id: ddia-data-model-fit
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on data models"
area: data
signals: ["new collection, table or embedded document", "field copied from another record", "array field that can grow without bound", "new reference between records", "denormalized counter or cached name"]
tags: [schema, denormalization, embedding, references, unbounded-array]
---

**Idea.** A data model makes some questions cheap and others expensive. Embedding gives locality and loses the ability
to query or update the part alone. Copying a value saves a join and creates a second place to keep true. The choice
should follow how the data is read and written, and every copy needs an owner who updates it.

**In a diff.** A value duplicated into another record with nothing that updates the copy when the original changes. An
embedded list with no bound. A model shaped for the first screen that uses it.

**Ask.** When the original changes, what updates this copy, and what do readers see in between? How large can this
embedded list get for the biggest customer?

**Prove it.** Find every write to the original field and check each one touches the copy. Change the original locally
and read the copy.

**Let it go when.** The copy is a deliberate snapshot (the price at the time of the order) and is named and documented
as one.
