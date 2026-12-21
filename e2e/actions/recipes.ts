import type { AdapterAction } from 'featuremap';

/** App-specific actions and assertions for the `recipes` area, used from feature data as { do: { name: 'recipes.<name>', args, as } }. Names must start with "recipes.". */
export const actions: Record<string, AdapterAction> = {
  /** The recipe id of the page we are on (/recipes/:id[/...]), for cleaning up what a flow saved: { do: { name: 'recipes.idFromUrl', as: 'saved' }, undo: [DELETE /api/recipes/{saved}] } */
  'recipes.idFromUrl': ({ page }) => {
    const id = new URL(page.url()).pathname.split('/')[2];
    if (!id) throw new Error(`no recipe id in ${page.url()}`);
    return id;
  },
};
