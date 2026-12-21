import { warmServer } from '../warm.ts';
import { BASE } from './env.ts';

/** Warm the server before any timing, so timings measure the app, not the server's first breath (see ../warm.ts). */
export default async function globalSetup() {
  await warmServer(BASE);
}
