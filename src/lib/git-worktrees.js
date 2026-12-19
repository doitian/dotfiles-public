import { $ } from "bun";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

export function worktreesRootPath(rootWorktreePath) {
  return join(homedir(), "codebase", "worktrees", basename(rootWorktreePath));
}

// Git lists the main worktree first. NUL delimiters keep paths unquoted.
export async function listWorktrees(cwd = process.cwd()) {
  const listing = await $`git worktree list --porcelain -z`.cwd(cwd).text();
  const worktrees = listing.split("\0\0").filter(Boolean).map(record => {
    const [dir, ...fields] = record.split("\0");
    return {
      path: resolve(dir.slice("worktree ".length)),
      head: fields.find(field => field.startsWith("HEAD "))?.slice(5, 12),
      branch: fields.find(field => field.startsWith("branch "))?.slice("branch refs/heads/".length),
    };
  });
  if (!worktrees.length) throw new Error("Could not determine root worktree path");
  return worktrees;
}
