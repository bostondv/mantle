import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { markerFile, reusable } from './dev-server.ts';

test("only this checkout's live dev server is reused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-server-test-'));
  const server = net.createServer().listen(0, 'localhost');
  await new Promise((r) => server.once('listening', r));
  const port = String((server.address() as net.AddressInfo).port);
  try {
    assert.equal(await reusable(port, '/a', dir), false, 'something else holds the port');
    fs.writeFileSync(markerFile(port, dir), JSON.stringify({ pid: process.pid, root: '/a' }));
    assert.equal(await reusable(port, '/a', dir), true);
    assert.equal(await reusable(port, '/b', dir), false, 'another checkout');
    fs.writeFileSync(markerFile(port, dir), JSON.stringify({ pid: 2 ** 22, root: '/a' }));
    assert.equal(await reusable(port, '/a', dir), false, 'the process that started it is gone');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
