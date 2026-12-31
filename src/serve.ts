/**
 * A small local server for the chain view.
 *
 * The exported page is a document: it can be opened, printed, archived. But a
 * document cannot take a request. This server is the other half: it serves the
 * same page, live, and gives the page its doors — so that the connect button
 * on the page has somewhere to send its request, and the wiring desk has
 * somewhere to write the changes a person makes.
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
  /** How the two talk to each other: rpc, mq, http. */
  channel?: string
  /** What happens when the call does not come back. */
  retry?: string
  /** Where the relation was seen, as `file:line`. */
  evidence?: string[]
  /** The door the relation starts at, when it is about one door and not a whole chain. */
  fromEntry?: { method: string; path: string }
  /** The door the relation ends at. */
  toEntry?: { method: string; path: string }
}

/** What the wiring desk may ask for. */
export interface ChainEditRequest {
  /** What to do: `set`, `move`, `remove` or `add`. */
  action: 'set' | 'move' | 'remove' | 'add'
  /** The chain that is changed. */
  chain: string
  /** What the chain is called. */
  title?: string
  /** What the chain is about. */
  summary?: string
  /** The door that is moved, removed or added. */
  method?: string
  /** The path of that door. */
  path?: string
  /** Where the door stands, counting from one. */
  to?: number
  /** Where the door is put, counting from one. */
  at?: number
}

/** What the wiring desk may ask for when it gives a step its lane. */
export interface LaneRequest {
  /** The chain the door belongs to. */
  chain?: string
  /** The door. */
  method: string
  /** The path of the door. */
  path: string
  /** Who is answerable for it. */
  lane: string
}

/** What the server needs to answer a request. */
export interface ChainServerOptions {
  /** The address to listen on. Defaults to 127.0.0.1. */
  host?: string
  /** The port to listen on. Defaults to 7317; 0 asks the system for a free one. */
  port?: number
  /** Build the page for the current state of the knowledge base. */
  renderPage: () => Promise<string>
  /** Build the wiring desk for the current state of the knowledge base. */
  renderWiring?: () => Promise<string>
  /** The connection requests of the project. */
  listProposals: () => Promise<ChainLinkProposal[]>
  /** Ask for two chains to be joined. */
  propose: (request: ProposalRequest) => Promise<ChainLinkProposal>
  /** Decide one connection request. */
  decide?: (id: string, decision: 'approved' | 'rejected') => Promise<void>
  /** Change a chain: its name, its summary or the place of one of its steps. */
  editChain?: (request: ChainEditRequest) => Promise<void>
  /** Give a step its lane. */
  setLane?: (request: LaneRequest) => Promise<void>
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
 * Read a JSON body, and answer with the error when it is not one.
 *
 * The answer is written here, so the caller gets `undefined` back and stops.
 */
async function readJson(request: IncomingMessage, response: ServerResponse): Promise<unknown> {
  const raw = await readBody(request)
  try {
    return JSON.parse(raw)
  } catch {
    sendJson(response, 400, { error: 'the body is not JSON' })
    return undefined
  }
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
    if (method === 'GET' && url.pathname === '/wiring') {
      if (!options.renderWiring) {
        sendJson(response, 404, { error: 'this server has no wiring desk' })
        return
      }
      sendHtml(response, 200, await options.renderWiring())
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
        channel: typeof body.channel === 'string' ? body.channel : undefined,
        retry: typeof body.retry === 'string' ? body.retry : undefined,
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
    if (method === 'POST' && url.pathname === '/api/proposals/decide') {
      if (!options.decide) {
        sendJson(response, 404, { error: 'this server cannot decide proposals' })
        return
      }
      const body = (await readJson(request, response)) as {
        id?: unknown
        decision?: unknown
      }
      if (!body) return
      if (typeof body.id !== 'string' || !body.id.trim()) {
        sendJson(response, 400, { error: 'the id of the proposal is needed' })
        return
      }
      const decision = body.decision === 'rejected' ? 'rejected' : 'approved'
      await options.decide(body.id.trim(), decision)
      log(`decided: ${body.id.trim()} → ${decision}`)
      sendJson(response, 200, { id: body.id.trim(), status: decision })
      return
    }
    if (method === 'POST' && url.pathname === '/api/wiring/chain') {
      if (!options.editChain) {
        sendJson(response, 404, { error: 'this server cannot change chains' })
        return
      }
      const body = (await readJson(request, response)) as Partial<ChainEditRequest>
      if (!body) return
      const action = body.action
      if (action !== 'set' && action !== 'move' && action !== 'remove' && action !== 'add') {
        sendJson(response, 400, { error: 'the action must be set, move, remove or add' })
        return
      }
      const chain = typeof body.chain === 'string' ? body.chain.trim() : ''
      if (!chain) {
        sendJson(response, 400, { error: 'the name of the chain is needed' })
        return
      }
      await options.editChain({
        action,
        chain,
        title: typeof body.title === 'string' ? body.title : undefined,
        summary: typeof body.summary === 'string' ? body.summary : undefined,
        method: typeof body.method === 'string' ? body.method : undefined,
        path: typeof body.path === 'string' ? body.path : undefined,
        to: typeof body.to === 'number' ? body.to : undefined,
        at: typeof body.at === 'number' ? body.at : undefined,
      })
      log(`chain ${action}: ${chain}`)
      sendJson(response, 200, { ok: true })
      return
    }
    if (method === 'POST' && url.pathname === '/api/wiring/lane') {
      if (!options.setLane) {
        sendJson(response, 404, { error: 'this server cannot set lanes' })
        return
      }
      const body = (await readJson(request, response)) as Partial<LaneRequest>
      if (!body) return
      const method_ = typeof body.method === 'string' ? body.method.trim() : ''
      const path = typeof body.path === 'string' ? body.path.trim() : ''
      if (!method_ || !path) {
        sendJson(response, 400, { error: 'the door is needed' })
        return
      }
      await options.setLane({
        chain: typeof body.chain === 'string' ? body.chain : undefined,
        method: method_,
        path,
        lane: typeof body.lane === 'string' ? body.lane : '',
      })
      log(`lane: ${method_} ${path}`)
      sendJson(response, 200, { ok: true })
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
