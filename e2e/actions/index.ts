import type { AdapterAction } from 'featuremap';
import { loadCloud } from '../cloud.ts';
import { actions as auth } from './auth.ts';
import { actions as calendar } from './calendar.ts';
import { actions as chores } from './chores.ts';
import { actions as draw } from './draw.ts';
import { actions as idle } from './idle.ts';
import { actions as lists } from './lists.ts';
import { actions as meals } from './meals.ts';
import { actions as notes } from './notes.ts';
import { actions as photos } from './photos.ts';
import { actions as quality } from './quality.ts';
import { actions as recipes } from './recipes.ts';
import { actions as settings } from './settings.ts';
import { actions as shell } from './shell.ts';
import { actions as today } from './today.ts';

/** The hosted entry's actions (signup., plan.), from apps/cloud/e2e/actions when that is the entry under test. */
const cloud = (await loadCloud<{ actions: Record<string, AdapterAction> }>('actions/index.ts'))?.actions ?? {};

/** Every adapter action, by name. One file per area (edit your own); names are prefixed with the area. */
export const actions: Record<string, AdapterAction> = { ...auth, ...calendar, ...chores, ...draw, ...idle, ...lists, ...meals, ...notes, ...photos, ...cloud, ...quality, ...recipes, ...settings, ...shell, ...today };
