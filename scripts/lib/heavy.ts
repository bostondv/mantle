/**
 * One heavy job at a time on a machine that has the `heavy` wrapper (`heavy CMD...`: a machine-wide lock, reentrant, released when
 * CMD exits). e2e, quality and verify call underHeavy() first, which runs the script again under the lock. Where there is no
 * wrapper (CI, other machines) it does nothing. HEAVY_BIN names another wrapper; HEAVY_BIN='' turns it off.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function heavyBin(env: Record<string, string | undefined> = process.env): string | null {
  const bin = env.HEAVY_BIN ?? path.join(os.homedir(), '.local/bin/heavy');
  return bin && fs.existsSync(bin) ? bin : null;
}

/** Returns at once when the lock is held or there is none to take; otherwise never returns (it exits with the locked run's status). */
export async function underHeavy(): Promise<void> {
  const bin = heavyBin();
  if (!bin || process.env.HEAVY_HELD) return;
  const child = spawn(bin, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
  for (const sig of ['SIGTERM', 'SIGHUP'] as const) process.on(sig, () => child.kill(sig));
  // Ctrl-C reaches the whole process group: the locked run handles it, this one waits for it
  process.on('SIGINT', () => {});
  const code = await new Promise<number>((resolve) => {
    child.once('error', (err) => (console.error(`heavy: ${err.message}`), resolve(1)));
    child.once('close', (status) => resolve(status ?? 1));
  });
  process.exit(code);
}
