import type { HostEnv } from '../src/env.ts';

declare global {
  namespace Cloudflare {
    // the test Worker's main module is the self-hosted entry (apps/self, wrangler main): its default export is the front, which
    // takes a request. Typed structurally, because packages/** may not import an app (scripts/check-boundary.ts).
    interface GlobalProps {
      mainModule: { default: { fetch(request: Request): Promise<Response> } };
    }
    // the bindings of the Worker (apps/self, env local); helpers.ts adds the household's DB, CACHE and scoped PHOTOS
    interface Env extends HostEnv {}
  }
}
