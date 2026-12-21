import type { Feature, Journey } from 'featuremap';
import { loadCloud } from '../cloud.ts';
import { auth } from './auth.ts';
import { calendar } from './calendar.ts';
import { chores } from './chores.ts';
import { draw } from './draw.ts';
import { idle } from './idle.ts';
import { journeys as journeyList } from './journeys.ts';
import { lists } from './lists.ts';
import { meals } from './meals.ts';
import { notes } from './notes.ts';
import { attachPerf } from './perf.ts';
import { photos } from './photos.ts';
import { recipes } from './recipes.ts';
import { settings } from './settings.ts';
import { shell } from './shell.ts';
import { today } from './today.ts';
import { weather } from './weather.ts';

/** The hosted entry's features (sign-up, plan), from apps/cloud/e2e/features when that is the entry under test. */
const cloud = (await loadCloud<{ features: Feature[] }>('features/index.ts'))?.features ?? [];

/** The feature map of this app (format: packages/featuremap/README.md). One file per area; the id's first segment is the area. */
export const features: Feature[] = attachPerf([...shell, ...today, ...calendar, ...chores, ...lists, ...meals, ...recipes, ...photos, ...idle, ...notes, ...draw, ...weather, ...settings, ...cloud, ...auth]);

/** Cross-feature journeys, composed from the features' flows and reach steps. */
export const journeys: Journey[] = journeyList;
