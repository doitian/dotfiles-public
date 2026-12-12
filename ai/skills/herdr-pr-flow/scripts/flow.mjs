#!/usr/bin/env node
// Deterministic steps of the herdr-pr-flow skill: make a work item's worktree, launch its agents in hc, read its PR's
// state, squash merge it, and clean it all up. The judgment between those steps is in ../SKILL.md.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const USAGE = `usage: bun flow.mjs <command> [options]

  new --branch NAME [--base BRANCH] [--remote NAME] [--review agent|online] [--reviewer LOGIN[,LOGIN]]
      [--no-space] [--no-setup]
      Make the work item: a worktree on a new branch from <remote>/<base>, set up with
      \`git-wta --setup <repo> .\`, and a Herdr space for it.
  launch SLUG --role worker|reviewer (--agent NAME [--model M] [--mode M] [--arg A]... | --template NAME)
      --message-file FILE
      Start the worker or reviewer agent in the worktree, in hc, with its first message.
  status SLUG      The PR's state and what to do next, as JSON.
  watch SLUG [--interval S] [--timeout S]
      Re-check every S seconds (default 60) until there is something to act on or the state changes;
      exits 124 after --timeout (default 1800).
  merge SLUG       Squash merge the PR, only when status says ready.
  cleanup SLUG [--abandon] [--force]
      Once the PR is merged: end the item's terminals, close its space, remove the worktree, and
      delete the local and remote branch. --abandon: the PR is closed or was never opened.
  list             The work items of this repo.

  --repo PATH      the base repo (default: the current folder)`;

const PROTECTED_BRANCHES = new Set(['main', 'master', 'develop', 'trunk']);
const AGENT_MARKER = /<!--\s*herdr-flow-review\s+head=([0-9a-f]{7,40})\s+verdict=(pass|changes)\s*-->/i;

function die(msg, code = 2) {
  console.error(msg);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { cmd: argv[0], slug: null, args: [] };
  const multi = new Set(['--arg']);
  const flags = new Set(['--no-space', '--no-setup', '--abandon', '--force']);
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
    if (!a.startsWith('--')) {
      if (opts.slug) die(`unexpected argument: ${a}\n${USAGE}`);
      opts.slug = a;
      continue;
    }
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (flags.has(a)) { opts[key] = true; continue; }
    if (i + 1 >= argv.length) die(`${a} needs a value`);
    const v = argv[++i];
    if (multi.has(a)) opts.args.push(v);
    else opts[key] = v;
  }
  return opts;
}

function run(argv, { cwd, timeout = 120, stdio } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd, encoding: 'utf8', timeout: timeout * 1000, windowsHide: true, maxBuffer: 64 << 20, stdio,
  });
  if (r.error) return { code: -1, stdout: '', stderr: r.error.message };
  return { code: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function must(argv, opts) {
  const r = run(argv, opts);
  if (r.code !== 0) throw new Error(`${argv.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

const json = (argv, opts) => JSON.parse(must(argv, opts));
const normPath = (p) => p.replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
const pathKey = (p) => (process.platform === 'win32' ? normPath(p).toLowerCase() : normPath(p));
const isInside = (child, parent) => {
  const c = pathKey(child);
  const p = pathKey(parent);
  return c === p || c.startsWith(p + '/');
};

// As Herdr's New worktree dialog names worktree folders: anything but letters, digits, . _ - becomes a dash.
const folderOf = (branch) => branch.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'branch';
// hc names are 1-32 of a-z 0-9 - _; the reviewer adds "-rv".
const slugOf = (branch) => branch.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28).replace(/-+$/, '') || 'item';

function worktreesRoot() {
  const appHome = process.env.HERDR_APP_HOME || `${homedir()}/.config/herdr-app`;
  let dir = '~/.herdr/worktrees';
  try { dir = JSON.parse(readFileSync(`${appHome}/settings.json`, 'utf8'))?.worktrees?.directory || dir; } catch {}
  return normPath(dir.trim().replace(/^~(?=[\\/]|$)/, normPath(homedir())));
}

function repoInfo(dir) {
  const common = must(['git', '-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  const list = must(['git', '-C', dir, 'worktree', 'list', '--porcelain']);
  const main = normPath(list.split(/\r?\n/)[0].replace(/^worktree /, ''));
  return { main, name: main.split('/').pop(), stateDir: `${normPath(common)}/herdr-flow` };
}

function loadState(repo, slug) {
  if (!slug) die('a work item slug is needed (see `list`)');
  const file = `${repo.stateDir}/${slug}.json`;
  if (!existsSync(file)) die(`no work item ${slug} in ${repo.main} (see \`list\`)`, 3);
  return { file, state: JSON.parse(readFileSync(file, 'utf8')) };
}

function saveState(file, state) {
  mkdirSync(file.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
}

const print = (v) => console.log(JSON.stringify(v, null, 2));

// ---------------------------------------------------------------- new

function defaultBranch(main, remote) {
  const r = run(['git', '-C', main, 'symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
  if (r.code === 0) return r.stdout.trim().replace(`${remote}/`, '');
  const gh = run(['gh', 'repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'], { cwd: main, timeout: 60 });
  if (gh.code === 0 && gh.stdout.trim()) return gh.stdout.trim();
  die(`can't tell ${remote}'s default branch; pass --base`, 1);
}

function cmdNew(opts, repo) {
  const branch = opts.branch || die('--branch is needed');
  const remote = opts.remote || 'origin';
  const slug = slugOf(branch);
  const file = `${repo.stateDir}/${slug}.json`;
  if (existsSync(file)) die(`work item ${slug} already exists: ${file}`, 1);
  if (PROTECTED_BRANCHES.has(branch)) die(`refusing to work on ${branch}`, 1);
  if (run(['git', 'check-ref-format', '--branch', branch]).code !== 0) die(`${branch} is not a valid branch name`, 1);
  const review = { mode: opts.review || 'agent', reviewers: (opts.reviewer || '').split(',').map((s) => s.trim()).filter(Boolean) };
  if (!['agent', 'online'].includes(review.mode)) die('--review is agent or online');
  if (review.mode === 'online' && !review.reviewers.length) die('--review online needs --reviewer LOGIN');

  const base = opts.base || defaultBranch(repo.main, remote);
  must(['git', '-C', repo.main, 'fetch', remote, base], { timeout: 300 });
  if (run(['git', '-C', repo.main, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0) {
    die(`branch ${branch} already exists here; pick a new name`, 1);
  }
  if (must(['git', '-C', repo.main, 'ls-remote', '--heads', remote, branch], { timeout: 60 })) {
    die(`branch ${branch} already exists on ${remote}; pick a new name`, 1);
  }

  const worktree = `${worktreesRoot()}/${repo.name}/${folderOf(branch)}`;
  if (existsSync(worktree)) die(`${worktree} already exists`, 1);
  // --no-track: an upstream of <remote>/<base> would make a bare `git push` aim at the base branch.
  must(['git', '-C', repo.main, 'worktree', 'add', '--no-track', '-b', branch, worktree, `${remote}/${base}`]);

  const state = { slug, branch, base, remote, repo: repo.main, worktree, review, space: null, pr: null, terminals: {}, created: new Date().toISOString() };
  saveState(file, state);

  if (!opts.noSetup) {
    // Setup output goes to stderr so stdout stays this command's JSON.
    const r = run(['sh', '-c', 'git-wta --setup "$1" .', 'sh', repo.main], { cwd: worktree, timeout: 1800, stdio: ['ignore', 2, 2] });
    state.setup = r.code === 0 ? 'ok' : `failed (exit ${r.code})`;
    saveState(file, state);
    if (r.code !== 0) {
      print({ ...state, error: 'git-wta --setup failed; see its output above. The worktree is kept; fix it or run cleanup --abandon.' });
      process.exit(1);
    }
  }

  if (!opts.noSpace) {
    const r = run(['herdr-app', 'do', 'space.new', '--name', slug, '--folder', worktree, '--focus', 'false']);
    try { state.space = JSON.parse(r.stdout).space ?? null; } catch {}
    if (!state.space) state.spaceError = (r.stderr || r.stdout).trim() || 'no space id returned';
    saveState(file, state);
  }
  print(state);
}

// ---------------------------------------------------------------- launch

export function agentArgv({ agent, model, mode, args = [], template }, message) {
  if (template) return [template, message];
  if (agent === 'opencode') return ['opencode', ...(model ? ['mini', '--model', model] : []), ...args, '--prompt', message];
  const pre = agent === 'codex' ? ['--no-daemon'] : agent === 'claude' && mode ? ['--permission-mode', mode] : [];
  return [agent, ...pre, ...(model ? ['--model', model] : []), ...args, message];
}

function cmdLaunch(opts, repo) {
  const { file, state } = loadState(repo, opts.slug);
  const role = opts.role;
  if (!['worker', 'reviewer'].includes(role)) die('--role is worker or reviewer');
  if (!opts.agent && !opts.template) die('--agent or --template is needed');
  if (!opts.messageFile) die('--message-file is needed');

  const message = fill(readFileSync(opts.messageFile, 'utf8'), state).trim();
  const left = message.match(/\{\{[A-Z_]+\}\}/g);
  if (left) die(`the message still has placeholders: ${[...new Set(left)].join(' ')}`);

  const mode = opts.mode ?? (opts.agent === 'claude' ? 'auto' : undefined);
  const argv = agentArgv({ agent: opts.agent, model: opts.model, mode, args: opts.args, template: opts.template }, message);
  const name = role === 'worker' ? state.slug : `${state.slug}-rv`;
  const hcArgs = ['run', '--bg', '--json', '--name', name, '--cwd', state.worktree,
    '--label', `flow.item=${state.slug}`, '--label', `flow.role=${role}`];
  if (state.space) hcArgs.push('--label', `herdr.space=${state.space}`);
  // The worker holds the work: it keeps running if this orchestrator's session ends.
  if (role === 'worker') hcArgs.push('--outlive-parent');
  const out = json(['hc', ...hcArgs, '--', ...argv], { timeout: 120 });
  state.terminals[role] = out.address ?? name;
  state[`${role}Agent`] = opts.template ? { template: opts.template } : { agent: opts.agent, model: opts.model ?? null };
  saveState(file, state);
  print({ role, address: state.terminals[role], name, hc: out });
}

function fill(text, state) {
  const vars = {
    SLUG: state.slug, BRANCH: state.branch, BASE: state.base, REMOTE: state.remote, WORKTREE: state.worktree,
    REPO: state.repo, ORCH: process.env.HC_TERMINAL_ID, PR: state.pr?.number, PR_URL: state.pr?.url, HEAD: state.pr?.head,
  };
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (vars[k] == null ? m : String(vars[k])));
}

// ---------------------------------------------------------------- status

const PR_FIELDS = 'number,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefName,headRefOid,'
  + 'baseRefName,statusCheckRollup,reviews,comments';

function fetchPr(state) {
  const sel = state.pr?.number ? String(state.pr.number) : state.branch;
  const r = run(['gh', 'pr', 'view', sel, '--json', PR_FIELDS], { cwd: state.repo, timeout: 60 });
  if (r.code !== 0) {
    if (/no pull requests found|could not resolve/i.test(r.stderr)) return null;
    throw new Error(`gh pr view ${sel} failed: ${r.stderr.trim()}`);
  }
  return JSON.parse(r.stdout);
}

const THREADS_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
reviewThreads(first:100){nodes{id isResolved isOutdated path line comments(first:1){nodes{author{login} body url}}}}}}}`;

function fetchThreads(state, pr) {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(pr.url);
  if (!m) return [];
  const out = json(['gh', 'api', 'graphql', '-f', `query=${THREADS_QUERY}`, '-f', `owner=${m[1]}`, '-f', `name=${m[2]}`,
    '-F', `number=${m[3]}`], { cwd: state.repo, timeout: 60 });
  return out.data.repository.pullRequest.reviewThreads.nodes.map((t) => ({
    id: t.id, isResolved: t.isResolved, isOutdated: t.isOutdated, path: t.path, line: t.line,
    author: t.comments.nodes[0]?.author?.login ?? null, body: t.comments.nodes[0]?.body ?? '', url: t.comments.nodes[0]?.url ?? null,
  }));
}

function workerState(state) {
  const addr = state.terminals?.worker;
  if (!addr) return null;
  const r = run(['hc', 'get', addr, '--json']);
  if (r.code !== 0) return { address: addr, state: 'gone' };
  const t = JSON.parse(r.stdout);
  return { address: addr, state: t.state, status: t.status ?? null };
}

function localState(state) {
  if (!existsSync(state.worktree)) return null;
  const dirty = must(['git', '-C', state.worktree, 'status', '--porcelain']) !== '';
  const head = must(['git', '-C', state.worktree, 'rev-parse', 'HEAD']);
  return { dirty, head };
}

const normLogin = (s) => String(s ?? '').toLowerCase().replace(/^@/, '').replace(/\[bot\]$/, '');

export function classifyCheck(c) {
  if (c.__typename === 'StatusContext' || 'state' in c && !('status' in c)) {
    const s = c.state;
    const out = s === 'SUCCESS' ? 'pass' : s === 'PENDING' || s === 'EXPECTED' ? 'pending' : 'fail';
    return { name: c.context, result: out, url: c.targetUrl ?? null };
  }
  if (c.status !== 'COMPLETED') return { name: c.name, result: 'pending', url: c.detailsUrl ?? null };
  const pass = ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion);
  return { name: c.name, result: pass ? 'pass' : 'fail', conclusion: c.conclusion, url: c.detailsUrl ?? null, workflow: c.workflowName ?? null };
}

// The PR's state as problems the worker must fix, things to wait for, and the verdict:
// no_pr | wait | fix | blocked | ready | merged | closed.
export function evaluate({ pr, threads = [], review = { mode: 'agent', reviewers: [] }, worker = null, local = null }) {
  const problems = [];
  const waiting = [];
  const needsUser = [];
  const busy = worker?.state === 'live' && worker.status === 'working';
  if (worker?.status === 'blocked' || worker?.status === 'error') {
    needsUser.push({ kind: `worker_${worker.status}`, detail: `the worker (${worker.address}) is ${worker.status}: read its screen` });
  }
  if (busy) waiting.push({ kind: 'worker_busy', detail: `the worker (${worker.address}) is working` });

  if (!pr) {
    return { verdict: needsUser.length ? 'blocked' : 'no_pr', problems, waiting, needsUser, worker, local };
  }
  const base = { number: pr.number, url: pr.url, head: pr.headRefOid, state: pr.state };
  if (pr.state === 'MERGED') return { verdict: 'merged', pr: base };
  if (pr.state === 'CLOSED') return { verdict: 'closed', pr: base };

  // Work the worker hasn't pushed yet: a problem once it has stopped, something to wait for while it works.
  const ownWork = (kind, detail) => (busy ? waiting : problems).push({ kind, detail });
  if (pr.isDraft) ownWork('draft', 'the PR is a draft: mark it ready with `gh pr ready` once the work is done');
  if (local?.dirty) ownWork('uncommitted', 'the worktree has uncommitted changes: commit and push them, or discard them');
  if (local && local.head !== pr.headRefOid) {
    ownWork('out_of_sync', `the worktree's HEAD ${local.head.slice(0, 9)} is not the PR head ${pr.headRefOid.slice(0, 9)}: push, or pull what was pushed to the PR`);
  }

  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') {
    problems.push({ kind: 'conflicts', detail: `the PR conflicts with ${pr.baseRefName}` });
  } else if (pr.mergeStateStatus === 'BEHIND') {
    problems.push({ kind: 'behind', detail: `the PR is behind ${pr.baseRefName}, which must be merged in first` });
  } else if (pr.mergeable === 'UNKNOWN') {
    waiting.push({ kind: 'mergeable_unknown', detail: 'GitHub is still computing mergeability' });
  }

  const checks = (pr.statusCheckRollup ?? []).map(classifyCheck);
  const failing = checks.filter((c) => c.result === 'fail');
  const pending = checks.filter((c) => c.result === 'pending');
  if (failing.length) problems.push({ kind: 'ci_failing', detail: `${failing.length} check(s) failing`, checks: failing });
  if (pending.length) waiting.push({ kind: 'ci_pending', detail: `${pending.length} check(s) running`, checks: pending.map((c) => c.name) });

  const open = threads.filter((t) => !t.isResolved);
  if (open.length) {
    problems.push({
      kind: 'review_threads', detail: `${open.length} unresolved review thread(s)`,
      threads: open.map((t) => ({ id: t.id, author: t.author, path: t.path, line: t.line, outdated: t.isOutdated, url: t.url, body: t.body.slice(0, 400) })),
    });
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    problems.push({ kind: 'changes_requested', detail: 'a reviewer requested changes; address them, then ask them to re-review' });
  }

  let reviewInfo;
  if (review.mode === 'online') {
    const by = (login) => review.reviewers.some((r) => normLogin(login).startsWith(normLogin(r)));
    const acts = [
      ...(pr.reviews ?? []).filter((r) => by(r.author?.login)).map((r) => ({ at: r.submittedAt, state: r.state, commit: r.commit?.oid ?? null })),
      ...(pr.comments ?? []).filter((c) => by(c.author?.login)).map((c) => ({ at: c.createdAt, state: 'COMMENT', commit: null })),
    ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const last = acts.at(-1);
    const lastReview = acts.filter((a) => a.commit).at(-1);
    reviewInfo = { mode: 'online', reviewers: review.reviewers, count: acts.length, last: last ?? null, onHead: lastReview?.commit === pr.headRefOid };
    if (!last) waiting.push({ kind: 'needs_review', detail: `no review yet from ${review.reviewers.join(', ')}` });
  } else {
    const marks = [
      ...(pr.reviews ?? []).map((r) => ({ at: r.submittedAt, body: r.body, url: r.url ?? null })),
      ...(pr.comments ?? []).map((c) => ({ at: c.createdAt, body: c.body, url: c.url ?? null })),
    ].map((x) => ({ ...x, m: AGENT_MARKER.exec(x.body ?? '') })).filter((x) => x.m)
      .map((x) => ({ at: x.at, head: x.m[1].toLowerCase(), verdict: x.m[2].toLowerCase(), url: x.url }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const last = marks.at(-1);
    const onHead = !!last && pr.headRefOid.toLowerCase().startsWith(last.head);
    reviewInfo = { mode: 'agent', rounds: marks.length, last: last ?? null, onHead };
    if (!last) waiting.push({ kind: 'needs_review', detail: 'no agent review yet' });
    else if (!onHead) waiting.push({ kind: 'needs_review', detail: `the last review was of ${last.head.slice(0, 9)}, not the head`, stale: true });
    else if (last.verdict === 'changes') problems.push({ kind: 'review_changes', detail: 'the reviewer asked for changes', url: last.url });
  }

  if (!problems.length && !waiting.length && !needsUser.length && pr.mergeStateStatus === 'BLOCKED') {
    needsUser.push({ kind: 'protected', detail: `GitHub blocks the merge (review decision: ${pr.reviewDecision || 'none'}); branch protection needs something this flow can't give, such as an approval` });
  }
  const verdict = needsUser.length ? 'blocked' : problems.length ? 'fix' : waiting.length ? 'wait' : 'ready';
  return {
    verdict, pr: { ...base, isDraft: pr.isDraft, mergeable: pr.mergeable, mergeStateStatus: pr.mergeStateStatus, reviewDecision: pr.reviewDecision },
    problems, waiting, needsUser, review: reviewInfo,
    checks: { total: checks.length, failing: failing.length, pending: pending.length },
    worker, local,
  };
}

function assess(state) {
  const pr = fetchPr(state);
  const threads = pr && pr.state === 'OPEN' ? fetchThreads(state, pr) : [];
  return evaluate({ pr, threads, review: state.review, worker: workerState(state), local: localState(state) });
}

function recordPr(file, state, result) {
  if (!result.pr) return;
  const pr = { number: result.pr.number, url: result.pr.url, head: result.pr.head };
  if (JSON.stringify(pr) !== JSON.stringify(state.pr)) {
    state.pr = pr;
    saveState(file, state);
  }
}

function cmdStatus(opts, repo) {
  const { file, state } = loadState(repo, opts.slug);
  const result = assess(state);
  recordPr(file, state, result);
  print({ slug: state.slug, branch: state.branch, worktree: state.worktree, terminals: state.terminals, ...result });
}

const fingerprint = (s) => JSON.stringify({
  v: s.verdict, head: s.pr?.head, p: (s.problems ?? []).map((x) => [x.kind, x.threads?.length ?? x.checks?.length ?? 0]),
  w: (s.waiting ?? []).map((x) => x.kind), r: s.review?.rounds ?? s.review?.count ?? 0,
});

async function cmdWatch(opts, repo) {
  const { file, state } = loadState(repo, opts.slug);
  const interval = Number(opts.interval ?? 60) * 1000;
  const deadline = Date.now() + Number(opts.timeout ?? 1800) * 1000;
  let result = assess(state);
  const first = fingerprint(result);
  while (result.verdict === 'wait' && fingerprint(result) === first && Date.now() + interval < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    try { result = assess(state); } catch (e) { console.error(String(e.message ?? e)); }
  }
  recordPr(file, state, result);
  print({ slug: state.slug, ...result });
  if (result.verdict === 'wait' && fingerprint(result) === first) process.exit(124);
}

// ---------------------------------------------------------------- merge

function cmdMerge(opts, repo) {
  const { file, state } = loadState(repo, opts.slug);
  const result = assess(state);
  recordPr(file, state, result);
  if (result.verdict !== 'ready') {
    print({ merged: false, why: `status is ${result.verdict}, not ready`, ...result });
    process.exit(1);
  }
  // --match-head-commit: nothing pushed after this check gets merged unseen.
  const r = run(['gh', 'pr', 'merge', String(result.pr.number), '--squash', '--match-head-commit', result.pr.head], { cwd: state.repo, timeout: 120 });
  const after = fetchPr(state);
  print({ merged: after?.state === 'MERGED', pr: result.pr.url, output: (r.stdout + r.stderr).trim() });
  if (after?.state !== 'MERGED') process.exit(1);
}

// ---------------------------------------------------------------- cleanup

function cmdCleanup(opts, repo) {
  const { file, state } = loadState(repo, opts.slug);
  const steps = [];
  const step = (what, r) => {
    steps.push({ what, ok: r.code === 0, ...(r.code === 0 ? {} : { error: (r.stderr || r.stdout).trim() }) });
    return r.code === 0;
  };
  const stop = (why) => {
    print({ cleaned: false, why, steps });
    process.exit(1);
  };

  const pr = fetchPr(state);
  if (pr?.state === 'OPEN') stop('the PR is still open: merge or close it first');
  if (pr?.state !== 'MERGED' && !opts.abandon) stop(`the PR is ${pr ? pr.state.toLowerCase() : 'not opened'}; pass --abandon to clean up anyway`);

  const git = (...a) => run(['git', '-C', state.repo, ...a], { timeout: 120 });
  const branchSha = git('rev-parse', '--verify', '--quiet', `refs/heads/${state.branch}`).stdout.trim();
  const mine = json(['hc', 'ls', '--all', '--json', '--label', `flow.item=${state.slug}`]).terminals ?? [];
  let space = null;
  if (state.space) {
    try { space = JSON.parse(run(['herdr-app', 'ls']).stdout).spaces.find((s) => s.id === state.space) ?? null; } catch {}
  }

  // Every check runs before anything is ended or removed, so a stop leaves the item as it was.
  if (!opts.force) {
    const wt = existsSync(state.worktree) ? run(['git', '-C', state.worktree, 'status', '--porcelain']) : null;
    if (wt?.code === 0 && wt.stdout.trim()) stop('the worktree has uncommitted or untracked files; pass --force to drop them');
    if (branchSha && pr && branchSha !== pr.headRefOid) {
      git('fetch', state.remote, `refs/pull/${pr.number}/head`);
      if (git('merge-base', '--is-ancestor', branchSha, pr.headRefOid).code !== 0) {
        stop(`${state.branch} has commits that are not in PR #${pr.number}; pass --force to drop them`);
      }
    }
    if (branchSha && !pr && git('rev-list', '--count', branchSha, '--not', '--remotes').stdout.trim() !== '0') {
      stop(`${state.branch} has commits on no remote; pass --force to drop them`);
    }
    const ours = new Set([...mine.map((t) => t.address), ...(space?.tabs ?? []).flatMap((t) => t.terminals.map((x) => x.terminal))]);
    const others = (json(['hc', 'ls', '--json']).terminals ?? [])
      .filter((t) => !t.address.includes('/') && t.state === 'live' && !ours.has(t.address) && t.cwd && isInside(t.cwd, state.worktree));
    if (others.length) stop(`other live terminals use the worktree: ${others.map((t) => t.address).join(', ')}; end them or pass --force`);
  }

  for (const t of mine) {
    if (t.state === 'live') step(`hc kill ${t.address}`, run(['hc', 'kill', t.address]));
    step(`hc rm ${t.address}`, run(['hc', 'rm', t.address]));
  }
  if (space && step(`close space ${state.slug}`, run(['herdr-app', 'do', 'space.close', '--id', state.space, '--confirmed', 'true']))) {
    // Closing ends the space's own terminals (its first tab's shell); their records stay until removed.
    for (const t of space.tabs.flatMap((tab) => tab.terminals.map((x) => x.terminal))) {
      if (!mine.some((m) => m.address === t)) step(`hc rm ${t}`, run(['hc', 'rm', t]));
    }
  }

  if (existsSync(state.worktree)) {
    if (existsSync(`${state.worktree}/Cargo.toml`) && run(['mbx', '--version']).code === 0) {
      step(`mbx clean ${state.worktree}`, run(['mbx', 'clean', state.worktree], { timeout: 300 }));
    }
    const rm = ['worktree', 'remove', ...(opts.force ? ['--force'] : []), state.worktree];
    if (!step(`git ${rm.join(' ')}`, git(...rm))) stop('the worktree was not removed; see the error');
  } else {
    step('git worktree prune', git('worktree', 'prune'));
  }

  if (branchSha) step(`git branch -D ${state.branch}`, git('branch', '-D', state.branch));

  const remoteSha = git('ls-remote', '--heads', state.remote, state.branch).stdout.trim().split(/\s+/)[0];
  if (remoteSha) {
    const safe = !pr || remoteSha === pr.headRefOid || opts.force;
    if (safe) step(`git push ${state.remote} --delete ${state.branch}`, git('push', state.remote, '--delete', state.branch));
    else steps.push({ what: `kept ${state.remote}/${state.branch}`, ok: false, error: `it has commits after the PR head; delete it by hand if they don't matter` });
  }

  rmSync(file, { force: true });
  print({ cleaned: steps.every((s) => s.ok), steps });
}

function cmdList(repo) {
  const dir = repo.stateDir;
  const items = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')))
    .map((s) => ({ slug: s.slug, branch: s.branch, pr: s.pr?.url ?? null, worktree: s.worktree, review: s.review.mode, terminals: s.terminals })) : [];
  print(items);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.cmd || opts.cmd === '-h' || opts.cmd === '--help') { console.log(USAGE); process.exit(opts.cmd ? 0 : 2); }
  const repo = repoInfo(opts.repo || process.cwd());
  switch (opts.cmd) {
    case 'new': return cmdNew(opts, repo);
    case 'launch': return cmdLaunch(opts, repo);
    case 'status': return cmdStatus(opts, repo);
    case 'watch': return cmdWatch(opts, repo);
    case 'merge': return cmdMerge(opts, repo);
    case 'cleanup': return cmdCleanup(opts, repo);
    case 'list': return cmdList(repo);
    default: die(`unknown command: ${opts.cmd}\n${USAGE}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => die(String(e?.message ?? e), 1));
}
