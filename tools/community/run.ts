// What GitHub runs when something happens to a "Share: ..." issue (.github/workflows/community.yml):
//   opened / edited     check the dropped file, keep it under pending/, answer with a preview and a link to try it
//   label "approved"    move it into the library, close the issue
//   label "take-down"   remove it from the library
//   closed              forget it if it was still waiting
// Input: GITHUB_EVENT_PATH (the event), GITHUB_REPOSITORY, GITHUB_TOKEN. Issue text and file come from strangers.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { COMMUNITY_BRANCH, effectLink, SHARE_ISSUE_PREFIX, type CommunityEntry } from '../../src/community/library.ts';
import { readShareFile, SHARE_LIMITS, type ReadShare } from '../../src/community/share.ts';
import { changeBranch, type Edit } from './branch.ts';
import { addPending, approve, approvedFrom, isPending, remove } from './store.ts';

export const APPROVE_LABEL = 'approved', REMOVE_LABEL = 'take-down';

export type IssueEvent = { action: string; label?: { name: string }; issue: { number: number; title: string; body: string | null; state: 'open' | 'closed' } };
export type GitHub = { comment(issue: number, text: string): Promise<void>; close(issue: number): Promise<void>; addLabels(): Promise<void> };
export type Deps = { change<T>(edit: Edit<T>): T; rawBase: string; github: GitHub; download(url: string): Promise<Uint8Array>; now(): Date };

/** The first ZIP GitHub itself stores for this issue; any other address is ignored. */
export function attachedFile(body: string | null): string | null {
  return /https:\/\/github\.com\/user-attachments\/files\/\d+\/[\w.%-]+\.zip/.exec(body ?? '')?.[0] ?? null;
}

// As code, a stranger's text cannot mention people, add links or pictures, or break the layout.
const asCode = (text: string) => `\`${text.replace(/`/g, "'") || ' '}\``;

function reviewText(entry: CommunityEntry, share: ReadShare, rawBase: string): string {
  return [
    `**${asCode(entry.title)}** by ${asCode(entry.author)} (${entry.kind}, ${(entry.bytes / 1024).toFixed(0)} KB) passed the automatic checks.`,
    ...(entry.description ? [asCode(entry.description)] : []),
    `![Frames of the effect](${rawBase}pending/${entry.issue}/preview.webp)`,
    `**[Try it in the editor](${effectLink(`pending-${entry.issue}`)})**`,
    share.importedFiles.length ? `It contains files its maker imported. Check that they look like their own work: ${share.importedFiles.map(asCode).join(', ')}` : 'It contains no imported files.',
    `**For the owner:** add the label \`${APPROVE_LABEL}\` to put it in the library, or close this issue to refuse it. Editing this issue does not change what gets approved.`,
  ].join('\n\n');
}

export async function handle(event: IssueEvent, d: Deps): Promise<string> {
  const { number, title, body } = event.issue;
  if (!title.startsWith(SHARE_ISSUE_PREFIX)) return 'not a shared effect';

  if (event.action === 'opened' || event.action === 'edited') {
    if (event.issue.state === 'closed') return 'closed already';
    // Once a file was accepted for review, later edits must not swap it for another one.
    const known = d.change(dir => ({ result: isPending(dir, number) || !!approvedFrom(dir, number) }));
    if (known) return 'already checked';
    const url = attachedFile(body);
    if (!url) {
      if (event.action === 'opened') await d.github.comment(number, 'There is no file here yet. Edit your text above, drop the `…-share.zip` file from the Share button into it, wait for its link to appear, and save.');
      return 'no file';
    }
    const share = await readShareFile(await d.download(url));
    if (!share.ok) {
      await d.github.comment(number, `This file cannot go into the library: ${asCode(share.message)}\n\nMake a new one with the Share button, then edit your text above and drop it in place of the old one.`);
      return `rejected: ${share.message}`;
    }
    const entry = d.change(dir => ({ result: addPending(dir, number, share.value, d.now()), message: `Waiting for approval: issue ${number}` }));
    await d.github.addLabels();
    await d.github.comment(number, reviewText(entry, share.value, d.rawBase));
    return 'waiting for approval';
  }

  if (event.action === 'labeled' && event.label?.name === APPROVE_LABEL) {
    const entry = d.change(dir => {
      if (!isPending(dir, number)) return { result: null };
      const e = approve(dir, number);
      return { result: e, message: `Add ${e.id}` };
    });
    if (!entry) { await d.github.comment(number, 'There is no checked file here to approve.'); return 'nothing to approve'; }
    await d.github.comment(number, `It is in the library now (it can take five minutes to show up). Thank you for sharing!\n\n**[Open it in the editor](${effectLink(entry.id)})**`);
    await d.github.close(number);
    return `approved ${entry.id}`;
  }

  if (event.action === 'labeled' && event.label?.name === REMOVE_LABEL) {
    const was = d.change(dir => { const r = remove(dir, number); return { result: r, ...(r ? { message: `Remove issue ${number}` } : {}) }; });
    if (was) await d.github.comment(number, 'It was removed from the library.');
    return was ? `removed (${was})` : 'nothing to remove';
  }

  if (event.action === 'closed') {
    const was = d.change(dir => {
      if (!isPending(dir, number)) return { result: false };
      remove(dir, number);
      return { result: true, message: `Refused: issue ${number}` };
    });
    return was ? 'refused' : 'nothing waiting';
  }
  return 'ignored';
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not fetch the attached file (${res.status}).`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body) {
    size += part.length;
    if (size > SHARE_LIMITS.file) break;
    parts.push(part);
  }
  // Over the limit it is passed on one byte too long, so the reader rejects it with its own message.
  return size > SHARE_LIMITS.file ? new Uint8Array(SHARE_LIMITS.file + 1) : new Uint8Array(Buffer.concat(parts));
}

function githubApi(repo: string, token: string): GitHub {
  const call = async (method: string, path: string, body: unknown, accept: number[] = []) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }, body: JSON.stringify(body) });
    if (!res.ok && !accept.includes(res.status)) throw new Error(`GitHub answered ${res.status} to ${method} ${path}.`);
  };
  return {
    comment: (issue, text) => call('POST', `issues/${issue}/comments`, { body: text }),
    close: issue => call('PATCH', `issues/${issue}`, { state: 'closed', state_reason: 'completed' }),
    // 422: the label exists already.
    addLabels: async () => {
      await call('POST', 'labels', { name: APPROVE_LABEL, color: '2da44e', description: 'Put this shared effect in the Community library' }, [422]);
      await call('POST', 'labels', { name: REMOVE_LABEL, color: 'cf222e', description: 'Remove this shared effect from the Community library' }, [422]);
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const repo = process.env.GITHUB_REPOSITORY!, token = process.env.GITHUB_TOKEN!;
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH!, 'utf8')) as IssueEvent;
  console.log(await handle(event, {
    change: edit => changeBranch({ remote: `https://github.com/${repo}.git`, branch: COMMUNITY_BRANCH, token }, edit),
    rawBase: `https://raw.githubusercontent.com/${repo}/${COMMUNITY_BRANCH}/`, github: githubApi(repo, token), download, now: () => new Date(),
  }));
}
