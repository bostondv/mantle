// The self-hosted Worker: one household (`home`), everything unlocked. Its Durable Objects are one object per household
// (HouseholdDO, addressed by household id) and the lobby (LobbyDO); the front routes every request to the object it belongs to.
import { createFront, LobbyDO, makeHouseholdDO, SELF_ENTITLEMENTS } from '@fd/worker/src/index.ts';

// Everything is unlocked here: the household's plan is the self-hosted one, whatever is pushed.
export class HouseholdDO extends makeHouseholdDO({ defaultEntitlements: SELF_ENTITLEMENTS }) {}
export { LobbyDO };

const front = createFront({ fixedHousehold: 'home', operatorSetup: true });

export default { fetch: front.fetch };
