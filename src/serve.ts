/**
 * A small local server for the chain view.
 *
 * The exported page is a document: it can be opened, printed, archived. But a
 * document cannot take a request. This server is the other half: it serves the
 * same page, live, and gives the page one door — `POST /api/proposals` — so
 * that the connect button on the page has somewhere to send its request.
 *
 * The server never joins anything by itself. A request becomes a proposal and
 * waits for a decision, exactly like a request made from the command line.
 */

import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChainLinkProposal } from './protocol.js'

/** What the page may ask for. */
export interface ProposalRequest {
  /** The chain that comes first. */
  from: string
  /** The chain that comes after. */
  to: string
  /** One sentence: why the two chains should be joined. */
  reason?: string
  /** What the two stand on the way to each other: a table, a file, a topic. */
  via?: string
  /** Where the relation was seen, as `file:line`. */
  evidence?: string[]
  /** The door the relation starts at, when it is about one door and not a whole chain. */
  fromEntry?: { method: string; path: string }
  /** The door the relation ends at. */
  toEntry?: { method: string; path: string }
}

/** What the server needs to answer a request. */
export interface ChainServerOptions {
  /** The address to listen on. Defaults to 127.0.0.1. */
  host?: string
  /** The port to listen on. Defaults to 7317; 0 asks the system for a free one. */
  port?: number
  /** Build the page for the current state of the knowledge base. */
  renderPage: () => Promise<string>
  /** The connection requests of the project. */
  listProposals: () => Promise<ChainLinkProposal[]>
  /** Ask for two chains to be joined. */
  propose: (request: ProposalRequest) => Promise<ChainLinkProposal>
  /** A line to print when something happens. */
  log?: (message: string) => void
}

/** A running server. */
export interface ChainServer {
  /** The address the page is served from. */
  url: string
  /** Stop the server. */
  close: () => Promise<void>
}

/** The most a request may carry. */
const MAX_BODY = 64 * 1024

/** Read the body of a request, with a limit. */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.length
    if (size > MAX_BODY) throw new Error('the request is too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Answer with JSON. */
function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

/** Answer with HTML. */
function sendHtml(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

/**
 * Start the server.
 *
 * The server only listens on the loopback address by default: it writes to
 * the knowledge base, so it belongs to the machine it runs on.
 */
export async function startChainServer(options: ChainServerOptions): Promise<ChainServer> {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 7317
  const log = options.log ?? ((): void => {})

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void handle(request, response).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      log(`! ${message}`)
      if (!response.headersSent) sendJson(response, 500, { error: message })
      else response.end()
    })
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', `http://${host}:${port}`)
    const method = request.method ?? 'GET'

    if (method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      sendHtml(response, 200, await options.renderPage())
      return
    }
    if (method === 'GET' && url.pathname === '/api/proposals') {
      sendJson(response, 200, { proposals: await options.listProposals() })
      return
    }
    if (method === 'POST' && url.pathname === '/api/proposals') {
      const raw = await readBody(request)
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        sendJson(response, 400, { error: 'the body is not JSON' })
        return
      }
      const body = parsed as Partial<ProposalRequest>
      const from = typeof body.from === 'string' ? body.from.trim() : ''
      const to = typeof body.to === 'string' ? body.to.trim() : ''
      if (!from || !to) {
        sendJson(response, 400, { error: 'from and to are both needed' })
        return
      }
      const entry = (value: unknown): { method: string; path: string } | undefined => {
        if (!value || typeof value !== 'object') return undefined
        const door = value as { method?: unknown; path?: unknown }
        const method = typeof door.method === 'string' ? door.method.trim() : ''
        const path = typeof door.path === 'string' ? door.path.trim() : ''
        return method && path ? { method, path } : undefined
      }
      const proposal = await options.propose({
        from,
        to,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        via: typeof body.via === 'string' ? body.via : undefined,
        evidence: Array.isArray(body.evidence)
          ? body.evidence.filter((item): item is string => typeof item === 'string')
          : undefined,
        fromEntry: entry(body.fromEntry),
        toEntry: entry(body.toEntry),
      })
      log(`proposed: ${from} → ${to} (${proposal.id})`)
      sendJson(response, 201, proposal)
      return
    }
    sendJson(response, 404, { error: `no route for ${method} ${url.pathname}` })
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  return {
    url: `http://${host}:${actualPort}/`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  }
}
