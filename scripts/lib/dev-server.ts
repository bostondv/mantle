/**
 * One dev server for a whole task: `npm run e2e -- --serve` starts it on the e2e port with its own seeded state, and later e2e
 * runs from the same checkout find it here and use it instead of starting their own. A marker file names the checkout and the
 * process, so a server of another checkout, a preview build or a stale marker is never reused.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const markerFile = (port: string, dir = os.tmpdir()): string => path.join(dir, `mantle-e2e-server-${port}.json`);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const listening = (port: string): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.connect({ port: Number(port), host: 'localhost' });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });

/** True when the server on `port` is this checkout's `--serve`. */
export async function reusable(port: string, root: string, dir = os.tmpdir()): Promise<boolean> {
  try {
    const marker = JSON.parse(fs.readFileSync(markerFile(port, dir), 'utf8')) as { pid: number; root: string };
    return marker.root === root && alive(marker.pid) && (await listening(port));
  } catch {
    return false;
  }
}
