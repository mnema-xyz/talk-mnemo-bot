import assert from 'node:assert/strict'
import { pbkdf2 } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { it } from 'node:test'
import { startHealthServer } from '../src/health.ts'

async function health(connected: boolean, workerMs?: number): Promise<unknown[]> {
  const server = await startHealthServer('127.0.0.1', 0, { connected: () => connected, details: () => ({ version: 'x' }) }, workerMs)
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/healthz`)
    return [res.status, await res.json()]
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

it('health: ok while connected, 503 otherwise', async () => {
  assert.deepEqual(await health(true), [200, { status: 'ok', version: 'x' }])
  assert.deepEqual(await health(false), [503, { status: 'disconnected', version: 'x' }])
})

it('health: 503 while no worker thread is free', async () => {
  // Work for every thread that lasts many times longer than the limit.
  const work = Promise.all(Array.from({ length: 16 }, () => new Promise((done) => { pbkdf2('p', 's', 400_000, 64, 'sha512', done) })))
  assert.deepEqual(await health(true, 20), [503, { status: 'stuck', version: 'x' }])
  await work
  assert.deepEqual(await health(true), [200, { status: 'ok', version: 'x' }])
})
