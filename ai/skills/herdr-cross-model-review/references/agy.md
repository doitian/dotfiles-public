# agy reviewer setup

agy attaches to a shared local server unless `--no-server` is passed, and that shared server ignores session-only
`--settings` and `--dangerously-skip-permissions`. Auto mode also restricts file and sandboxed terminal access to
workspace roots, and org permission ceilings can strip wildcard grants. Before starting `agy`, write `agy.json` in the
brief's folder `<dir>`, with `<repo>` the repo root:

```json
{
  "trustedWorkspaces": ["<repo>", "<dir>"],
  "artifactReviewPolicy": "always-proceed",
  "allowNonWorkspaceAccess": true,
  "toolPermission": "always-proceed",
  "permissions": {
    "allow": [
      "command(hc)", "command(git)", "command(rg)", "command(fd)", "command(find)",
      "command(grep)", "command(jq)", "command(cat)", "command(head)", "command(tail)",
      "command(sed)", "command(awk)", "command(wc)", "command(diff)", "command(ls)",
      "read_file(<repo>)", "read_file(<dir>)", "write_file(<dir>)"
    ],
    "deny": ["write_file(<repo>)"]
  }
}
```

If `<repo>` is a linked git worktree, also pass `--add-dir <git-common-dir>` (`git rev-parse --path-format=absolute --git-common-dir`)
and include `<git-common-dir>` in `trustedWorkspaces`, `read_file(...)` and `deny`'s `write_file(...)` so `git diff`
works inside the sandbox without allowing writes.

The deny rule keeps the reviewer from writing the repo while `--add-dir <dir>` and `write_file(<dir>)` let it read
`brief.md` and write `findings.json` without prompting. The settings last for this session only: the user's own agy
settings are not changed.

In the table's command, `<dir>` is the brief's folder. Give `<m>` as a model from `agy models` minus its effort suffix
(`gemini-4-neon`, not `gemini-4-neon-high`): the effort goes in `--effort`. The message must follow `-i`, since agy
refuses a prompt given as a bare argument.
