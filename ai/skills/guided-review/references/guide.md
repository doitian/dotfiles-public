# The guided review

A guide is what the person you review for reads in place of the diff. It exists to spend their attention well: a
few decisions, each with what is at stake and what was already tried, and everything else marked as safe to skip.
It is not a report of the review.

Write it as `guide.md` in your notes folder, in plain Markdown, so the content is complete in a file whatever shows
it later: a page, a terminal, or you going through it with them in the conversation. The change's author doesn't
see it.

The sections, in this order. Leave one out only where it says so.

### 1. Header

The change's title and link (for local changes, the branch and its base), author, reviewed commit, the risk
assessment's level with its link (or "none posted"), your own likelihood and impact, and how long reading this
should take.

### 2. What I need from you

One line per decision, each a question that has an answer: "Is a 30 second stale read acceptable on the billing
page?", not "Caching concerns". Three is a good number and seven is too many: merge what belongs together, and move
what doesn't matter enough to section 6.

### 3. The change in one minute

Three to five bullets: what it does, how, and what it touches that matters. Use a diagram when the shape of the
change is the point, such as a data flow, a sequence between services or a state machine. Write it as Mermaid in a
fenced block.

### 4. The decisions

One block per attention item, highest likelihood times impact first, each with these parts:

- **The question**, as in section 2, with the item's id (`A1`).
- **Why it is yours**: a judgment call, unproven, needs access you don't have, or not reviewed.
- **What is at stake**: what goes wrong, for whom, how likely and how bad, in plain words. Give the scale that
  matters (every tenant, one admin page, a nightly job).
- **What I tried**: every attempt to settle it and what each one showed. For an unproven item, say why the proof
  failed: the environment it needed, the data you didn't have, the tool that couldn't reach it. Point to the files
  in `evidence/`.
- **What would settle it**: the cheapest check that would, and who can run it.
- **Where to look**: one to three links to the exact lines at the reviewed commit, each with a few words on what to
  notice there.
- **My lean**: what you would decide and why, marked as your opinion.
- **Your options**: two to four, such as approve as it is, approve with a follow-up ticket, ask for a named change.

### 5. Verified, so you can skip it

One line per unit or claim you settled: what you checked and how ("reverted the guard, the new test failed"). This
is what lets them not read those files. Give the risk assessment's checklist items their own lines.

### 6. Left open, low stakes

What you left unproven because little depends on it, one line each. Leave the section out when it is empty.

### 7. Not covered

Sources you couldn't read, parts you couldn't review, anything outside this machine. Leave it out when it is empty.

### 8. The units

A table: id, what it does, likelihood, impact, state, and how it was settled.

### Code is the last resort

Explain in prose, numbers, tables and diagrams, and link to lines instead of quoting them. Show code only when the
exact tokens are the point and nothing shorter carries it, and then at most about ten lines, cut down to the part
that matters. A line link is
`https://<host>/<owner>/<repo>/blob/<commit>/<path>#L<from>-L<to>`, with the reviewed commit and never a branch
name, so it still points at the same lines after the next push. For a change that isn't pushed, give
`<path>:<line>`.

### As a page

Make the report with the tool your own agent has for showing a document, and with no other agent's:

- **Claude**: an artifact, private to the user.
- **Another agent with a tool of its own for this**, such as its own artifacts, a canvas or a preview pane: that
  tool. If it takes Markdown, give it `guide.md` as it is.
- **An agent with no such tool**: write `guide.html` beside `guide.md`, as one file with its styles inline and
  nothing loaded from the network. Open it for them (`open <path>` on macOS, `xdg-open <path>` on Linux) and give
  the path.

Use only tools your agent lists. A tool this skill names and you don't have is not a reason to skip the report: the
HTML file always works.

Whatever shows it, lay the guide out like this. The content stays what `guide.md` says: add no finding and no
opinion while laying it out.

- **Above everything else**: the change, the risk level, and the list from "What I need from you" as links to their
  blocks. Someone who reads only the first screen knows what is asked of them and how long it takes.
- **A likelihood by impact grid**, three by three, with each decision and each unit placed in its cell. It is the
  one picture that shows where the risk sits.
- **The decisions next, in order**, each as its own block with the question as its heading. Keep "What I tried"
  folded and the rest open.
- **"Verified, so you can skip it"** after the decisions, visibly calmer than they are.
- Render the Mermaid diagrams where your tool can. In a plain HTML file, draw each as inline SVG or keep its source
  in a `<pre>` block. Keep every link to the code.
- The last line says which agent wrote it, which model, and for which commit.
