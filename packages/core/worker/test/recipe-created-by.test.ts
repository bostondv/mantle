import { beforeAll, describe, expect, it } from 'vitest';
import type { Draft, ImportTokenCreated, Recipe } from '@fd/shared';
import { exports } from 'cloudflare:workers';
import { ORIGIN, signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';

let jamie: SignedIn;
let morgan: SignedIn;
beforeAll(async () => {
  jamie = await signedInRequest('jamie');
  morgan = await signedInRequest('morgan');
});

describe('recipes.created_by', () => {
  it('manual create records the acting member', async () => {
    const r = await jamie.json<Recipe>(await jamie.post('/api/recipes', { title: 'Toast' }));
    expect(r.created_by).toBe('jamie');
    expect((await jamie.json<Recipe>(await morgan.get(`/api/recipes/${r.id}`))).created_by).toBe('jamie');
  });

  it('URL import carries the importer from draft to recipe, even when someone else saves it', async () => {
    const d = await jamie.json<Draft>(await jamie.post('/api/import', { input: 'https://www.example-recipes.test/pancakes' }));
    expect(d.created_by).toBe('jamie');
    const saved = await morgan.post(`/api/drafts/${d.id}/save`);
    expect(saved.status).toBe(201);
    expect((await morgan.json<Recipe>(saved)).created_by).toBe('jamie');
  });

  it('token inbox import is credited to the token owner', async () => {
    const { token } = await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'));
    const res = await exports.default.fetch(new Request(`${ORIGIN}/api/recipes/import/inbox`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.example-recipes.test/pancakes' }),
    }));
    expect(res.status).toBe(201);
    const id = new URL((await jamie.json<{ open: string }>(res)).open).searchParams.get('inbox');
    const d = await jamie.json<Draft>(await jamie.post('/api/import/shared', { id }));
    expect(d.created_by).toBe('jamie');
    const r = await jamie.json<Recipe>(await jamie.post(`/api/drafts/${d.id}/save`));
    expect(r.created_by).toBe('jamie');
  });

  it('a manual draft saved by another member keeps the draft creator', async () => {
    const d = await jamie.json<Draft>(await jamie.post('/api/drafts', {}));
    expect(d.created_by).toBe('jamie');
    expect((await morgan.json<Recipe>(await morgan.post(`/api/drafts/${d.id}/save`))).created_by).toBe('jamie');
  });
});
