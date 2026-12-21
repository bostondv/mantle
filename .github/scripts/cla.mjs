// The `cla` commit status: every commit author of a pull request from a fork has signed CLA.md.
// Runs from the base branch (pull_request_target / issue_comment) and never runs the pull request's code.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SENTENCE = 'I have read the CLA and I agree to it.';
const BRANCH = 'signatures';
const FILE = 'cla-signatures.json';
const MARK = '<!-- cla -->';

export function isSignature(body) {
  return body.trim().replace(/^>\s*/, '') === SENTENCE;
}

/** Commit authors who still have to sign: logins, plus `unlinked` for commits no GitHub account claims. */
export function missing(commits, signatures, { owner, version }) {
  const out = new Set();
  for (const c of commits) {
    const a = c.author;
    if (!a) out.add('unlinked');
    else if (a.login !== owner && a.type !== 'Bot' && !signatures.some((s) => s.id === a.id && s.version === version)) out.add(a.login);
  }
  return [...out];
}

export async function run({ event, repo, api }) {
  const number = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : null);
  if (!number) return null;
  const pr = await api('GET', `/repos/${repo}/pulls/${number}`);
  const version = (await api('GET', `/repos/${repo}/contents/CLA.md`)).sha;

  let file = await api('GET', `/repos/${repo}/contents/${FILE}?ref=${BRANCH}`, undefined, [404]);
  const signatures = file ? JSON.parse(Buffer.from(file.content, 'base64').toString()) : [];

  const c = event.comment;
  if (c && isSignature(c.body) && !signatures.some((s) => s.id === c.user.id && s.version === version)) {
    signatures.push({ id: c.user.id, login: c.user.login, version, at: c.created_at, comment: c.html_url });
    if (!file) {
      const base = await api('GET', `/repos/${repo}/git/ref/heads/${pr.base.ref}`);
      await api('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha: base.object.sha }, [422]);
      file = await api('GET', `/repos/${repo}/contents/${FILE}?ref=${BRANCH}`, undefined, [404]);
    }
    await api('PUT', `/repos/${repo}/contents/${FILE}`, {
      branch: BRANCH,
      sha: file?.sha,
      message: `CLA signed by ${c.user.login}`,
      content: Buffer.from(`${JSON.stringify(signatures, null, 2)}\n`).toString('base64'),
    });
  }

  // A branch of this repository can only be pushed by people who already have write access.
  const sameRepo = pr.head.repo?.full_name === repo;
  const commits = [];
  if (!sameRepo) {
    for (let page = 1; page <= 3; page++) {
      const batch = await api('GET', `/repos/${repo}/pulls/${number}/commits?per_page=100&page=${page}`);
      commits.push(...batch);
      if (batch.length < 100) break;
    }
  }
  const who = sameRepo ? [] : missing(commits, signatures, { owner: repo.split('/')[0], version });
  if (!sameRepo && pr.commits > commits.length) who.push('more than 300 commits');

  await api('POST', `/repos/${repo}/statuses/${pr.head.sha}`, {
    context: 'cla',
    state: who.length ? 'failure' : 'success',
    description: (who.length ? `Not signed: ${who.join(', ')}` : 'Signed').slice(0, 140),
  });

  if (who.length) {
    const comments = await api('GET', `/repos/${repo}/issues/${number}/comments?per_page=100`);
    if (!comments.some((x) => x.user.type === 'Bot' && x.body.startsWith(MARK))) {
      await api('POST', `/repos/${repo}/issues/${number}/comments`, {
        body: `${MARK}\nThanks. Before this can be merged, each commit author needs to sign the [CLA](https://github.com/${repo}/blob/${pr.base.ref}/CLA.md) by commenting:\n\n> ${SENTENCE}\n\nA commit whose email is not on a GitHub account cannot be matched: add the email to your account.`,
      });
    }
  }
  return who;
}

async function github(method, path, body, allow = []) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
    body: body && JSON.stringify(body),
  });
  if (allow.includes(res.status)) return null;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  await run({ event, repo: process.env.GITHUB_REPOSITORY, api: github });
}
