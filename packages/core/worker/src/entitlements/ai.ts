// The recipe extractor, metered: the first model call of a request charges one AI import (reserveRoom, entitlements/guard.ts),
// and every later call in that request rides on the same charge. A request that never reaches the model is not charged:
// structured-data imports (JSON-LD, microdata, WPRM) and a refused page never call it.
import type { Providers } from '../providers/index.ts';
import type { RecipeExtractor } from '../providers/types.ts';

/**
 * The providers with the recipe extractor wrapped: `charge` runs once, before the first model call, and a rejection (the plan's
 * refusal) is what that call throws. The memo is per request: the providers object is built per request (household/app.ts).
 */
export function meteredProviders(providers: Providers, charge: () => Promise<void>): Providers {
  let charged: Promise<void> | null = null;
  const once = (): Promise<void> => (charged ??= charge());
  const extractor: RecipeExtractor = {
    async fromCaption(text, sourceUrl) {
      await once();
      return providers.extractor.fromCaption(text, sourceUrl);
    },
    async fromPhoto(bytes, mime) {
      await once();
      return providers.extractor.fromPhoto(bytes, mime);
    },
    async documentText(bytes, mime, name) {
      await once();
      return providers.extractor.documentText(bytes, mime, name);
    },
  };
  return { ...providers, extractor };
}
