// The Kalshi websocket on a thread of its own (data/kalshiWire.ts). The main
// process signs each connection and sends the url and headers; this thread
// reads the socket and posts back only what the app uses.
import { parentPort } from 'node:worker_threads'
import { KalshiWire } from './kalshiWire'

const port = parentPort!
const wire = new KalshiWire((e) => port.postMessage(e))
port.on('message', (m: { cmd: 'open'; url: string; headers: Record<string, string> } | { cmd: 'close' }) => {
  if (m.cmd === 'open') wire.open(m.url, m.headers)
  else wire.close()
})
