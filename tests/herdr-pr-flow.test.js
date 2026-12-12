import { expect, test } from "bun:test";
import { agentArgv, classifyCheck, evaluate } from "../ai/skills/herdr-pr-flow/scripts/flow.mjs";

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
    { kind: "review_changes", detail: "the reviewer asked for changes", url: `${URL}#r2` },
  ]);
  expect(result.review).toMatchObject({ rounds: 1, onHead: true });
  expect(result.review.last.verdict).toBe("changes");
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
      body: "x".repeat(400),
    },
  ]);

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
});