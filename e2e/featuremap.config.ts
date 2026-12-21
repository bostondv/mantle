import { defineConfig } from 'featuremap';
import { adapter } from './featuremap.adapter.ts';
import { features, journeys } from './features/index.ts';
import { perfProblems } from './features/perf.ts';

export default defineConfig({ adapter, features, journeys, lint: perfProblems });
