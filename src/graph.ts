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
  resourceNodeId,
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

  // The runtime bindings: the relations a static analyser cannot see.
  //
  // The code says "read the configuration, then run every rule it names";
  // *which* rules that is lives in a table, in a file or in a service, and
  // only somebody who can reach that data — an agent with a database
  // connection, or a person who knows the product — can say so.
  //
  // The graph draws it as a shared resource: the entry that writes the data
  // and the entry that reads it are connected through the same node, so the
  // flow between two doors becomes visible even though no code calls the
  // other door.
  const bindings = store.listBindings({ projectId: project.id })
  for (const binding of bindings) {
    const status: NodeStatus = binding.status === 'confirmed' ? 'confirmed' : 'candidate'
    const evidenceText = binding.evidence
      .map((item) => `${item.kind}: ${item.detail}`)
      .join('; ')

    // The data that decides, as a node of its own. Several entries may share
    // the same data, so the evidence of every binding that points at it is
    // kept together: the node answers "what is behind this table?".
    const resourceId = resourceNodeId(binding.source.kind, binding.source.name)
    const existingResource = nodes.get(resourceId)
    if (existingResource) {
      const seen = new Set(
        String(existingResource.attrs?.evidence ?? '')
          .split('; ')
          .filter(Boolean),
      )
      for (const item of binding.evidence) {
        const text = `${item.kind}: ${item.detail}`
        if (!seen.has(text)) seen.add(text)
      }
      // The same data can be written, read and dispatched at once — the node
      // keeps every mode it was seen in, so a reader can tell that the rules
      // are both stored here and handed out here.
      const modes = new Set(
        String(existingResource.attrs?.mode ?? '')
          .split(', ')
          .filter(Boolean),
      )
      modes.add(binding.mode)
      existingResource.attrs = {
        ...existingResource.attrs,
        mode: [...modes].join(', '),
        evidence: [...seen].join('; '),
      }
      if (!existingResource.detail && binding.source.detail) {
        existingResource.detail = binding.source.detail
      }
      if (existingResource.status !== 'confirmed' && binding.status === 'confirmed') {
        existingResource.status = 'confirmed'
      }
    } else {
      addNode({
        id: resourceId,
        kind: 'resource',
        label: binding.source.name,
        status,
        detail: binding.source.detail || undefined,
        attrs: {
          sourceKind: binding.source.kind,
          mode: binding.mode,
          evidence: evidenceText,
        },
      })
    }

    // The place in code where the relation happens.
    const siteSymbol = binding.site.symbol?.trim() || basename(binding.site.file)
    const siteSymbolId = symbolNodeId(binding.site.file, siteSymbol)
    addNode({
      id: siteSymbolId,
      kind: 'symbol',
      label: siteSymbol,
      file: binding.site.file,
      line: binding.site.line,
      status,
      detail: `the site where the product is assembled by data (${binding.mode})`,
      attrs: { role: 'dispatch site', language: '' },
    })

    const siteDecisionId = decisionNodeId(binding.site.file, binding.site.line)
    const existingDecision = nodes.get(siteDecisionId)
    if (existingDecision) {
      existingDecision.attrs = {
        ...existingDecision.attrs,
        bindingId: binding.id,
        bindingMode: binding.mode,
      }
      if (existingDecision.status !== 'confirmed') existingDecision.status = status
    } else {
      addNode({
        id: siteDecisionId,
        kind: 'decision',
        label: `${binding.site.file}:${binding.site.line}`,
        file: binding.site.file,
        line: binding.site.line,
        status,
        detail: `takes its behaviour from ${binding.source.kind} ${binding.source.name}`,
        attrs: { bindingId: binding.id, bindingMode: binding.mode },
      })
    }

    // The site reads the data, and the site is where the control is handed on.
    addEdge(siteSymbolId, siteDecisionId, 'symbol_contains_decision')
    addEdge(
      siteSymbolId,
      resourceId,
      binding.mode === 'write' ? 'symbol_writes_resource' : 'symbol_reads_resource',
      binding.source.name,
    )

    // The implementations the site may end up in.
    for (const target of binding.targets) {
      const targetSymbol = target.symbol?.trim() || basename(target.file)
      const targetId = symbolNodeId(target.file, targetSymbol)
      addNode({
        id: targetId,
        kind: 'symbol',
        label: target.label || targetSymbol,
        file: target.file,
        line: target.line,
        status,
        detail: 'one of the implementations the site may hand the control to',
        attrs: { role: 'implementation', language: '' },
      })
      addEdge(siteDecisionId, targetId, 'decision_dispatches_to', target.label)
    }

    // The entry the binding belongs to.
    if (binding.method && binding.path) {
      const entryId = entryNodeId(binding.method, binding.path)
      if (!nodes.has(entryId)) {
        addNode({
          id: entryId,
          kind: 'entry',
          label: `${binding.method} ${binding.path}`,
          status: 'candidate',
          detail: 'known through a runtime binding; the entry has not been analysed yet',
          attrs: {
            method: binding.method,
            path: binding.path,
            product: '',
            rules: 0,
            branches: 0,
            operationId: '',
          },
        })
        warnings.push(
          `${binding.method} ${binding.path} is in the graph only through a binding — analyse it to fill in the chain and the branches.`,
        )
      }
      addEdge(entryId, siteSymbolId, 'entry_reaches_symbol')
      addEdge(entryId, siteDecisionId, 'entry_contains_decision')
      addEdge(
        entryId,
        resourceId,
        binding.mode === 'write' ? 'entry_writes_resource' : 'entry_reads_resource',
        binding.source.name,
      )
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
