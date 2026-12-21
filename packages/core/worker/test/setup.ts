import { loadExampleHousehold } from './household.ts';

// Runs before each test file. The home household's object migrates itself when it starts; here it gets the example household.
await loadExampleHousehold();
