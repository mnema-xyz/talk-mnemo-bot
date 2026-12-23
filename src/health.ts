// A tiny HTTP endpoint for container health checks and monitoring.
//   GET /healthz  200 while connected to Mnema Talk and able to work, 503 otherwise
//   GET /readyz   the same (kept for orchestrators that ask for both)
// The answer holds state and counters only, never content or secrets.
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'

export interface HealthState {
  connected: () => boolean
  details: () => Record<string, unknown>
}

/** Docker's check waits 5 seconds, so the answer has to come before that. */
const WORKER_MS = 3000

/** Whether one of Node's worker threads still takes work. Name lookups need
 * them: without one Mnemo looks connected but reaches nobody. */
function workersAnswer(limitMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { resolve(false) }, limitMs)
    randomBytes(1, () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

export function startHealthServer(host: string, port: number, state: HealthState, workerMs = WORKER_MS): Promise<Server> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]
    if (req.method !== 'GET' || (path !== '/healthz' && path !== '/readyz')) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found\n')
      return
    }
    void workersAnswer(workerMs).then((working) => {
      const status = !working ? 'stuck' : state.connected() ? 'ok' : 'disconnected'
      res
        .writeHead(status === 'ok' ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ status, ...state.details() }) + '\n')
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve(server)
    })
  })
}
