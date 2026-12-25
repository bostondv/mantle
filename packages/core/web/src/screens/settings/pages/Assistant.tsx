// Connected apps > Connect an assistant: the server address for one that signs in, and personal access tokens for one that can't. A token is
// shown once, right after it is made; the Worker keeps only its hash.
import { useState } from 'preact/hooks';
import type { McpScope, McpTokenCreated, McpTokensResponse } from '@fd/shared';
import { Button, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { peek, refresh, setData, useQuery } from '../../../data.ts';
import code from '../code.module.css';
import { copyText, MCP_TOKENS, SCOPES } from '../common.ts';
import { Group, InputRow, Row, SelectRow } from '../rows.tsx';

/** The command that connects Claude Code. */
export const claudeCommand = (url: string, token: string) => `claude mcp add --transport http mantle ${url} --header "Authorization: Bearer ${token}"`;

export default function Assistant() {
  const q = useQuery<McpTokensResponse>(MCP_TOKENS, { poll: false });
  const url = q.data.value?.url ?? `${location.origin}/mcp`;
  const [fresh, setFresh] = useState<McpTokenCreated | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<McpScope>('read');
  const [busy, setBusy] = useState(false);

  async function make(e: Event) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const made = await api.post<McpTokenCreated>(MCP_TOKENS, { name: name.trim(), scope });
      setFresh(made);
      setName('');
      const cur = peek<McpTokensResponse>(MCP_TOKENS);
      const { token: _shownOnce, ...listed } = made;
      if (cur) setData(MCP_TOKENS, { ...cur, tokens: [listed, ...cur.tokens] });
      void refresh(MCP_TOKENS);
    } catch {
      toast('Couldn’t make a token', { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Group title="Server URL" note="Add this as a custom connector in Claude or ChatGPT, then sign in when it asks.">
        <Row title={<code class={code.token}>{url}</code>}>
          <Button size="sm" aria-label="Copy URL" onClick={() => void copyText(url, 'Server URL')}>
            Copy
          </Button>
        </Row>
      </Group>
      {fresh ? (
        <div class={code.once}>
          <b>Your token for {fresh.name}. Copy it now; it won’t be shown again.</b>
          <code class={code.token}>{fresh.token}</code>
          <Button size="sm" onClick={() => void copyText(fresh.token, 'Token')}>
            Copy token
          </Button>
          <b>Claude Code</b>
          <code class={code.token}>{claudeCommand(url, fresh.token)}</code>
          <Button size="sm" onClick={() => void copyText(claudeCommand(url, fresh.token), 'Command')}>
            Copy command
          </Button>
        </div>
      ) : null}
      <form class={code.form} onSubmit={(e) => void make(e)}>
        <Group title="Access token" note="For an app that can’t sign in by itself, such as Claude Code.">
          <InputRow title="Token name" placeholder="Claude Code" maxLength={60} value={name} onValue={setName} />
          <SelectRow title="Access" value={scope} options={Object.entries(SCOPES).map(([value, label]) => ({ value, label }))} onValue={(v) => setScope(v as McpScope)} />
        </Group>
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>
          Make a token
        </Button>
      </form>
    </>
  );
}
