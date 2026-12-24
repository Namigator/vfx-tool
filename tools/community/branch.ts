// Changes the `community` branch of a git remote: fetch, let the caller edit the files, commit, push. Two jobs can run
// at once, so a rejected push starts over from the newest state. Never forces a push.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type BranchTarget = { remote: string; branch: string; token?: string };
const ATTEMPTS = 5;

/** Edits the branch's files in `dir`; returns a result and a commit message. No message means nothing is to be saved. */
export type Edit<T> = (dir: string) => { result: T; message?: string };

export function changeBranch<T>(target: BranchTarget, edit: Edit<T>): T {
  const dir = mkdtempSync(join(tmpdir(), 'vfx-community-'));
  // The token goes through the environment: as an argument it would show in process lists and error messages.
  const config: [string, string][] = [
    ['user.name', 'github-actions[bot]'], ['user.email', '41898282+github-actions[bot]@users.noreply.github.com'],
    // Effects are binary files whose bytes are checked again when opened.
    ['core.autocrlf', 'false'],
    ...(target.token ? [['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${target.token}`).toString('base64')}`] as [string, string]] : []),
  ];
  const env = {
    ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(config.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])),
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const ref = `refs/heads/${target.branch}`;
  try {
    git('init', '-q');
    for (let attempt = 1; ; attempt++) {
      if (git('ls-remote', target.remote, ref).trim()) {
        git('fetch', '-q', '--depth', '1', target.remote, ref);
        git('checkout', '-q', '-f', '-B', 'work', 'FETCH_HEAD');
        if (attempt > 1) git('clean', '-fdq');
      } else git('checkout', '-q', '--orphan', `first-${attempt}`);
      const { result, message } = edit(dir);
      if (!message) return result;
      git('add', '-A');
      if (!git('status', '--porcelain').trim()) return result;
      git('commit', '-q', '-m', message);
      try { git('push', '-q', target.remote, `HEAD:${ref}`); return result; } catch (e) { if (attempt === ATTEMPTS) throw e; }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
