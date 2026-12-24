import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { agentArgv, agentHcArgs, agySettings, buildMessage, classifyCheck, deleteRemoteBranch, evaluate, launchTerminals, nameSpace, readyNote, reviewData, statusOf, trustClaudeFolder } from "../ai/skills/herdr-orchestrator/scripts/flow.mjs";

const SKILL = join(import.meta.dir, "../ai/skills/herdr-orchestrator");

const HEAD = "abcdef1234567890";
const URL = "https://github.com/octo/repo/pull/7";
const AGENT_REVIEW = { mode: "agent", reviewers: [] };

function makePr(overrides = {}) {
  return {
    number: 7,
    url: URL,
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    headRefName: "feat/thing",
    headRefOid: HEAD,
    baseRefName: "main",
    statusCheckRollup: [],
    reviews: [],
    comments: [],
    ...overrides,
  };
}

const marker = (head, verdict) => `<!-- herdr-flow-review head=${head} verdict=${verdict} -->`;

const review = (head = HEAD, verdict = "pass", url = null) => ({
  submittedAt: "2026-01-02T00:00:00Z",
  body: marker(head, verdict),
  url,
});

const kinds = (items) => items.map(({ kind }) => kind);

test("evaluate reports no_pr and blocks when the worker errored", () => {
  expect(evaluate({})).toEqual({
    verdict: "no_pr",
    problems: [],
    waiting: [],
    needsUser: [],
    worker: null,
    local: null,
  });

  const worker = { address: "w-1", state: "live", status: "error" };
  const result = evaluate({ worker });
  expect(result.verdict).toBe("blocked");
  expect(result.needsUser).toEqual([
    { kind: "worker_error", detail: "the worker (w-1) is error: read its screen" },
  ]);
  expect(result.worker).toEqual(worker);
});

test("evaluate stops at merged and closed PRs", () => {
  const merged = evaluate({ pr: makePr({ state: "MERGED" }) });
  expect(merged).toEqual({
    verdict: "merged",
    pr: { number: 7, url: URL, head: HEAD, state: "MERGED" },
  });

  const closed = evaluate({ pr: makePr({ state: "CLOSED" }) });
  expect(closed).toEqual({
    verdict: "closed",
    pr: { number: 7, url: URL, head: HEAD, state: "CLOSED" },
  });
});

test("evaluate is ready once an agent review passed on the head", () => {
  const result = evaluate({ pr: makePr({ reviews: [review(HEAD, "pass", `${URL}#r1`)] }), review: AGENT_REVIEW });

  expect(result.verdict).toBe("ready");
  expect(result.problems).toEqual([]);
  expect(result.waiting).toEqual([]);
  expect(result.needsUser).toEqual([]);
  expect(result.review).toEqual({
    mode: "agent",
    rounds: 1,
    last: { at: "2026-01-02T00:00:00Z", head: HEAD, verdict: "pass", url: `${URL}#r1` },
    onHead: true,
  });
  expect(result.checks).toEqual({ total: 0, failing: 0, pending: 0 });
  expect(result.pr).toMatchObject({ number: 7, url: URL, head: HEAD, state: "OPEN", isDraft: false, mergeable: "MERGEABLE" });

  const shortSha = evaluate({ pr: makePr({ reviews: [review("abcdef1")] }), review: AGENT_REVIEW });
  expect(shortSha.review.onHead).toBe(true);
  expect(shortSha.verdict).toBe("ready");
});

test("evaluate waits for a missing or stale agent review", () => {
  const none = evaluate({ pr: makePr(), review: AGENT_REVIEW });
  expect(none.verdict).toBe("wait");
  expect(none.waiting).toEqual([{ kind: "needs_review", detail: "no agent review yet" }]);
  expect(none.review).toEqual({ mode: "agent", rounds: 0, last: null, onHead: false });

  const stale = evaluate({ pr: makePr({ reviews: [review("fedcba9")] }), review: AGENT_REVIEW });
  expect(stale.verdict).toBe("wait");
  expect(stale.waiting).toEqual([
    { kind: "needs_review", detail: "the last review was of fedcba9, not the head", stale: true },
  ]);
  expect(stale.review.onHead).toBe(false);
});

test("evaluate treats a changes verdict on the head as a problem to fix", () => {
  const result = evaluate({
    pr: makePr({ reviews: [review(HEAD, "changes", `${URL}#r2`)] }),
    review: AGENT_REVIEW,
  });

  expect(result.verdict).toBe("fix");
  expect(result.problems).toEqual([
    { kind: "review_changes", detail: "the reviewer asked for changes", url: `${URL}#r2`, body: marker(HEAD, "changes") },
  ]);
  expect(result.review).toMatchObject({ rounds: 1, onHead: true });
  expect(result.review.last).toEqual({ at: "2026-01-02T00:00:00Z", head: HEAD, verdict: "changes", url: `${URL}#r2` });
});

test("a changes review whose threads are all resolved on the same head waits for a re-review", () => {
  const pr = makePr({ reviews: [review(HEAD, "changes", `${URL}#r2`)] });
  const thread = (overrides) => ({
    id: "T1", isResolved: true, isOutdated: false, path: "src/a.js", line: 1, author: "octocat", body: "wrong", url: null,
    review: `${URL}#r2`, replies: [], ...overrides,
  });

  const declined = evaluate({ pr, threads: [thread()], review: AGENT_REVIEW });
  expect(declined.verdict).toBe("wait");
  expect(declined.problems).toEqual([]);
  expect(declined.waiting).toEqual([
    {
      kind: "needs_review",
      detail: "every thread of the last review is resolved and nothing was pushed: ask the reviewer to re-review this head",
      answered: true,
    },
  ]);

  const open = evaluate({ pr, threads: [thread(), thread({ id: "T2", isResolved: false })], review: AGENT_REVIEW });
  expect(open.verdict).toBe("fix");
  expect(kinds(open.problems)).toEqual(["review_threads", "review_changes"]);

  // Threads of an earlier review say nothing about this one, whose findings may all be in its body.
  const bodyOnly = evaluate({ pr, threads: [thread({ review: `${URL}#r1` })], review: AGENT_REVIEW });
  expect(bodyOnly.verdict).toBe("fix");
  expect(kinds(bodyOnly.problems)).toEqual(["review_changes"]);
});

test("without a PR, a stopped worker is a problem and a working one is a wait", () => {
  const stopped = evaluate({ worker: { address: "w-1", state: "live", status: "done" }, local: { dirty: true, head: HEAD } });
  expect(stopped.verdict).toBe("no_pr");
  expect(stopped.problems).toEqual([
    {
      kind: "no_pr",
      detail: "the worker stopped without opening a PR, with uncommitted changes in the worktree: tell it to commit, push and open one",
    },
  ]);

  const exited = evaluate({ worker: { address: "w-1", state: "finished", status: null } });
  expect(kinds(exited.problems)).toEqual(["no_pr"]);

  const working = evaluate({ worker: { address: "w-1", state: "live", status: "working" } });
  expect(working.verdict).toBe("no_pr");
  expect(working.problems).toEqual([]);
  expect(kinds(working.waiting)).toEqual(["worker_busy"]);

  const starting = evaluate({ worker: { address: "w-1", state: "live", status: null } });
  expect(starting.problems).toEqual([]);
});

test("statusOf reads the state out of an agent's status report", () => {
  expect(statusOf({ app: "pi", state: "working" })).toBe("working");
  expect(statusOf({ app: "claude-code", msg: "x", state: "blocked" })).toBe("blocked");
  expect(statusOf("done")).toBe("done");
  expect(statusOf(null)).toBe(null);
  expect(statusOf(undefined)).toBe(null);
});

test("a busy worker makes its unfinished work something to wait for", () => {
  const worker = { address: "w-1", state: "live", status: "working" };
  const result = evaluate({
    pr: makePr({ isDraft: true, reviews: [review()] }),
    worker,
    local: { dirty: true, head: "1111111aaaa" },
    review: AGENT_REVIEW,
  });

  expect(result.verdict).toBe("wait");
  expect(kinds(result.waiting)).toEqual(["worker_busy", "draft", "uncommitted", "out_of_sync"]);
  expect(result.waiting[3].detail).toBe(
    "the worktree's HEAD 1111111aa is not the PR head abcdef123: push, or pull what was pushed to the PR",
  );
  expect(result.problems).toEqual([]);
});

test("a stopped worker's unfinished work is a problem", () => {
  const worker = { address: "w-1", state: "exited", status: "idle" };
  const result = evaluate({
    pr: makePr({ isDraft: true, reviews: [review()] }),
    worker,
    local: { dirty: true, head: "1111111aaaa" },
    review: AGENT_REVIEW,
  });

  expect(result.verdict).toBe("fix");
  expect(kinds(result.problems)).toEqual(["draft", "uncommitted", "out_of_sync"]);
  expect(result.waiting).toEqual([]);
});

test("a blocked worker needs the user", () => {
  const result = evaluate({ pr: makePr(), worker: { address: "w-1", state: "live", status: "blocked" } });
  expect(result.verdict).toBe("blocked");
  expect(result.needsUser).toEqual([
    { kind: "worker_blocked", detail: "the worker (w-1) is blocked: read its screen" },
  ]);
});

test("conflicts and a stale base are problems and unknown mergeability is a wait", () => {
  const conflicting = evaluate({ pr: makePr({ mergeable: "CONFLICTING", reviews: [review()] }), review: AGENT_REVIEW });
  expect(conflicting.verdict).toBe("fix");
  expect(conflicting.problems).toEqual([{ kind: "conflicts", detail: "the PR conflicts with main" }]);

  const dirty = evaluate({
    pr: makePr({ mergeStateStatus: "DIRTY", reviews: [review()] }),
    review: AGENT_REVIEW,
  });
  expect(kinds(dirty.problems)).toEqual(["conflicts"]);

  const behind = evaluate({
    pr: makePr({ mergeStateStatus: "BEHIND", reviews: [review()] }),
    review: AGENT_REVIEW,
  });
  expect(behind.problems).toEqual([
    { kind: "behind", detail: "the PR is behind main, which must be merged in first" },
  ]);

  const unknown = evaluate({
    pr: makePr({ mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", reviews: [review()] }),
    review: AGENT_REVIEW,
  });
  expect(unknown.verdict).toBe("wait");
  expect(unknown.waiting).toEqual([
    { kind: "mergeable_unknown", detail: "GitHub is still computing mergeability" },
  ]);
});

test("failing checks are a problem and pending checks are a wait", () => {
  const failing = evaluate({
    pr: makePr({
      reviews: [review()],
      statusCheckRollup: [
        { __typename: "StatusContext", context: "ci/lint", state: "FAILURE", targetUrl: "https://ci/1" },
        { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/2" },
      ],
    }),
    review: AGENT_REVIEW,
  });
  expect(failing.verdict).toBe("fix");
  expect(failing.checks).toEqual({ total: 2, failing: 1, pending: 0 });
  expect(failing.problems).toEqual([
    {
      kind: "ci_failing",
      detail: "1 check(s) failing",
      checks: [{ name: "ci/lint", result: "fail", url: "https://ci/1" }],
    },
  ]);

  const pending = evaluate({
    pr: makePr({
      reviews: [review()],
      statusCheckRollup: [
        { __typename: "StatusContext", context: "ci/lint", state: "PENDING" },
        { __typename: "CheckRun", name: "build", status: "IN_PROGRESS" },
      ],
    }),
    review: AGENT_REVIEW,
  });
  expect(pending.verdict).toBe("wait");
  expect(pending.checks).toEqual({ total: 2, failing: 0, pending: 2 });
  expect(pending.waiting).toEqual([
    { kind: "ci_pending", detail: "2 check(s) running", checks: ["ci/lint", "build"] },
  ]);
});

test("unresolved review threads and change requests are problems", () => {
  const threads = [
    {
      id: "T1",
      isResolved: false,
      isOutdated: false,
      path: "src/a.js",
      line: 12,
      author: "octocat",
      body: "x".repeat(500),
      url: `${URL}#discussion_r1`,
      replies: [{ author: "worker", body: "declined: out of scope" }],
    },
    { id: "T2", isResolved: true, isOutdated: false, path: "src/b.js", line: 3, author: "octocat", body: "done", url: null },
  ];
  const result = evaluate({ pr: makePr({ reviews: [review()] }), threads, review: AGENT_REVIEW });

  expect(result.verdict).toBe("fix");
  expect(kinds(result.problems)).toEqual(["review_threads"]);
  expect(result.problems[0].detail).toBe("1 unresolved review thread(s)");
  expect(result.problems[0].threads).toEqual([
    {
      id: "T1",
      author: "octocat",
      path: "src/a.js",
      line: 12,
      outdated: false,
      url: `${URL}#discussion_r1`,
      body: "x".repeat(500),
      replies: [{ author: "worker", body: "declined: out of scope" }],
    },
  ]);

  const long = evaluate({
    pr: makePr({ reviews: [review()] }),
    threads: [{ ...threads[0], body: "y".repeat(5000), replies: [] }],
    review: AGENT_REVIEW,
  });
  expect(long.problems[0].threads[0].body).toBe(`${"y".repeat(4000)}… [1000 more characters: read it at its url]`);
  expect(long.problems[0].threads[0]).not.toHaveProperty("replies");

  const changes = evaluate({
    pr: makePr({ reviewDecision: "CHANGES_REQUESTED", reviews: [review()] }),
    review: AGENT_REVIEW,
  });
  expect(changes.verdict).toBe("fix");
  expect(changes.problems).toEqual([
    {
      kind: "changes_requested",
      detail: "a reviewer requested changes; address them, then ask them to re-review",
    },
  ]);
});

test("online review counts a reviewer's login with a bot suffix or @ prefix", () => {
  const bot = evaluate({
    pr: makePr({
      reviews: [
        { author: { login: "coderabbitai[bot]" }, submittedAt: "2026-01-02T00:00:00Z", state: "APPROVED", commit: { oid: HEAD } },
      ],
      comments: [{ author: { login: "someone-else" }, createdAt: "2026-01-03T00:00:00Z", body: "thanks" }],
    }),
    review: { mode: "online", reviewers: ["CodeRabbitAI"] },
  });
  expect(bot.verdict).toBe("ready");
  expect(bot.waiting).toEqual([]);
  expect(bot.review).toEqual({
    mode: "online",
    reviewers: ["CodeRabbitAI"],
    count: 1,
    last: { at: "2026-01-02T00:00:00Z", state: "APPROVED", commit: HEAD },
    onHead: true,
  });

  const at = evaluate({
    pr: makePr({
      comments: [{ author: { login: "octocat" }, createdAt: "2026-01-05T00:00:00Z", body: "lgtm" }],
    }),
    review: { mode: "online", reviewers: ["@octocat"] },
  });
  expect(at.review.count).toBe(1);
  expect(at.review.last).toEqual({ at: "2026-01-05T00:00:00Z", state: "COMMENT", commit: null });
  expect(at.review.onHead).toBe(false);
  expect(at.verdict).toBe("ready");

  const none = evaluate({ pr: makePr(), review: { mode: "online", reviewers: ["octocat"] } });
  expect(none.verdict).toBe("wait");
  expect(none.waiting).toEqual([{ kind: "needs_review", detail: "no review yet from octocat" }]);
});

test("a branch protection block needs the user only when nothing else is pending", () => {
  const result = evaluate({
    pr: makePr({ mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED", reviews: [review()] }),
    review: AGENT_REVIEW,
  });
  expect(result.verdict).toBe("blocked");
  expect(result.needsUser).toEqual([
    {
      kind: "protected",
      detail:
        "GitHub blocks the merge (review decision: REVIEW_REQUIRED); branch protection needs something this flow can't give, such as an approval",
    },
  ]);

  const pending = evaluate({
    pr: makePr({
      mergeStateStatus: "BLOCKED",
      reviews: [review()],
      statusCheckRollup: [{ __typename: "CheckRun", name: "ci", status: "QUEUED" }],
    }),
    review: AGENT_REVIEW,
  });
  expect(pending.needsUser).toEqual([]);
  expect(pending.verdict).toBe("wait");
});

test("classifyCheck maps StatusContext states", () => {
  expect(classifyCheck({ __typename: "StatusContext", context: "ci/lint", state: "SUCCESS", targetUrl: "https://ci/1" })).toEqual({
    name: "ci/lint",
    result: "pass",
    url: "https://ci/1",
  });
  expect(classifyCheck({ context: "ci/lint", state: "PENDING" })).toEqual({ name: "ci/lint", result: "pending", url: null });
  expect(classifyCheck({ context: "ci/lint", state: "EXPECTED" }).result).toBe("pending");
  expect(classifyCheck({ context: "ci/lint", state: "FAILURE" }).result).toBe("fail");
  expect(classifyCheck({ context: "ci/lint", state: "ERROR" }).result).toBe("fail");
});

test("classifyCheck maps CheckRun status and conclusion", () => {
  expect(classifyCheck({ __typename: "CheckRun", name: "build", status: "IN_PROGRESS", detailsUrl: "https://ci/2" })).toEqual({
    name: "build",
    result: "pending",
    url: "https://ci/2",
  });
  expect(classifyCheck({ name: "build", status: "QUEUED" }).result).toBe("pending");

  for (const conclusion of ["SUCCESS", "NEUTRAL", "SKIPPED"]) {
    expect(
      classifyCheck({ name: "build", status: "COMPLETED", conclusion, detailsUrl: "https://ci/2", workflowName: "CI" }),
    ).toEqual({ name: "build", result: "pass", conclusion, url: "https://ci/2", workflow: "CI" });
  }
  for (const conclusion of ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED"]) {
    expect(classifyCheck({ name: "build", status: "COMPLETED", conclusion }).result).toBe("fail");
  }
});

test("agentArgv builds each agent's command", () => {
  expect(agentArgv({ agent: "claude", model: "sonnet", mode: "plan" }, "do it")).toEqual([
    "claude",
    "--permission-mode",
    "plan",
    "--model",
    "sonnet",
    "do it",
  ]);
  expect(agentArgv({ agent: "claude", mode: "acceptEdits" }, "do it")).toEqual([
    "claude",
    "--permission-mode",
    "acceptEdits",
    "do it",
  ]);
  expect(agentArgv({ agent: "claude" }, "do it")).toEqual(["claude", "do it"]);

  expect(agentArgv({ agent: "codex", model: "gpt-6", args: ["--full-auto"] }, "do it")).toEqual([
    "codex",
    "--no-daemon",
    "--model",
    "gpt-6",
    "--full-auto",
    "do it",
  ]);

  expect(agentArgv({ agent: "opencode", model: "provider/model" }, "do it")).toEqual([
    "opencode",
    "mini",
    "--model",
    "provider/model",
    "--prompt",
    "do it",
  ]);
  expect(agentArgv({ agent: "opencode", args: ["--foo"] }, "do it")).toEqual(["opencode", "--foo", "--prompt", "do it"]);

  expect(agentArgv({ agent: "claude", template: "reviewer" }, "review it")).toEqual(["reviewer", "review it"]);

  expect(agentArgv({ agent: "pi", model: "radius/gpt-6.2-sol" }, "do it")).toEqual([
    "pi",
    "--approve",
    "--model",
    "radius/gpt-6.2-sol",
    "do it",
  ]);
  expect(agentArgv({ agent: "pi", args: ["--no-approve"] }, "do it")).toEqual(["pi", "--no-approve", "do it"]);

  const worker = agentArgv({
    agent: "agy", model: "gemini-4-neon", mode: "auto",
    cwd: "/no/such/wt", gitDir: "/no/such/repo/.git", repo: "/no/such/repo",
    role: "worker", args: ["--effort", "high"],
  }, "do it");
  expect(worker).toEqual([
    "agy",
    "--no-server",
    "--dangerously-skip-permissions",
    "--mode",
    "auto",
    "--add-dir",
    "/no/such/repo/.git",
    "--settings",
    expect.any(String),
    "--model",
    "gemini-4-neon",
    "--effort",
    "high",
    "-i",
    "do it",
  ]);
  const workerSettings = JSON.parse(worker[8]);
  expect(workerSettings.trustedWorkspaces).toEqual(["/no/such/wt", "/no/such/repo/.git", "/no/such/repo"]);
  expect(workerSettings.artifactReviewPolicy).toBe("always-proceed");
  expect(workerSettings.allowNonWorkspaceAccess).toBe(true);
  expect(workerSettings.toolPermission).toBe("always-proceed");
  expect(workerSettings.permissions.deny).toBeUndefined();
  expect(workerSettings.permissions.allow).toEqual(expect.arrayContaining([
    "command(*)", "command(hc)", "command(hc-inbox-cli)", "command(git)", "command(gh)", "command(bun)", "command(mise)",
    "read_file(/no/such/wt)", "write_file(/no/such/wt)",
    "read_file(/no/such/repo/.git)", "write_file(/no/such/repo/.git)",
    "read_file(/no/such/repo)",
  ]));
  expect(workerSettings.permissions.allow).not.toContain("write_file(/no/such/repo)");

  const inRepo = agentArgv({ agent: "agy", mode: "auto", cwd: "/no/such/repo", gitDir: "/no/such/repo/.git", role: "worker" }, "do it");
  expect(inRepo).not.toContain("--add-dir");

  const reviewer = agentArgv({
    agent: "agy", mode: "accept-edits",
    cwd: "/no/such/wt", gitDir: "/no/such/repo/.git", repo: "/no/such/repo",
    role: "reviewer",
  }, "review it");
  expect(reviewer.slice(0, 7)).toEqual([
    "agy", "--no-server", "--dangerously-skip-permissions", "--mode", "accept-edits", "--add-dir", "/no/such/repo/.git",
  ]);
  const reviewerSettings = JSON.parse(reviewer[8]);
  expect(reviewerSettings.permissions.deny).toEqual([
    "write_file(/no/such/wt)", "write_file(/no/such/repo/.git)", "write_file(/no/such/repo)",
  ]);
  expect(reviewerSettings.permissions.allow).not.toContain("command(*)");
  expect(reviewerSettings.permissions.allow).not.toContain("write_file(/no/such/wt)");
  expect(reviewerSettings.permissions.allow).not.toContain("write_file(/no/such/repo/.git)");
  expect(agySettings("/no/such/wt", "reviewer").permissions.deny).toEqual(["write_file(/no/such/wt)"]);

  expect(agentArgv({ agent: "agy", cwd: "/no/such/wt", args: ["--settings=/tmp/s.json"] }, "do it")).toEqual([
    "agy",
    "--no-server",
    "--dangerously-skip-permissions",
    "--settings=/tmp/s.json",
    "-i",
    "do it",
  ]);
  expect(agentArgv({ agent: "agy", cwd: "/no/such/wt", args: ["--server", "--settings=/tmp/s.json"] }, "do it")).toEqual([
    "agy",
    "--dangerously-skip-permissions",
    "--server",
    "--settings=/tmp/s.json",
    "-i",
    "do it",
  ]);
});

test("reviewData keeps each thread's review, its first comment and its replies", () => {
  const data = reviewData({
    reviewThreads: {
      nodes: [
        {
          id: "T1", isResolved: false, isOutdated: true, path: "src/a.js", line: 4,
          comments: {
            nodes: [
              { author: { login: "octocat" }, body: "finding", url: `${URL}#discussion_r1`, pullRequestReview: { url: `${URL}#r2` } },
              { author: { login: "worker" }, body: "declined", url: `${URL}#discussion_r2`, pullRequestReview: { url: `${URL}#r3` } },
            ],
          },
        },
      ],
    },
    reviews: { nodes: [{ url: `${URL}#r2`, body: "summary", state: "COMMENTED", submittedAt: "2026-01-02T00:00:00Z" }] },
  });
  expect(data.threads).toEqual([
    {
      id: "T1", isResolved: false, isOutdated: true, path: "src/a.js", line: 4, author: "octocat", body: "finding",
      url: `${URL}#discussion_r1`, review: `${URL}#r2`, replies: [{ author: "worker", body: "declined" }],
    },
  ]);
  expect(data.reviews[0].url).toBe(`${URL}#r2`);
});

test("buildMessage fills placeholders, keeps optional blocks only with a value, and puts the task in as it is", () => {
  const template = "to {{ORCH}}\n{{#SOCK}}\nuse {{SOCK}}\n{{/SOCK}}\n## Task\n\n{{TASK}}\n";
  expect(buildMessage(template, { ORCH: "t1", SOCK: "/tmp/agent" }, "run ${{ matrix.os }} and {{FOO}} for $& $1")).toBe(
    "to t1\nuse /tmp/agent\n## Task\n\nrun ${{ matrix.os }} and {{FOO}} for $& $1",
  );
  expect(buildMessage(template, { ORCH: "t1" }, "do it")).toBe("to t1\n## Task\n\ndo it");

  expect(() => buildMessage(template, {}, "do it")).toThrow("the message still has placeholders: {{ORCH}}");
  expect(() => buildMessage(template, { ORCH: "t1" }, null)).toThrow("pass --task-file");
  expect(buildMessage("no task slot for {{ORCH}}", { ORCH: "t1" }, null)).toBe("no task slot for t1");
});

test("trustClaudeFolder records Claude's folder-trust answer without touching the rest", () => {
  const dir = mkdtempSync(join(tmpdir(), "flow-trust-"));
  try {
    const cfg = join(dir, "claude.json");
    writeFileSync(cfg, JSON.stringify({
      projects: { "/elsewhere": { hasTrustDialogAccepted: true, allowedTools: ["Bash"] } },
      other: 1,
    }), { mode: 0o600 });

    expect(trustClaudeFolder(dir, cfg)).toBeNull();
    let saved = JSON.parse(readFileSync(cfg, "utf8"));
    expect(saved.projects[realpathSync(dir)].hasTrustDialogAccepted).toBe(true);
    expect(saved.projects["/elsewhere"]).toEqual({ hasTrustDialogAccepted: true, allowedTools: ["Bash"] });
    expect(saved.other).toBe(1);
    if (process.platform !== "win32") expect(statSync(cfg).mode & 0o777).toBe(0o600);

    // A second launch of the same worktree rewrites nothing, so an already trusted folder keeps its own fields.
    saved.projects[realpathSync(dir)].allowedTools = ["Edit"];
    writeFileSync(cfg, JSON.stringify(saved));
    expect(trustClaudeFolder(dir, cfg)).toBeNull();
    const after = JSON.parse(readFileSync(cfg, "utf8")).projects[realpathSync(dir)];
    expect(after).toEqual({ hasTrustDialogAccepted: true, allowedTools: ["Edit"] });

    expect(trustClaudeFolder(dir, join(dir, "missing.json"))).toContain("missing.json is missing");
    writeFileSync(cfg, "{not json");
    expect(trustClaudeFolder(dir, cfg)).toContain("can't read");

    // A config reached through a symlink stays a symlink: the target gets the answer.
    const target = join(dir, "real.json");
    const link = join(dir, "linked.json");
    writeFileSync(target, JSON.stringify({ projects: {} }));
    symlinkSync(target, link);
    expect(trustClaudeFolder(dir, link)).toBeNull();
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, "utf8")).projects[realpathSync(dir)].hasTrustDialogAccepted).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("launched agents suppress hc's automatic notes while keeping reports and space labels", () => {
  const state = { slug: "item", worktree: "/w", space: "sp1" };
  const args = agentHcArgs(state, "reviewer", "item-rv");
  expect(args).toEqual([
    "run", "--bg", "--json", "--no-notify", "--name", "item-rv", "--cwd", "/w",
    "--label", "flow.item=item", "--label", "flow.role=reviewer", "--label", "herdr.space=sp1",
    "--outlive-parent",
  ]);
  expect(agentHcArgs({ slug: "item", worktree: "/w", space: null }, "worker", "item")).not.toContain("herdr.space=null");
});

test("flow launch passes --no-notify to hc for worker and reviewer agents", async () => {
  const runtime = process.execPath;
  const dir = mkdtempSync(join(tmpdir(), "herdr-orchestrator-launch-"));
  try {
    spawnSync("git", ["-C", dir, "init", "-b", "main"], { encoding: "utf8" });
    const stateDir = join(dir, ".git", "herdr-flow");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "item.json"), JSON.stringify({
      slug: "item", branch: "b-1", base: "main", remote: "origin", repo: dir, worktree: dir,
      review: { mode: "agent", reviewers: [] }, space: null, pr: null, terminals: {},
    }));
    const taskFile = join(dir, "task.md");
    writeFileSync(taskFile, "Do the task\n");
    const capture = join(dir, "hc-args.txt");
    const suffix = process.platform === "win32" ? ".exe" : "";
    const compiled = join(dir, `command${suffix}`);
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, "fixtures/herdr-flow-command.js")],
      compile: { outfile: compiled },
    });
    expect(build.success).toBe(true);
    for (const name of ["hc", "gh"]) copyFileSync(compiled, join(dir, name + suffix));
    const env = { ...process.env, HC_TERMINAL_ID: "t9", CAPTURE: capture };
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = dir + delimiter + (env[pathKey] ?? "");
    const launch = (role, extra = [], more = {}) => spawnSync(runtime, [join(SKILL, "scripts/flow.mjs"), "launch", "item", "--role", role,
      "--agent", "pi", "--model", "p/m", ...extra], { cwd: dir, encoding: "utf8", env: { ...env, ...more } });

    const fallbackFile = join(stateDir, "item.user-terminal.md");
    const badMessage = join(dir, "bad.md");
    writeFileSync(badMessage, "{{UNKNOWN}}");
    expect(launch("worker", ["--message-file", badMessage]).status).not.toBe(0);
    expect(existsSync(fallbackFile)).toBe(false);

    expect(launch("worker", ["--task-file", taskFile], { HC_FAIL: "1" }).status).not.toBe(0);
    expect(existsSync(fallbackFile)).toBe(false);

    expect(launch("worker", ["--task-file", taskFile]).status).toBe(0);
    const named = readFileSync(capture, "utf8").match(/`([^`]*item\.user-terminal\.md)`/)?.[1];
    expect(named).toBeDefined();
    const fallback = readFileSync(named, "utf8");
    expect(fallback).toContain('hc send t9 "item: Need user action:');

    expect(launch("worker", ["--message-file", badMessage, "--user-terminal", "t12"]).status).not.toBe(0);
    expect(launch("worker", ["--task-file", taskFile, "--user-terminal", "t12"], { HC_FAIL: "1" }).status).not.toBe(0);
    expect(readFileSync(fallbackFile, "utf8")).toBe(fallback);
    expect(readdirSync(stateDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(launch("reviewer").status).toBe(0);
    const calls = readFileSync(capture, "utf8").trim().split("\n").filter((line) => line.startsWith("run "));
    expect(calls).toHaveLength(4);
    for (const [call, name, role] of [[calls[1], "item", "worker"], [calls[3], "item-rv", "reviewer"]]) {
      expect(call).toStartWith(`run --bg --json --no-notify --name ${name} `);
      expect(call).toContain("flow.item=item");
      expect(call).toContain(`flow.role=${role}`);
      expect(call).toContain("--outlive-parent");
    }

    spawnSync("git", ["-C", dir, "commit", "--allow-empty", "-m", "init"], {
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
    const linkedWt = join(dir, "..", `herdr-linked-wt-${process.pid}`);
    spawnSync("git", ["-C", dir, "worktree", "add", "-b", "b-agy", linkedWt], { encoding: "utf8" });
    try {
      writeFileSync(join(stateDir, "agy-item.json"), JSON.stringify({
        slug: "agy-item", branch: "b-agy", base: "main", remote: "origin", repo: dir, worktree: linkedWt,
        review: { mode: "agent", reviewers: [] }, space: null, pr: null, terminals: {},
      }));
      const agyLaunch = spawnSync(runtime, [
        join(SKILL, "scripts/flow.mjs"), "launch", "agy-item", "--role", "worker",
        "--agent", "agy", "--model", "gemini-4-neon", "--task-file", taskFile,
      ], { cwd: linkedWt, encoding: "utf8", env });
      expect(agyLaunch.status).toBe(0);
      const lastCall = readFileSync(capture, "utf8").split("CALL\n").at(-1) ?? "";
      expect(lastCall).toContain("-- agy --no-server --dangerously-skip-permissions --mode auto --add-dir ");
      const common = spawnSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
        { encoding: "utf8" }).stdout.trim().replace(/\\/g, "/");
      expect(lastCall).toContain(`--add-dir ${common}`);
    } finally {
      rmSync(linkedWt, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("launch needs an orchestrator even with a separate user terminal", () => {
  expect(() => launchTerminals(undefined, "t5")).toThrow("HC_TERMINAL_ID");
  expect(() => launchTerminals("t9", "--force")).toThrow("--user-terminal");
  expect(launchTerminals("t9", "t9")).toEqual(launchTerminals("t9"));
});

test("the reference briefs fill completely from what launch knows", () => {
  const vars = {
    SLUG: "item", BRANCH: "feat/x", BASE: "main", REMOTE: "origin", WORKTREE: "/w", REPO: "/r", ...launchTerminals("t9"),
    PR: 7, PR_URL: URL, HEAD,
  };
  const template = readFileSync(join(SKILL, "references/worker.md"), "utf8");
  const worker = buildMessage(template, { ...vars, USER_FALLBACK: "/s/item.user-terminal.md" }, "THE-TASK");
  expect(worker).toContain("THE-TASK");
  expect(worker).toContain("hc-inbox-cli --skill");
  expect(worker).toContain("`/s/item.user-terminal.md`");
  expect(worker).toContain('hc send t9 "item: Waiting on the user (hc-inbox');
  expect(worker).toContain('hc send t9 "item: User decision (hc-inbox <message id>):');
  expect(worker).toContain("hc-inbox unreachable while waiting on");
  expect(worker).toContain('hc send t9 "PR opened:');
  expect(worker).not.toContain("Need user action");
  expect(() => buildMessage(template, vars, "THE-TASK")).toThrow("{{USER_FALLBACK}}");

  const fallbackTemplate = readFileSync(join(SKILL, "references/worker-user-terminal.md"), "utf8");
  const fallback = buildMessage(fallbackTemplate, vars, null);
  expect(fallback).toContain('hc send t9 "item: Need user action:');
  expect(fallback).not.toContain("Waiting on the user");

  const routed = { ...vars, ...launchTerminals("t9", "t12y") };
  const delegated = buildMessage(fallbackTemplate, routed, null);
  expect(delegated).toContain('hc send t12y "item: Need user action:');
  expect(delegated).toContain('hc send t9 "item: Waiting on the user');
  expect(delegated).toContain('hc send t9 "item: User decision:');

  const reviewer = buildMessage(readFileSync(join(SKILL, "references/reviewer.md"), "utf8"), routed, "THE-TASK");
  expect(reviewer).toContain('hc send t9 "Reviewed');
  expect(reviewer).not.toContain("hc send t12y");
  expect(reviewer).toContain("THE-TASK");
  expect(reviewer).toContain(`head=${HEAD} verdict=`);
});

test("nameSpace waits for the space to show up and reports any other failure at once", () => {
  const answers = (...list) => {
    const calls = [];
    return { calls, exec: (argv) => (calls.push(argv), list[Math.min(calls.length, list.length) - 1]) };
  };
  const missing = { code: 1, stdout: '{\n  "error": "no space \\"sp1\\""\n}\n', stderr: "" };
  const ok = { code: 0, stdout: '{ "ok": true }', stderr: "" };

  const late = answers(missing, missing, ok);
  expect(nameSpace("sp1", "item", { exec: late.exec, delay: 1 })).toBeNull();
  expect(late.calls).toHaveLength(3);
  expect(late.calls[0]).toEqual(["herdr-app", "do", "space.rename", "--id", "sp1", "--name", "item"]);

  const never = answers(missing);
  expect(nameSpace("sp1", "item", { exec: never.exec, tries: 4, delay: 1 })).toContain("no space");
  expect(never.calls).toHaveLength(4);

  const closed = answers({ code: 1, stdout: "", stderr: "Herdr isn't open" });
  expect(nameSpace("sp1", "item", { exec: closed.exec, delay: 1 })).toBe("Herdr isn't open");
  expect(closed.calls).toHaveLength(1);
});

test("deleteRemoteBranch reports a failed lookup instead of taking the branch as gone", () => {
  const target = { remote: "origin", branch: "feat/thing", prHead: HEAD };
  const gitWith = (lookup) => {
    const calls = [];
    return { calls, git: (...args) => (calls.push(args), args[0] === "ls-remote" ? lookup : { code: 0, stdout: "", stderr: "" }) };
  };
  const at = (sha) => ({ code: 0, stdout: `${sha}\trefs/heads/feat/thing\n`, stderr: "" });
  const push = ["push", "origin", "--delete", "feat/thing"];

  const unreachable = gitWith({ code: 128, stdout: "", stderr: "Permission denied (publickey)." });
  const failed = deleteRemoteBranch(unreachable.git, target);
  expect(failed.result.code).not.toBe(0);
  expect(failed.result.stderr).toContain("Permission denied (publickey).");
  expect(unreachable.calls).toHaveLength(1);

  expect(deleteRemoteBranch(gitWith({ code: 0, stdout: "", stderr: "" }).git, target)).toBeNull();

  const merged = gitWith(at(HEAD));
  expect(deleteRemoteBranch(merged.git, target).result.code).toBe(0);
  expect(merged.calls.at(-1)).toEqual(push);

  const ahead = gitWith(at("fedcba0987654321"));
  expect(deleteRemoteBranch(ahead.git, target)).toMatchObject({ what: "kept origin/feat/thing", result: { code: 1 } });
  expect(ahead.calls).toHaveLength(1);

  const forced = gitWith(at("fedcba0987654321"));
  deleteRemoteBranch(forced.git, { ...target, force: true });
  expect(forced.calls.at(-1)).toEqual(push);

  const noPr = gitWith(at(HEAD));
  deleteRemoteBranch(noPr.git, { ...target, prHead: undefined });
  expect(noPr.calls.at(-1)).toEqual(push);
});

test("the script runs when it is started through a symlinked folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "herdr-orchestrator-"));
  try {
    symlinkSync(SKILL, join(dir, "skill"));
    for (const runtime of ["bun", "node"]) {
      const r = spawnSync(runtime, [join(dir, "skill/scripts/flow.mjs"), "--help"], { encoding: "utf8" });
      if (r.error?.code === "ENOENT") continue;
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("usage: bun flow.mjs <command>");
      expect(r.stdout).toContain("--user-terminal ID");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("the ready note names the item and the user's part in merging", () => {
  expect(readyNote("fix-login")).toBe("ready to merge; run `flow merge fix-login --user-approved` only if the user approved this PR or set merge-when-ready");
});

test("merge refuses unless the user's go-ahead is passed", () => {
  const runtime = ["node", "bun"].find((r) => !spawnSync(r, ["--version"], { encoding: "utf8" }).error);
  if (!runtime) return;
  const dir = mkdtempSync(join(tmpdir(), "herdr-orchestrator-merge-"));
  try {
    spawnSync("git", ["-C", dir, "init", "-b", "main"], { encoding: "utf8" });
    const flow = (args) => spawnSync(runtime, [join(SKILL, "scripts/flow.mjs"), ...args], { cwd: dir, encoding: "utf8" });

    const refused = flow(["merge", "no-such-branch"]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("then rerun with --user-approved");

    // With the go-ahead it goes on to the item, which is where this repo has nothing to merge.
    const approved = flow(["merge", "no-such-branch", "--user-approved"]);
    expect(approved.status).toBe(3);
    expect(approved.stderr).toContain("no work item no-such-branch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
