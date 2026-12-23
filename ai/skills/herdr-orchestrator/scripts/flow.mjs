#!/usr/bin/env node
// Deterministic steps of the herdr-orchestrator skill: make a work item's worktree, launch its agents in hc, read its PR's
// state, squash merge it, keep the base branch's checkout current, and clean it all up. The judgment between those
// steps is in ../SKILL.md.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const USAGE = `usage: bun flow.mjs <command> [options]

  new --branch NAME [--base BRANCH] [--remote NAME] [--review agent|online] [--reviewer LOGIN[,LOGIN]]
      [--no-space] [--no-setup]
      Make the work item: a worktree on a new branch from <remote>/<base>, set up with
      \`git-wta --setup <repo> .\`. Also checks that a program started by hc can reach the remote with
      git (agentGit in the output). --no-space: keep its agents out of the Herdr window.
  launch SLUG --role worker|reviewer (--agent NAME [--model M] [--mode M] [--arg A]... | --template NAME)
      [--task-file FILE] [--message-file FILE] [--user-terminal ID]
      Start the worker or reviewer agent in the worktree, in hc, as a tab of the item's Herdr space
      (the first agent opens the space). Its first message is
      references/<role>.md, filled in. --task-file: the task, for the worker (needed) and kept for
      the reviewer. --message-file: a whole first message of your own, in place of the reference.
      --user-terminal: where the worker asks for user action without hc-inbox (default: HC_TERMINAL_ID).
      Reports still go to the launching terminal. A claude agent's worktree is first marked trusted
      in ~/.claude.json, so its folder-trust dialog can't hold the first message. An agy agent runs
      with --no-server, --add-dir on the common .git folder, and session --settings that trust the
      worktree, skip plan review, and allow hc, git, gh and common dev tools (plus a deny on writing
      the worktree and repo for a reviewer). --mode: claude's --permission-mode (default auto), omp's
      --approval-mode (default yolo) or agy's --mode (default auto).
  status SLUG      The PR's state and what to do next, as JSON.
  watch SLUG [--interval S] [--timeout S]
      Re-check every S seconds (default 60) until there is something to act on or the state changes;
      exits 124 after --timeout (default 1800).
  merge SLUG --user-approved
      Squash merge the PR, only when status says ready and the user has said to merge this PR:
      --user-approved is required. Also does what "sync" does, for the item's base branch.
  sync [--base BRANCH] [--remote NAME]
      Fetch <remote>/<base> (default: the default branch) and fast-forward the worktree that has it checked
      out, when that is safe: no uncommitted changes, no commits of its own. Skips anything else and says
      why. --base: usually the base of the items you are running.
  cleanup SLUG [--abandon] [--force]
      Once the PR is merged: end the item's terminals, close its space, remove the worktree, and
      delete the local and remote branch. --abandon: the PR is closed or was never opened.
  list             The work items of this repo.

  --repo PATH      the base repo (default: the current folder)`;

const PROTECTED_BRANCHES = new Set(['main', 'master', 'develop', 'trunk']);
const AGENT_MARKER = /<!--\s*herdr-flow-review\s+head=([0-9a-f]{7,40})\s+verdict=(pass|changes)\s*-->/i;
const REFERENCES = new URL('../references/', import.meta.url);
const NO_TASK = 'The orchestrator recorded no task text: take the intent from the PR description.';

function die(msg, code = 2) {
  console.error(msg);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { cmd: argv[0], slug: null, args: [] };
  const multi = new Set(['--arg']);
  const flags = new Set(['--no-space', '--no-setup', '--abandon', '--force', '--user-approved']);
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

function run(argv, { cwd, timeout = 120, stdio, env } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd, encoding: 'utf8', timeout: timeout * 1000, windowsHide: true, maxBuffer: 64 << 20, stdio,
    ...(env ? { env: { ...process.env, ...env } } : {}),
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
  const common = normPath(must(['git', '-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir']));
  const list = must(['git', '-C', dir, 'worktree', 'list', '--porcelain']);
  const main = normPath(list.split(/\r?\n/)[0].replace(/^worktree /, ''));
  return { main, common, name: main.split('/').pop(), stateDir: `${common}/herdr-flow` };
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

// The remote's default branch, or null when it can't be told: sync reports that, `new` insists on an answer.
function remoteDefaultBranch(main, remote) {
  const r = run(['git', '-C', main, 'symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
  if (r.code === 0) return r.stdout.trim().replace(`${remote}/`, '');
  const gh = run(['gh', 'repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'], { cwd: main, timeout: 60 });
  return gh.code === 0 && gh.stdout.trim() ? gh.stdout.trim() : null;
}

function defaultBranch(main, remote) {
  const branch = remoteDefaultBranch(main, remote);
  if (!branch) die(`can't tell ${remote}'s default branch; pass --base`, 1);
  return branch;
}

// An agent runs with hc's environment, not this shell's: if hc can't reach the remote with git there, the worker's
// `git push` will fail.
function agentGitAccess(worktree, remote, base) {
  const r = run(['hc', 'exec', '--cwd', worktree, '--timeout', '60',
    '--', 'git', 'ls-remote', '--exit-code', '--heads', remote, base], { timeout: 90 });
  if (r.code === 0) return { ok: true };
  const error = (r.stderr || r.stdout).trim().split(/\r?\n/).slice(0, 2).join(' ') || `exit ${r.code}`;
  return { ok: false, error, note: `a program started by hc can't reach ${remote} with git, so the worker can't push: fix hc's environment (hc exec -- ssh-add -l) before launching it` };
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
  const fetched = run(['git', '-C', repo.main, 'fetch', remote, base], { timeout: 300 });
  if (fetched.code !== 0) {
    const why = (fetched.stderr || fetched.stdout).trim();
    const auth = /permission denied|authentication failed|could not read from remote/i.test(why);
    die(`git -C ${repo.main} fetch ${remote} ${base} failed: ${why}${auth ? '\nif git works in the user\'s shell, hc\'s environment has no working SSH agent: fix the login shell hc reads (e.g. ~/.zshenv) and run `hc server restart --fresh`' : ''}`, 1);
  }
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

  const state = { slug, branch, base, remote, repo: repo.main, worktree, review, space: opts.noSpace ? null : newSpaceId(), pr: null, terminals: {}, created: new Date().toISOString() };
  saveState(file, state);
  state.agentGit = agentGitAccess(worktree, remote, base);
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

  print(state);
}

// ---------------------------------------------------------------- space

// `space.new` always starts a terminal of its own, a shell nobody uses. Herdr makes a space for a `herdr.space` label
// whose id it doesn't know, so the item gets an id here and its first agent's terminal opens the space.
const newSpaceId = () => `sp${randomBytes(16).toString('hex')}`;

function findSpace(id) {
  try { return JSON.parse(run(['herdr-app', 'ls']).stdout).spaces.find((s) => s.id === id) ?? null; } catch { return null; }
}

const spaceIsGone = (r) => r.code !== 0 && /no space \\?"/.test(r.stderr + r.stdout);

// The space shows up a moment after the terminal that opens it. Returns why it couldn't be named, or null.
export function nameSpace(id, name, { exec = run, tries = 20, delay = 250 } = {}) {
  for (let i = 1; ; i++) {
    const r = exec(['herdr-app', 'do', 'space.rename', '--id', id, '--name', name]);
    if (r.code === 0) return null;
    if (!spaceIsGone(r) || i >= tries) return (r.stderr || r.stdout).trim() || `exit ${r.code}`;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
  }
}

// ---------------------------------------------------------------- launch

const AGY_REVIEWER_COMMANDS = [
  'hc', 'hc-inbox-cli', 'git', 'gh',
  'command', 'which', 'type', 'test', 'true', 'false', 'echo', 'printf',
  'cat', 'head', 'tail', 'sed', 'awk', 'wc', 'diff', 'jq', 'rg', 'fd', 'find', 'grep', 'ls', 'pwd', 'mktemp',
].map((c) => `command(${c})`);

const AGY_WORKER_COMMANDS = [
  'command(*)',
  ...AGY_REVIEWER_COMMANDS,
  ...([
    'git-wta', 'tee', 'mkdir', 'cp', 'mv', 'chmod', 'touch', 'curl',
    'mise', 'bun', 'bunx', 'node', 'npm', 'npx', 'pnpm', 'yarn', 'deno',
    'cargo', 'rustc', 'rustup', 'go', 'python', 'python3', 'uv', 'pytest', 'pip', 'poetry',
    'make', 'just', 'cmake', 'ninja', 'gradle', 'mvn', 'dotnet', 'swift', 'xcodebuild', 'zig',
  ].map((c) => `command(${c})`)),
];

function expandPaths(paths) {
  return [...new Set(paths.filter(Boolean).flatMap((p) => [normPath(p), normPath(realPathOr(p))]))];
}

// Interactive agy attaches to a shared local server by default, which drops session-only --settings and flag overrides
// in favor of disk settings.json, so launch passes --no-server. A linked worktree's common .git dir lives outside the
// worktree (and auto mode sandboxes terminal writes to workspace roots), while org ceilings can strip wildcard grants
// and clamp --dangerously-skip-permissions to auto mode; explicit session settings and --add-dir cover both.
export function agySettings(dir, role, { gitDir, repo } = {}) {
  const dirs = expandPaths([dir, gitDir, repo]);
  const writeDirs = expandPaths([dir, gitDir]);
  const readOnlyDirs = expandPaths([repo]).filter((d) => !writeDirs.includes(d));
  const tempDirs = expandPaths([...(process.platform === 'win32' ? [] : ['/tmp']), tmpdir()]);
  const isReviewer = role === 'reviewer';
  const fileAllows = isReviewer
    ? [...dirs.map((d) => `read_file(${d})`), ...tempDirs.flatMap((d) => [`read_file(${d})`, `write_file(${d})`])]
    : [
        ...writeDirs.flatMap((d) => [`read_file(${d})`, `write_file(${d})`]),
        ...readOnlyDirs.map((d) => `read_file(${d})`),
        ...tempDirs.flatMap((d) => [`read_file(${d})`, `write_file(${d})`]),
      ];
  return {
    trustedWorkspaces: dirs,
    artifactReviewPolicy: 'always-proceed',
    allowNonWorkspaceAccess: true,
    toolPermission: 'always-proceed',
    permissions: {
      allow: [...(isReviewer ? AGY_REVIEWER_COMMANDS : AGY_WORKER_COMMANDS), ...fileAllows],
      ...(isReviewer ? { deny: dirs.map((d) => `write_file(${d})`) } : {}),
    },
  };
}

function realPathOr(dir) {
  try { return realpathSync(dir); } catch { return dir; }
}

export function agentArgv({ agent, model, mode, args = [], template, cwd, gitDir, repo, role }, message) {
  if (template) return [template, message];
  if (agent === 'opencode') return ['opencode', ...(model ? ['mini', '--model', model] : []), ...args, '--prompt', message];
  if (agent === 'agy') {
    const ownSettings = args.some((a) => a === '--settings' || a.startsWith('--settings='));
    const ownServer = args.some((a) => a === '--server' || a === '--no-server' || a.startsWith('--no-server='));
    const hasGitDir = args.some((a, i) => a === `--add-dir=${gitDir}` || (a === '--add-dir' && args[i + 1] === gitDir));
    const addGitDir = Boolean(gitDir && !hasGitDir && (!cwd || (!isInside(gitDir, cwd) && !isInside(realPathOr(gitDir), realPathOr(cwd)))));
    return ['agy', ...(ownServer ? [] : ['--no-server']), '--dangerously-skip-permissions',
      ...(mode ? ['--mode', mode] : []),
      ...(addGitDir ? ['--add-dir', gitDir] : []),
      ...(ownSettings || !cwd ? [] : ['--settings', JSON.stringify(agySettings(cwd, role, { gitDir, repo }))]),
      ...(model ? ['--model', model] : []), ...args, '-i', message];
  }
  // pi asks whether to trust a folder it hasn't seen, and a new worktree is one: unanswered, the first message is lost.
  const trust = agent === 'pi' && !args.some((a) => ['--approve', '-a', '--no-approve', '-na'].includes(a));
  const pre = agent === 'codex' ? ['--no-daemon']
    : agent === 'claude' && mode ? ['--permission-mode', mode]
    : agent === 'omp' && mode ? ['--approval-mode', mode]
    : trust ? ['--approve'] : [];
  return [agent, ...pre, ...(model ? ['--model', model] : []), ...args, message];
}

// Claude Code holds the first message behind a folder-trust dialog that no flag turns off, so a new worktree needs the
// answer written into its own per-folder record first: that is the switch Claude's changelog names. Claude asks about
// the real path, and a worktree can be reached under either spelling, so both get the answer.
const claudeConfig = () => process.env.CLAUDE_CONFIG_DIR
  ? `${process.env.CLAUDE_CONFIG_DIR}/.claude.json`
  : `${homedir()}/.claude.json`;

export function trustClaudeFolder(dir, config = claudeConfig()) {
  let file = config;
  try { file = realpathSync(config); } catch { /* the config may not exist yet: write where it was named */ }
  if (!existsSync(file)) return `${file} is missing, so Claude Code may ask whether to trust ${dir}`;
  let data, mode;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
    mode = statSync(file).mode;
  } catch (e) {
    return `can't read ${file}: ${e.message}`;
  }
  let real = dir;
  try { real = realpathSync(dir); } catch { /* keep the path as given */ }
  const projects = (data.projects ??= {});
  const wanted = [...new Set([real, dir])].filter((k) => projects[k]?.hasTrustDialogAccepted !== true);
  if (!wanted.length) return null;
  for (const key of wanted) projects[key] = { ...projects[key], hasTrustDialogAccepted: true };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: mode & 0o777 });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    return `can't write ${file}: ${e.message}`;
  }
  return null;
}

export function launchTerminals(orch, userTerminal = orch) {
  if (!orch) throw new Error('HC_TERMINAL_ID is not set: launch from inside herdr-core, so the agent can report to you');
  if (userTerminal !== orch && !/^t[a-z0-9]+$/.test(userTerminal)) throw new Error('--user-terminal needs a Herdr terminal ID, e.g. t5');
  return { ORCH: orch, USER_TERMINAL: userTerminal, NOTIFY_ORCH: userTerminal === orch ? null : orch };
}

export function agentHcArgs(state, role, name) {
  const args = ['run', '--bg', '--json', '--no-notify', '--name', name, '--cwd', state.worktree,
    '--label', `flow.item=${state.slug}`, '--label', `flow.role=${role}`];
  if (state.space) args.push('--label', `herdr.space=${state.space}`);
  // The worker holds the work and the reviewer its context: both keep running if this orchestrator's session ends.
  args.push('--outlive-parent');
  return args;
}

// {{NAME}} becomes its value; a {{#NAME}}...{{/NAME}} block stays only when NAME has one. {{TASK}} goes in last and
// as it is, so braces in the task's own text are never read as placeholders.
export function buildMessage(template, vars, task) {
  const text = template
    .replace(/\{\{#([A-Z_]+)\}\}\n?([\s\S]*?)\{\{\/\1\}\}\n?/g, (_, k, body) => (vars[k] == null ? '' : body))
    .replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (vars[k] == null ? m : String(vars[k])));
  const left = text.replaceAll('{{TASK}}', '').match(/\{\{[#/]?[A-Z_]+\}\}/g);
  if (left) throw new Error(`the message still has placeholders: ${[...new Set(left)].join(' ')}`);
  if (text.includes('{{TASK}}') && !task) throw new Error('the message needs the task: pass --task-file');
  return text.replaceAll('{{TASK}}', () => task).trim();
}

function cmdLaunch(opts, repo) {
  const { file, state } = loadState(repo, opts.slug);
  const role = opts.role;
  if (!['worker', 'reviewer'].includes(role)) die('--role is worker or reviewer');
  if (!opts.agent && !opts.template) die('--agent or --template is needed');
  const terminals = launchTerminals(process.env.HC_TERMINAL_ID, opts.userTerminal);

  if (role === 'reviewer') {
    const pr = fetchPr(state);
    if (pr?.state !== 'OPEN') die(`no open PR for ${state.branch}: the reviewer needs one to review`, 1);
    state.pr = { number: pr.number, url: pr.url, head: pr.headRefOid };
  }
  const taskFile = `${repo.stateDir}/${state.slug}.task.md`;
  if (opts.taskFile) writeFileSync(taskFile, readFileSync(opts.taskFile, 'utf8').trim() + '\n');
  const task = existsSync(taskFile) ? readFileSync(taskFile, 'utf8').trim() : role === 'reviewer' ? NO_TASK : null;
  const template = readFileSync(opts.messageFile ?? new URL(`${role}.md`, REFERENCES), 'utf8');
  const vars = {
    SLUG: state.slug, BRANCH: state.branch, BASE: state.base, REMOTE: state.remote, WORKTREE: state.worktree, REPO: state.repo,
    ...terminals, PR: state.pr?.number, PR_URL: state.pr?.url, HEAD: state.pr?.head,
  };
  // The worker reads this only when hc-inbox is unavailable, so it stays out of the first message. It is staged before
  // the agent starts and moved into place only once it has, so a failed launch never changes a running worker's routing.
  if (role === 'worker') vars.USER_FALLBACK = `${repo.stateDir}/${state.slug}.user-terminal.md`;
  const message = buildMessage(template, vars, task);
  const fallback = role === 'worker'
    ? buildMessage(readFileSync(new URL('worker-user-terminal.md', REFERENCES), 'utf8'), vars, null) + '\n'
    : null;
  const warnings = [];
  if (role === 'worker' && !message.includes(terminals.ORCH)) {
    warnings.push(`the message never names you (${terminals.ORCH}), so the worker won't report: pass the task with --task-file to wrap it in references/worker.md`);
  }
  if (role === 'worker' && state.agentGit?.ok === false) warnings.push(state.agentGit.note);

  // Nobody is at the agent's screen to approve its tool calls. omp has no folder-trust prompt, only tool approval.
  const mode = opts.mode ?? { claude: 'auto', omp: 'yolo', agy: 'auto' }[opts.agent];
  const argv = agentArgv({
    agent: opts.agent, model: opts.model, mode, args: opts.args, template: opts.template,
    cwd: state.worktree, gitDir: repo.common, repo: state.repo, role,
  }, message);
  const name = role === 'worker' ? state.slug : `${state.slug}-rv`;
  if (opts.agent === 'claude' && !opts.template) {
    const untrusted = trustClaudeFolder(state.worktree);
    if (untrusted) warnings.push(`${untrusted}: its first message waits behind Claude Code's folder-trust question; the user answers it on its screen (on 2.1.345: \`hc keys ${name} down enter\`)`);
  }
  const hcArgs = agentHcArgs(state, role, name);
  const opensSpace = state.space && !findSpace(state.space);
  const staged = fallback && `${vars.USER_FALLBACK}.${randomBytes(4).toString('hex')}.tmp`;
  if (staged) writeFileSync(staged, fallback);
  let out;
  try {
    out = json(['hc', ...hcArgs, '--', ...argv], { timeout: 120 });
  } catch (e) {
    if (staged) rmSync(staged, { force: true });
    throw e;
  }
  if (staged) renameSync(staged, vars.USER_FALLBACK);
  state.terminals[role] = out.address ?? name;
  state[`${role}Agent`] = opts.template ? { template: opts.template } : { agent: opts.agent, model: opts.model ?? null };
  saveState(file, state);
  const unnamed = opensSpace ? nameSpace(state.space, state.slug) : null;
  if (unnamed) warnings.push(`the agent is running, but its Herdr space could not be named ${state.slug}: ${unnamed}`);
  print({ role, address: state.terminals[role], name, ...(warnings.length ? { warnings } : {}), hc: out });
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

// The reviews come from here too: `gh pr view --json reviews` has no URL for a review.
const REVIEW_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
reviewThreads(first:100){nodes{id isResolved isOutdated path line comments(first:30){nodes{author{login} body url pullRequestReview{url}}}}}
reviews(last:100){nodes{url body state submittedAt author{login} commit{oid}}}}}}`;

export function reviewData(pullRequest) {
  const threads = pullRequest.reviewThreads.nodes.map((t) => {
    const [first, ...rest] = t.comments.nodes;
    return {
      id: t.id, isResolved: t.isResolved, isOutdated: t.isOutdated, path: t.path, line: t.line,
      author: first?.author?.login ?? null, body: first?.body ?? '', url: first?.url ?? null, review: first?.pullRequestReview?.url ?? null,
      replies: rest.map((c) => ({ author: c.author?.login ?? null, body: c.body ?? '' })),
    };
  });
  return { threads, reviews: pullRequest.reviews.nodes };
}

function fetchReviewData(state, pr) {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(pr.url);
  if (!m) return { threads: [], reviews: null };
  const out = json(['gh', 'api', 'graphql', '-f', `query=${REVIEW_QUERY}`, '-f', `owner=${m[1]}`, '-f', `name=${m[2]}`,
    '-F', `number=${m[3]}`], { cwd: state.repo, timeout: 60 });
  return reviewData(out.data.repository.pullRequest);
}

// `hc get` gives an agent's status as { app, state, msg }; `hc ls` and plain programs give a string or nothing.
export const statusOf = (status) => (status && typeof status === 'object' ? status.state ?? null : status ?? null);

function workerState(state) {
  const addr = state.terminals?.worker;
  if (!addr) return null;
  const r = run(['hc', 'get', addr, '--json']);
  if (r.code !== 0) return { address: addr, state: 'gone' };
  const t = JSON.parse(r.stdout);
  return { address: addr, state: t.state, status: statusOf(t.status) };
}

function localState(state) {
  if (!existsSync(state.worktree)) return null;
  const dirty = must(['git', '-C', state.worktree, 'status', '--porcelain']) !== '';
  const head = must(['git', '-C', state.worktree, 'rev-parse', 'HEAD']);
  return { dirty, head };
}

const normLogin = (s) => String(s ?? '').toLowerCase().replace(/^@/, '').replace(/\[bot\]$/, '');
const clip = (s, n = 4000) => (s.length > n ? `${s.slice(0, n)}… [${s.length - n} more characters: read it at its url]` : s);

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
    // Only a worker known to have stopped: one that has reported nothing yet may still be starting.
    const stopped = worker && (worker.state !== 'live' || worker.status === 'done');
    if (stopped && !needsUser.length) {
      problems.push({ kind: 'no_pr', detail: `the worker stopped without opening a PR${local?.dirty ? ', with uncommitted changes in the worktree' : ''}: tell it to commit, push and open one` });
    }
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
      // Whole, with the replies: the worker gets the finding as written, and a decline or a pushback is in the replies.
      threads: open.map((t) => ({
        id: t.id, author: t.author, path: t.path, line: t.line, outdated: t.isOutdated, url: t.url, body: clip(t.body),
        ...(t.replies?.length ? { replies: t.replies.map((r) => ({ author: r.author, body: clip(r.body) })) } : {}),
      })),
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
      .map((x) => ({ at: x.at, head: x.m[1].toLowerCase(), verdict: x.m[2].toLowerCase(), url: x.url, body: x.body }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const { body: lastBody, ...last } = marks.at(-1) ?? {};
    const reviewed = marks.length > 0;
    const onHead = reviewed && pr.headRefOid.toLowerCase().startsWith(last.head);
    reviewInfo = { mode: 'agent', rounds: marks.length, last: reviewed ? last : null, onHead };
    // A worker that declines every finding pushes nothing: the threads of that review are all resolved and the head is
    // the one it reviewed. The reviewer then judges the answers; nothing is left for the worker.
    const own = reviewed && last.url ? threads.filter((t) => t.review === last.url) : [];
    const answered = own.length > 0 && own.every((t) => t.isResolved);
    if (!reviewed) waiting.push({ kind: 'needs_review', detail: 'no agent review yet' });
    else if (!onHead) waiting.push({ kind: 'needs_review', detail: `the last review was of ${last.head.slice(0, 9)}, not the head`, stale: true });
    else if (last.verdict === 'changes' && answered) {
      waiting.push({ kind: 'needs_review', detail: 'every thread of the last review is resolved and nothing was pushed: ask the reviewer to re-review this head', answered: true });
    } else if (last.verdict === 'changes') {
      problems.push({ kind: 'review_changes', detail: 'the reviewer asked for changes', url: last.url, body: clip(lastBody ?? '') });
    }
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
  const { threads, reviews } = pr?.state === 'OPEN' ? fetchReviewData(state, pr) : { threads: [], reviews: null };
  if (reviews) pr.reviews = reviews;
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

// `ready` says the PR can merge, not that anyone asked for it: the note names the user's part, which also holds under a
// merge-when-ready policy (that is the one case where the merge-when-ready approval is already given).
export const readyNote = (slug) => `ready to merge; run \`flow merge ${slug} --user-approved\` only if the user approved this PR or set merge-when-ready`;

function cmdStatus(opts, repo) {
  const { file, state } = loadState(repo, opts.slug);
  const result = assess(state);
  recordPr(file, state, result);
  print({ slug: state.slug, branch: state.branch, worktree: state.worktree, terminals: state.terminals, ...result, ...(result.verdict === 'ready' ? { note: readyNote(state.slug) } : {}) });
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

// ---------------------------------------------------------------- sync

function worktreeList(dir) {
  return must(['git', '-C', dir, 'worktree', 'list', '--porcelain']).split(/\r?\n\r?\n/).map((block) => {
    const lines = block.split(/\r?\n/).filter(Boolean);
    const path = lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length);
    const ref = lines.find((l) => l.startsWith('branch '))?.slice('branch '.length).replace(/^refs\/heads\//, '');
    return { path: path ? normPath(path) : null, branch: ref ?? null };
  }).filter((w) => w.path && w.branch);
}

// A squash merge on GitHub leaves the checkout the base branch lives in behind it. Moving that checkout is only a
// fast-forward, and only when nothing local is in the way; anything else is left alone and said in `skipped`.
export function syncBase(repo, { base, remote = 'origin' } = {}) {
  const branch = base || remoteDefaultBranch(repo.main, remote);
  if (!branch) return { branch: null, remote, updated: [], skipped: [{ why: `can't tell ${remote}'s default branch; pass --base` }] };
  const updated = [];
  const skipped = [];
  const mine = itemWorktrees(repo);
  const where = worktreeList(repo.main).filter((w) => w.branch === branch);
  if (!where.length) skipped.push({ why: `${branch} is checked out in no worktree of ${repo.main}` });
  for (const w of where) {
    // Where another item is stacked on this base, moving it would move a running worker's worktree under it.
    if (mine.some((wt) => pathKey(wt) === pathKey(w.path))) {
      skipped.push({ worktree: w.path, why: "it holds a flow item's work, which may be running" });
      continue;
    }
    try {
      if (must(['git', '-C', w.path, 'status', '--porcelain', '--untracked-files=no'])) {
        skipped.push({ worktree: w.path, why: 'it has uncommitted changes' });
        continue;
      }
      // The explicit refspec updates the remote-tracking ref even when this clone's own refspec doesn't cover it.
      const tracking = `refs/remotes/${remote}/${branch}`;
      const fetched = run(['git', '-C', w.path, 'fetch', '--no-tags', remote, `+refs/heads/${branch}:${tracking}`],
        { timeout: 300, env: { GIT_TERMINAL_PROMPT: '0' } });
      if (fetched.code !== 0) {
        skipped.push({ worktree: w.path, why: `fetch failed: ${(fetched.stderr || fetched.stdout).trim().split(/\r?\n/)[0]}` });
        continue;
      }
      const behind = Number(must(['git', '-C', w.path, 'rev-list', '--count', `HEAD..${tracking}`]));
      if (!behind) { skipped.push({ worktree: w.path, why: `already up to date with ${remote}/${branch}` }); continue; }
      if (Number(must(['git', '-C', w.path, 'rev-list', '--count', `${tracking}..HEAD`]))) {
        skipped.push({ worktree: w.path, why: `it has commits that are not on ${remote}/${branch}` });
        continue;
      }
      const from = must(['git', '-C', w.path, 'rev-parse', '--short', 'HEAD']);
      const r = run(['git', '-C', w.path, 'merge', '--ff-only', tracking], { timeout: 120 });
      if (r.code !== 0) {
        skipped.push({ worktree: w.path, why: (r.stderr || r.stdout).trim().split(/\r?\n/)[0] || `merge exited ${r.code}` });
        continue;
      }
      updated.push({ worktree: w.path, from, to: must(['git', '-C', w.path, 'rev-parse', '--short', 'HEAD']), commits: behind });
    } catch (e) {
      skipped.push({ worktree: w.path, why: String(e?.message ?? e) });
    }
  }
  return { branch, remote, updated, skipped };
}

// The worktrees of the items in this repo: a base branch one of them is on is not the user's to move.
function itemWorktrees(repo) {
  if (!existsSync(repo.stateDir)) return [];
  return readdirSync(repo.stateDir).filter((f) => f.endsWith('.json')).flatMap((f) => {
    try {
      const wt = JSON.parse(readFileSync(`${repo.stateDir}/${f}`, 'utf8'))?.worktree;
      return wt ? [normPath(wt)] : [];
    } catch { return []; }
  });
}

function cmdSync(opts, repo) {
  print(syncBase(repo, { base: opts.base, remote: opts.remote }));
}

// ---------------------------------------------------------------- merge

function cmdMerge(opts, repo) {
  // A merge is the user's call: the PR looking ready is no go-ahead of its own, and the flag is what records that they
  // gave one. Never pass it on your own judgment.
  if (!opts.userApproved) die('merge needs the user to have said to merge this PR: ask them, then rerun with --user-approved', 1);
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
  const merged = after?.state === 'MERGED';
  let base;
  if (merged) {
    // The merge has happened: nothing about the base branch's checkout may turn that into a failure. The PR's own
    // base ref wins over the item's, since that is where the merge went.
    try { base = syncBase(repo, { base: after.baseRefName || state.base, remote: state.remote }); } catch (e) { base = { error: String(e?.message ?? e) }; }
  }
  print({ merged, pr: result.pr.url, ...(base ? { base } : {}), output: (r.stdout + r.stderr).trim() });
  if (!merged) process.exit(1);
}

// ---------------------------------------------------------------- cleanup

// Null when the remote has no such branch. A lookup that failed is not that: the branch may still be there.
export function deleteRemoteBranch(git, { remote, branch, prHead, force }) {
  const found = git('ls-remote', '--heads', remote, branch);
  if (found.code !== 0) {
    const why = (found.stderr || found.stdout).trim() || `exit ${found.code}`;
    return { what: `look up ${remote}/${branch}`, result: { code: found.code, stdout: '', stderr: `can't tell whether it still exists: ${why}` } };
  }
  const sha = found.stdout.trim().split(/\s+/)[0];
  if (!sha) return null;
  if (prHead && sha !== prHead && !force) {
    return { what: `kept ${remote}/${branch}`, result: { code: 1, stdout: '', stderr: "it has commits after the PR head; delete it by hand if they don't matter" } };
  }
  return { what: `git push ${remote} --delete ${branch}`, result: git('push', remote, '--delete', branch) };
}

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
  const space = state.space ? findSpace(state.space) : null;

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
  // The space closes by itself once its last terminal ends, so it is often gone by now.
  const closed = space && run(['herdr-app', 'do', 'space.close', '--id', state.space, '--confirmed', 'true']);
  if (closed && step(`close space ${state.slug}`, spaceIsGone(closed) ? { code: 0 } : closed)) {
    // Closing ends any other terminals in the space (tabs the user opened) a moment later, and `hc rm` refuses a
    // running one: end each here first. Their records stay until removed.
    for (const t of space.tabs.flatMap((tab) => tab.terminals.map((x) => x.terminal))) {
      if (mine.some((m) => m.address === t)) continue;
      run(['hc', 'kill', t]);
      const r = run(['hc', 'rm', t]);
      step(`hc rm ${t}`, /"kind":\s*"not_found"/.test(r.stderr + r.stdout) ? { code: 0 } : r);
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

  const remote = deleteRemoteBranch(git, { remote: state.remote, branch: state.branch, prHead: pr?.headRefOid, force: opts.force });
  if (remote) step(remote.what, remote.result);

  rmSync(file, { force: true });
  rmSync(file.replace(/\.json$/, '.task.md'), { force: true });
  rmSync(file.replace(/\.json$/, '.user-terminal.md'), { force: true });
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
    case 'sync': return cmdSync(opts, repo);
    case 'cleanup': return cmdCleanup(opts, repo);
    case 'list': return cmdList(repo);
    default: die(`unknown command: ${opts.cmd}\n${USAGE}`);
  }
}

// By real path: node resolves a symlinked skills folder in import.meta.url and not in argv, and comparing the two as
// given made every command do nothing and exit 0.
function isMain() {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isMain()) main().catch((e) => die(String(e?.message ?? e), 1));
