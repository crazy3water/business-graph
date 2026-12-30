/**
 * Build the graph document from the knowledge base.
 *
 * The graph is what the tool is for: entries (the product's doors), the rules
 * that live behind them, the decisions in the code that carry those rules,
 * the symbols that connect them, and the capabilities the whole thing serves.
 *
 * This function is pure knowledge — it reads what has been stored and never
 * touches the repository. The live view of the code (the call chain and the
 * decision candidates of this moment) is added by the query layer, because it
 * needs a CodeGraph index and because it changes every time the code moves.
 */
import { basename, resolve } from 'node:path'

import type {
  GraphDocument,
  GraphEdge,
  GraphNode,
  NodeKind,
  NodeStatus,
} from './model.js'
import {
  GRAPH_FORMAT_VERSION,
  capabilityNodeId,
  decisionNodeId,
  edgeId,
  entryNodeId,
  ruleNodeId,
  symbolNodeId,
} from './model.js'
import type { ProductEntry } from './protocol.js'
import type { KnowledgeStore } from './store.js'

/** Options of {@link buildGraph}. */
export interface BuildGraphOptions {
  /** Root path of the project. Defaults to the most recently used project. */
  projectRoot?: string
  /** Maximum number of entries to include. */
  limit?: number
  /** Include the call chain of the entries. */
  includeChain?: boolean
  /**
   * How many branches one entry may show.
   *
   * An entry can have dozens of `if` statements in its chain. The graph can
   * only show a readable number of them, so the branches with the highest
   * score are kept. The rest stay in the knowledge base.
   */
  maxCandidatesPerEntry?: number
}

/** The result of {@link buildGraph}. */
export interface BuildGraphResult {
  graph: GraphDocument
  warnings: string[]
}

/**
 * Build the graph of one project.
 */
export function buildGraph(
  store: KnowledgeStore,
  options: BuildGraphOptions = {},
): BuildGraphResult {
  const warnings: string[] = []
  const project = pickProject(store, options.projectRoot)
  if (!project) {
    return {
      graph: emptyGraph(options.projectRoot ?? ''),
      warnings: [
        'no project is registered yet. Analyse a route first, or pass --project with the repository path.',
      ],
    }
  }

  const limit = Math.max(1, Math.min(options.limit ?? 2000, 2000))
  const { profiles } = store.queryProfiles({ projectId: project.id, limit })
  const entries = profiles
    .map((summary) => store.getProfile(summary.id))
    .filter((profile): profile is ProductEntry => profile !== null)

  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, GraphEdge>()

  const addNode = (node: GraphNode): void => {
    if (!nodes.has(node.id)) nodes.set(node.id, node)
  }
  const addEdge = (
    from: string,
    to: string,
    kind: GraphEdge['kind'],
    label?: string,
  ): void => {
    const id = edgeId(from, to, kind)
    if (edges.has(id)) return
    edges.set(id, { id, from, to, kind, label })
  }

  for (const profile of entries) {
    const entryId = entryNodeId(profile.method, profile.path)
    const chain = options.includeChain === false ? [] : profile.chain
    const status: NodeStatus = profile.status === 'confirmed' ? 'confirmed' : 'candidate'

    addNode({
      id: entryId,
      kind: 'entry',
      label: profile.title || `${profile.method} ${profile.path}`,
      file: chain[0]?.file,
      line: chain[0]?.line,
      status,
      detail: profile.summary || undefined,
      attrs: {
        method: profile.method,
        path: profile.path,
        product: profile.product,
        rules: profile.rules.length,
        branches: profile.candidates?.length ?? 0,
        operationId: profile.operationId ?? '',
      },
    })
    // The capability the entry serves.
    const product = profile.product.trim()
    if (product) {
      const capabilityId = capabilityNodeId(product)
      addNode({
        id: capabilityId,
        kind: 'capability',
        label: product,
        status,
        detail: profile.summary || undefined,
      })
      addEdge(capabilityId, entryId, 'capability_served_by_entry')
    }

    // The symbols of the call chain.
    let previousSymbolId: string | null = null
    for (const step of chain) {
      const symbolId = symbolNodeId(step.file, step.symbol)
      addNode({
        id: symbolId,
        kind: 'symbol',
        label: step.symbol,
        file: step.file,
        line: step.line,
        status: 'candidate',
        detail: step.role,
        attrs: { role: step.role, language: step.language ?? '' },
      })
      if (previousSymbolId === null) {
        addEdge(entryId, symbolId, 'entry_invokes_symbol')
      } else {
        addEdge(previousSymbolId, symbolId, 'symbol_calls_symbol')
      }
      previousSymbolId = symbolId
    }

    // The branches of this entry: the places where the code decides
    // something. A candidate is not a rule — it is a place a rule may live,
    // and the place an assessment has to look at.
    const candidateLimit = Math.max(0, options.maxCandidatesPerEntry ?? 24)
    const candidates = [...(profile.candidates ?? [])]
      .sort((a, b) => b.importance - a.importance || a.file.localeCompare(b.file))
      .slice(0, candidateLimit)

    for (const candidate of candidates) {
      const decisionId = decisionNodeId(candidate.file, candidate.line)
      const existing = nodes.get(decisionId)
      if (existing) {
        // The branch is already in the graph. A rule may upgrade it later.
        if (existing.status !== 'confirmed') {
          existing.status = 'candidate'
          existing.detail = candidate.condition || candidate.text
        }
      } else {
        nodes.set(decisionId, {
          id: decisionId,
          kind: 'decision',
          label: `${candidate.file}:${candidate.line}`,
          file: candidate.file,
          line: candidate.line,
          status: 'candidate',
          detail: candidate.condition || candidate.text,
          attrs: {
            decisionKind: candidate.kind,
            importance: candidate.importance,
            reasons: candidate.reasons.join('; '),
          },
        })
      }

      // The symbol that owns the branch, when the chain knows it.
      for (const step of chain) {
        if (step.file !== candidate.file) continue
        addEdge(symbolNodeId(step.file, step.symbol), decisionId, 'symbol_contains_decision')
      }
      // The entry owns every branch inside its own chain. This is the edge
      // that survives when the symbols are folded away, so the picture still
      // says "this interface, these decisions" without the dust between them.
      addEdge(entryId, decisionId, 'entry_contains_decision')
    }

    // The rules and the decisions they point at.
    for (const rule of profile.rules) {
      const ruleId = ruleNodeId(project.id, profile.method, profile.path, rule.id)
      addNode({
        id: ruleId,
        kind: 'rule',
        label: rule.title,
        status,
        detail: rule.statement || undefined,
        attrs: { ruleKind: rule.kind, entry: `${profile.method} ${profile.path}` },
      })
      addEdge(entryId, ruleId, 'entry_contains_rule')

      if (product) {
        addEdge(ruleId, capabilityNodeId(product), 'rule_expresses_capability')
      }

      for (const evidence of rule.evidence ?? []) {
        const decisionId = decisionNodeId(evidence.file, evidence.line)
        const existing = nodes.get(decisionId)
        if (existing) {
          // The branch was already drawn as a candidate. A rule that points at
          // it says the branch carries product meaning.
          existing.status = status
          existing.detail = evidence.quote || rule.title
          existing.attrs = {
            ...existing.attrs,
            ruleId: rule.id,
            ruleTitle: rule.title,
          }
        } else {
          addNode({
            id: decisionId,
            kind: 'decision',
            label: `${evidence.file}:${evidence.line}`,
            file: evidence.file,
            line: evidence.line,
            status,
            detail: evidence.quote || rule.title,
            attrs: { ruleId: rule.id, ruleTitle: rule.title },
          })
        }
        addEdge(ruleId, decisionId, 'rule_evidenced_at_decision')

        // When the decision sits in a file of the chain, the symbol that owns
        // it is the one that carries the rule.
        for (const step of chain) {
          if (step.file !== evidence.file) continue
          addEdge(symbolNodeId(step.file, step.symbol), decisionId, 'symbol_contains_decision')
        }
      }
    }
  }

  const nodeList = [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id))
  const edgeList = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id))

  const graph: GraphDocument = {
    version: GRAPH_FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    project: {
      id: project.id,
      name: project.name || basename(project.rootPath),
      rootPath: project.rootPath,
    },
    nodes: nodeList,
    edges: edgeList,
    stats: {
      nodes: nodeList.length,
      edges: edgeList.length,
      confirmed: nodeList.filter((node) => node.status === 'confirmed').length,
      candidate: nodeList.filter((node) => node.status === 'candidate').length,
      capabilities: nodeList.filter((node) => node.kind === 'capability').length,
    },
  }

  if (entries.length === 0) {
    warnings.push(
      `the project ${project.name} has no analysed entry yet, so the graph only holds what was written down.`,
    )
  }

  return { graph, warnings }
}

/**
 * An empty graph, used when there is nothing to show yet.
 */
export function emptyGraph(rootPath: string): GraphDocument {
  return {
    version: GRAPH_FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    project: {
      id: '',
      name: rootPath ? basename(rootPath) : '',
      rootPath: resolve(rootPath || '.'),
    },
    nodes: [],
    edges: [],
    stats: {
      nodes: 0,
      edges: 0,
      confirmed: 0,
      candidate: 0,
      capabilities: 0,
    },
  }
}

/**
 * The project a call is about.
 */
function pickProject(store: KnowledgeStore, rootPath?: string) {
  if (rootPath?.trim()) {
    const root = resolve(rootPath.trim())
    return store.getProjectByPath(root) ?? store.listProjects().find((p) => p.rootPath === root) ?? null
  }
  const projects = store.listProjects()
  return projects[0] ?? null
}

/**
 * The kinds of node the graph can hold, in the order the UI lists them.
 */
export const NODE_KINDS: readonly NodeKind[] = [
  'entry',
  'capability',
  'rule',
  'decision',
  'symbol',
  'resource',
]
