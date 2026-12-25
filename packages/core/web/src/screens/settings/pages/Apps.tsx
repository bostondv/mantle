// Connected apps: what else uses Mantle as you. Assistants that signed in (front/oauth.tsx) or hold a token (POST /mcp), and the iPhone
// Shortcut that sends recipes.
import type { ImportTokenStatus, McpTokensResponse } from '@fd/shared';
import { Button, confirmSheet, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { mutate, useQuery } from '../../../data.ts';
import { ago } from '../../../shell/format.ts';
import { IMPORT_TOKEN, MCP_TOKENS, SCOPES } from '../common.ts';
import { FailedRow, Group, LinkRow, LoadingRows, Row } from '../rows.tsx';

const used = (at: number | null) => (at ? `last used ${ago(at)}` : 'not used yet');

export default function Apps() {
  const q = useQuery<McpTokensResponse>(MCP_TOKENS, { poll: false });
  const recipes = useQuery<ImportTokenStatus>(IMPORT_TOKEN, { poll: false });
  const data = q.data.value;

  /** Ends an app's access: it leaves the list at once, and comes back if the server refuses. */
  async function end(ask: { title: string; body: string; confirmLabel: string }, path: string, without: (cur: McpTokensResponse) => McpTokensResponse, done: string, failed: string) {
    if (!(await confirmSheet(ask))) return;
    try {
      await mutate<unknown, McpTokensResponse>({ optimistic: { [MCP_TOKENS]: (cur) => without(cur!) }, request: () => api.del(path) });
      toast(done);
    } catch {
      toast(failed, { kind: 'error' });
    }
  }

  return (
    <>
      <Group title="Assistants" note="An assistant acts as you, and can never delete anything.">
        {data ? (
          <>
            {data.apps.map((a) => (
              <Row key={a.id} lead="sparkles" title={a.name} sub={`${a.redirect_host} · ${SCOPES[a.scope]} · ${used(a.last_used_at)}`}>
                <Button
                  size="sm"
                  aria-label={`Disconnect ${a.name}`}
                  onClick={() =>
                    void end(
                      { title: `Disconnect ${a.name}?`, body: 'It stops working at once. You can connect it again from the app.', confirmLabel: 'Disconnect' },
                      `${MCP_TOKENS}/apps/${a.id}`,
                      (cur) => ({ ...cur, apps: cur.apps.filter((x) => x.id !== a.id) }),
                      'App disconnected',
                      'Couldn’t disconnect the app',
                    )
                  }
                >
                  Disconnect
                </Button>
              </Row>
            ))}
            {data.tokens.map((t) => (
              <Row key={t.id} lead="sparkles" title={t.name} sub={`Token · ${SCOPES[t.scope]} · ${used(t.last_used_at)}`}>
                <Button
                  size="sm"
                  aria-label={`Revoke ${t.name}`}
                  onClick={() =>
                    void end(
                      { title: `Revoke ${t.name}?`, body: 'The app using this token stops working at once.', confirmLabel: 'Revoke' },
                      `${MCP_TOKENS}/${t.id}`,
                      (cur) => ({ ...cur, tokens: cur.tokens.filter((x) => x.id !== t.id) }),
                      'Token revoked',
                      'Couldn’t revoke the token',
                    )
                  }
                >
                  Revoke
                </Button>
              </Row>
            ))}
          </>
        ) : q.error.value ? (
          <FailedRow what="your apps" retry={() => void q.refresh()} />
        ) : (
          <LoadingRows n={1} />
        )}
        <LinkRow href="/settings/apps/assistant" lead="plus" title="Connect an assistant" sub="Claude, ChatGPT or another" />
      </Group>
      <Group title="Recipes">
        <LinkRow href="/settings/apps/iphone" lead="smartphone" title="Send recipes from your iPhone" value={recipes.data.value ? (recipes.data.value.exists ? 'On' : 'Off') : undefined} />
      </Group>
    </>
  );
}
