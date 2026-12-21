# agy reviewer setup

agy has no flag that removes tools, and it asks before `hc` and `git` unless an allow rule covers them. So before you
start it, write `agy.json` in the brief's folder, with `<repo>` the repo root:

```json
{
  "trustedWorkspaces": ["<repo>"],
  "permissions": { "allow": ["command(hc)", "command(git)"], "deny": ["write_file(<repo>)"] }
}
```

The deny rule keeps the reviewer from writing the repo; it can still write `findings.json` in the brief's folder. The
trusted entry stops agy from holding the first message behind its folder-trust prompt. The settings last for this
session only: the user's own agy settings are not changed.

In the table's command, `<dir>` is the brief's folder. Give `<m>` as a model from `agy models` minus its effort suffix
(`gemini-4-neon`, not `gemini-4-neon-high`): the effort goes in `--effort`. The message must follow `-i`, since agy
refuses a prompt given as a bare argument.
