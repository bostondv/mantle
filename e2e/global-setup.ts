import { warmServer } from './warm.ts';
import { BASE } from './env.ts';

export default async function globalSetup() {
  await warmServer(BASE, { rounds: 1, signIn: false } /* no extra device session for the specs to trip over */);
}
