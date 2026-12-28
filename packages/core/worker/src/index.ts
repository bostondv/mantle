// The building blocks of the Worker. Each entry (apps/self, apps/cloud) composes them into its own Worker: a front, a
// household object (exported as the class the wrangler config names) and the lobby object.
export { createFront, type FrontEnv, type FrontOptions } from './front/app.ts';
export { Layout, MessagePage } from './front/views.tsx';
export {
  makeHouseholdDO,
  type CreateResult,
  type HouseholdDOClass,
  type HouseholdDOOptions,
  type HouseholdRpc,
  type HouseholdStatus,
} from './household/do.ts';
// a host's own notices: the category it declares and what its RPCs answer (push/notice.ts)
export type { NoticeCategory, NoticeInput, NoticePreferenceResult, SendNoticeResult } from './push/notice.ts';
export type { CreateDemoResult, DemoInput } from './demo/create.ts';
// a host's demo route sets the cookie for the token createDemo returns
export { setSessionCookie } from './auth/session.ts';
export { LobbyDO } from './lobby/do.ts';
export { SELF_ENTITLEMENTS } from './entitlements/plan.ts';
export { NO_DIRECTORY, SingleDirectory, type Directory, type Placement } from './tenancy.ts';
export type { AppEnv, Env, HostEnv } from './env.ts';
