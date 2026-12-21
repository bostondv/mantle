import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error a plain script for GitHub Actions
import { run, SENTENCE } from '../.github/scripts/cla.mjs';

const REPO = 'owner/mantle';
const author = { id: 7, login: 'outsider', type: 'User' };

function github(head = 'outsider/mantle', commits: unknown[] = [{ author }]) {
  let file: { sha: string; content: string } | null = null;
  const statuses: string[] = [];
  const api = async (method: string, path: string, body?: { content?: string; state?: string }) => {
    if (path.endsWith('/pulls/1')) return { commits: commits.length, head: { sha: 'h', repo: { full_name: head } }, base: { ref: 'main' } };
    if (path.endsWith('/contents/CLA.md')) return { sha: 'v1' };
    if (path.includes('cla-signatures.json')) {
      if (method === 'PUT') file = { sha: 's', content: body!.content! };
      return file;
    }
    if (path.includes('/pulls/1/commits')) return commits;
    if (path.includes('/statuses/')) statuses.push(body!.state!);
    if (path.includes('/git/ref/')) return { object: { sha: 'm' } };
    return [];
  };
  return { api, statuses };
}

const opened = { pull_request: { number: 1 } };
const comment = (text: string) => ({
  issue: { number: 1, pull_request: {} },
  comment: { body: text, user: author, created_at: 'now', html_url: 'u' },
});

test('a fork pull request fails until its author signs, and stays signed', async () => {
  const { api, statuses } = github();
  await run({ event: opened, repo: REPO, api });
  await run({ event: comment('looks good'), repo: REPO, api });
  await run({ event: comment(SENTENCE), repo: REPO, api });
  await run({ event: opened, repo: REPO, api });
  assert.deepEqual(statuses, ['failure', 'failure', 'success', 'success']);
});

test('a commit no account claims fails', async () => {
  const { api } = github('outsider/mantle', [{ author: null }]);
  assert.deepEqual(await run({ event: opened, repo: REPO, api }), ['unlinked']);
});

test('a branch of this repository passes', async () => {
  const { api, statuses } = github(REPO, [{ author: null }]);
  await run({ event: opened, repo: REPO, api });
  assert.deepEqual(statuses, ['success']);
});
