// "Connected apps" (Settings): an adult's personal access tokens for assistants (POST /mcp). A token is shown once, right
// after it is made; the Worker keeps only its hash. Apps that signed in with OAuth (front/oauth.tsx) are listed with them.
import { useEffect, useState } from 'preact/hooks';
import type { ConnectedApp, McpScope, McpToken, McpTokenCreated, McpTokensResponse } from '@fd/shared';
import { Button, Card, Select, Skeleton, TextField, confirmSheet, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { ago } from '../../shell/format.ts';
import code from './ImportShortcut.module.css';
import styles from './Settings.module.css';

const SCOPES: Record<McpScope, string> = { read: 'Read only', read_write: 'Read, add and change' };

/** The command that connects Claude Code. */
export const claudeCommand = (url: string, token: string) => `claude mcp add --transport http mantle ${url} --header "Authorization: Bearer ${token}"`;

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Couldn’t copy. Select the text and copy it.', { kind: 'error' });
  }
}

export function ConnectedApps() {
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [url, setUrl] = useState(`${location.origin}/mcp`);
  const [failed, setFailed] = useState(false);
  const [fresh, setFresh] = useState<McpTokenCreated | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<McpScope>('read');
  const [busy, setBusy] = useState(false);

  function load() {
    setFailed(false);
    api.getData<McpTokensResponse>('/api/me/mcp-tokens').then(
      (res) => {
        setTokens(res.tokens);
        setApps(res.apps);
        setUrl(res.url);
      },
      () => setFailed(true),
    );
  }
  useEffect(load, []);

  async function make(e: Event) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const made = await api.post<McpTokenCreated>('/api/me/mcp-tokens', { name: name.trim(), scope });
      setFresh(made);
      setTokens((list) => [made, ...(list ?? [])]);
      setName('');
    } catch {
      toast('Couldn’t make a token', { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function revoke(token: McpToken) {
    const ok = await confirmSheet({
      title: `Revoke ${token.name}?`,
      body: 'The app using this token stops working at once.',
      confirmLabel: 'Revoke',
    });
    if (!ok) return;
    const before = tokens;
    setTokens((list) => list?.filter((t) => t.id !== token.id) ?? null);
    if (fresh?.id === token.id) setFresh(null);
    try {
      await api.del(`/api/me/mcp-tokens/${token.id}`);
      toast('Token revoked');
    } catch {
      setTokens(before);
      toast('Couldn’t revoke the token', { kind: 'error' });
    }
  }

  async function disconnect(app: ConnectedApp) {
    const ok = await confirmSheet({
      title: `Disconnect ${app.name}?`,
      body: 'It stops working at once. You can connect it again from the app.',
      confirmLabel: 'Disconnect',
    });
    if (!ok) return;
    const before = apps;
    setApps((list) => list.filter((a) => a.id !== app.id));
    try {
      await api.del(`/api/me/mcp-tokens/apps/${app.id}`);
      toast('App disconnected');
    } catch {
      setApps(before);
      toast('Couldn’t disconnect the app', { kind: 'error' });
    }
  }

  return (
    <section class={styles.section} id="connected-apps" aria-labelledby="connected-apps-title">
      <h2 class={styles.sectionTitle} id="connected-apps-title">
        Connected apps
      </h2>
      <Card as="section" class={styles.card}>
        <h3 class={styles.groupTitle}>Assistants</h3>
        <p>Let Claude, ChatGPT or another assistant use your household through MCP. It acts as you, and can never delete anything.</p>
        <div class={styles.field}>
          <span class={styles.label}>Server URL</span>
          <code class={code.token}>{url}</code>
          <div class={code.row}>
            <Button size="sm" onClick={() => void copy(url, 'Server URL')}>
              Copy URL
            </Button>
          </div>
        </div>
        {apps.length ? (
          <div class={styles.rowField}>
            {apps.map((app) => (
              <div key={app.id} class={styles.syncRow}>
                <div class={styles.syncHead}>
                  <b>{app.name}</b>
                  <Button size="sm" aria-label={`Disconnect ${app.name}`} onClick={() => void disconnect(app)}>
                    Disconnect
                  </Button>
                </div>
                <small class={code.meta}>
                  {app.redirect_host} · {SCOPES[app.scope]} · connected {ago(app.created_at)} · {app.last_used_at ? `last used ${ago(app.last_used_at)}` : 'not used yet'}
                </small>
              </div>
            ))}
          </div>
        ) : null}
        {fresh ? (
          <div class={`${code.once} ${styles.rowField}`}>
            <b>Your token for {fresh.name}. Copy it now; it won’t be shown again.</b>
            <code class={code.token}>{fresh.token}</code>
            <div class={code.row}>
              <Button size="sm" onClick={() => void copy(fresh.token, 'Token')}>
                Copy token
              </Button>
            </div>
            <span class={styles.label}>Claude Code</span>
            <code class={code.token}>{claudeCommand(url, fresh.token)}</code>
            <div class={code.row}>
              <Button size="sm" onClick={() => void copy(claudeCommand(url, fresh.token), 'Command')}>
                Copy command
              </Button>
            </div>
          </div>
        ) : null}
        <div class={styles.rowField}>
          {failed ? (
            <div class={code.row}>
              <p class={code.meta}>Couldn’t load your tokens.</p>
              <Button size="sm" onClick={load}>
                Try again
              </Button>
            </div>
          ) : tokens === null ? (
            <Skeleton height={44} radius={12} />
          ) : (
            tokens.map((t) => (
              <div key={t.id} class={styles.syncRow}>
                <div class={styles.syncHead}>
                  <b>{t.name}</b>
                  <Button size="sm" aria-label={`Revoke ${t.name}`} onClick={() => void revoke(t)}>
                    Revoke
                  </Button>
                </div>
                <small class={code.meta}>
                  {SCOPES[t.scope]} · made {ago(t.created_at)} · {t.last_used_at ? `last used ${ago(t.last_used_at)}` : 'not used yet'}
                </small>
              </div>
            ))
          )}
        </div>
        <form class={`${styles.profileForm} ${styles.rowField}`} onSubmit={(e) => void make(e)}>
          <TextField label="Token name" placeholder="Claude Code" maxLength={60} value={name} onValue={setName} />
          <Select
            label="Access"
            value={scope}
            options={Object.entries(SCOPES).map(([value, label]) => ({ value, label }))}
            onValue={(v) => setScope(v as McpScope)}
          />
          <div class={code.row}>
            <Button type="submit" size="sm" variant="primary" loading={busy} disabled={busy || !name.trim()}>
              Make a token
            </Button>
          </div>
        </form>
      </Card>
    </section>
  );
}
