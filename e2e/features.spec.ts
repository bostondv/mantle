import { featureSuite } from 'featuremap/suite';
import { adapter } from './featuremap.adapter.ts';
import { features, journeys } from './features/index.ts';
import { test } from './fixtures.ts';

// One generated test per feature state and per flow, plus the cross-feature journeys, from the feature map (e2e/features/*.ts), on both
// devices. Select with `npm run e2e -- --feature meals` / `--changed` (scripts/e2e.ts); see packages/featuremap/README.md.
featureSuite({ test, features, journeys, adapter });
