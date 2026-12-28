/**
 * The graph model of the business graph.
 *
 * This is the part of the tool that makes it a graph and not a table. Every
 * node has an id that can be derived again from the code it points at, so two
 * people who analyse the same repository produce the same ids and two graph
 * documents can be diffed, merged and kept in version control.
 *
 * Six kinds of node, seven kinds of edge:
 *
 * ```text
 *   capability ──served_by──▶ entry ──invokes──▶ symbol ──calls──▶ symbol
 *        ▲                       │                  │
 *        │                       │                  └──contains──▶ decision
 *        └──expresses── rule ───┘                      ▲
 *                    │            rule ──evidenced_at──┘
 *                    └──entry_contains_rule
 * ```
 *
 * The graph is *knowledge*, not code: it holds what has been worked out about
 * the product, anchored at the code that carries it. CodeGraph remains the
 * authority on the code itself.
 */

/**
 * Version of the graph document format.
 *
 * 1 — entries, rules, decisions, symbols, capabilities.
 * 2 — adds the `entry_contains_decision` edge: an entry owns a branch even
 *     when no symbol of the chain owns it.
 */
export const GRAPH_FORMAT_VERSION = 2

/** The kinds of node the graph holds. */
export type NodeKind =
  /** A product's core entrance, today an HTTP route. */
  | 'entry'
  /** A business capability, the thing a user wants to do. */
  | 'capability'
  /** A confirmed business rule, the product's own wording of the code. */
  | 'rule'
  /** A place where the code decides something; may or may not carry a rule. */
  | 'decision'
  /** A function or method in the code. */
  | 'symbol'
  /** A table, file, service or other thing the code touches. */
  | 'resource'

/** How much is known about a node. */
export type NodeStatus =
  /** A human (or a reviewed agent run) accepted this as product knowledge. */
  | 'confirmed'
  /** Extracted from the code, not yet accepted as product knowledge. */
  | 'candidate'
  /** Draft knowledge that is still being written. */
  | 'draft'

/** The kinds of edge the graph holds. */
export type EdgeKind =
  | 'entry_invokes_symbol'
  | 'symbol_calls_symbol'
  | 'symbol_contains_decision'
  | 'entry_contains_decision'
  | 'entry_contains_rule'
  | 'rule_evidenced_at_decision'
  | 'rule_evidenced_at_symbol'
  | 'rule_expresses_capability'
  | 'capability_served_by_entry'
  | 'symbol_reads_resource'
  | 'symbol_writes_resource'
  | 'rule_depends_on_rule'
  /** The entry takes its behaviour from a data source. */
  | 'entry_reads_resource'
  /** The entry puts behaviour into a data source. */
  | 'entry_writes_resource'
  /** The entry reaches this symbol at runtime, not through a static call. */
  | 'entry_reaches_symbol'
  /** The dispatch point hands the control to this implementation. */
  | 'decision_dispatches_to'

/** One node of the business graph. */
export interface GraphNode {
  /** Stable, derivable id. See the `*NodeId` helpers below. */
  id: string
  /** What kind of thing this is. */
  kind: NodeKind
  /** Human readable label, in the product's own language. */
  label: string
  /** Repository-relative path, when the node is anchored in code. */
  file?: string
  /** 1-based line number, when the node is anchored in code. */
  line?: number
  /** How much is known about this node. */
  status?: NodeStatus
  /** A sentence of extra context, e.g. the wording of a rule. */
  detail?: string
  /** Free-form attributes the exporters may show. */
  attrs?: Record<string, string | number | boolean>
}

/** One edge of the business graph. */
export interface GraphEdge {
  /** Stable id, derived from the endpoints and the kind. */
  id: string
  /** Id of the source node. */
  from: string
  /** Id of the target node. */
  to: string
  /** What the edge means. */
  kind: EdgeKind
  /** Optional label for the exporters. */
  label?: string
}

/** The project a graph document belongs to. */
export interface GraphProject {
  id: string
  name: string
  rootPath: string
}

/** A whole graph document. */
export interface GraphDocument {
  /** Format version, see {@link GRAPH_FORMAT_VERSION}. */
  version: number
  /** ISO timestamp of the moment the document was written. */
  generatedAt: string
  /** The project the graph describes. */
  project: GraphProject
  /** Every node, sorted by id so that documents diff cleanly. */
  nodes: GraphNode[]
  /** Every edge, sorted by id so that documents diff cleanly. */
  edges: GraphEdge[]
  /** A few counters for the header of the exporters. */
  stats: {
    nodes: number
    edges: number
    confirmed: number
    candidate: number
    capabilities: number
  }
}

/**
 * Turn a piece of text into an id-safe slug.
 *
 * Chinese characters survive on purpose: business terms in the product's own
 * language are the primary keys of this graph, and transliterating them would
 * throw away the thing that makes them findable.
 */
export function slugify(text: string): string {
  const cleaned = text
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}\-_.]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned.toLowerCase()
}

/** Id of an entry node: `entry:GET /api/alerts`. */
export function entryNodeId(method: string, path: string): string {
  return `entry:${method.toUpperCase()} ${path}`
}

/** Id of a capability node: `capability:告警中心`. */
export function capabilityNodeId(term: string): string {
  return `capability:${slugify(term)}`
}

/** Id of a rule node: `rule:<project>/GET /api/alerts#<rule id>`. */
export function ruleNodeId(
  projectId: string,
  method: string,
  path: string,
  ruleId: string,
): string {
  return `rule:${projectId}/${method.toUpperCase()} ${path}#${ruleId}`
}

/** Id of a decision node: `decision:backend/app/api/alerts.py:113`. */
export function decisionNodeId(file: string, line: number): string {
  return `decision:${file}:${line}`
}

/** Id of a symbol node: `symbol:backend/app/api/alerts.py:list_alerts`. */
export function symbolNodeId(file: string, symbol: string): string {
  return `symbol:${file}:${symbol}`
}

/** Id of a resource node: `resource:table:alerts`. */
export function resourceNodeId(kind: string, name: string): string {
  return `resource:${kind}:${name}`
}

/** Id of an edge: `<from> -> <to> #<kind>`. */
export function edgeId(from: string, to: string, kind: string): string {
  return `${from} -> ${to} #${kind}`
}

/**
 * Parse a decision id back into its file and line.
 *
 * The id format is `decision:<file>:<line>`, and the file may itself contain
 * colons, so the line is read from the end.
 */
export function parseDecisionId(
  id: string,
): { file: string; line: number } | null {
  if (!id.startsWith('decision:')) return null
  const rest = id.slice('decision:'.length)
  const index = rest.lastIndexOf(':')
  if (index <= 0) return null
  const file = rest.slice(0, index)
  const line = Number.parseInt(rest.slice(index + 1), 10)
  if (!Number.isFinite(line)) return null
  return { file, line }
}

/**
 * Collect the nodes and edges of a document into lookup maps.
 */
export function indexGraph(
  graph: GraphDocument,
): { nodes: Map<string, GraphNode>; edges: Map<string, GraphEdge> } {
  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, GraphEdge>()
  for (const node of graph.nodes) nodes.set(node.id, node)
  for (const edge of graph.edges) edges.set(edge.id, edge)
  return { nodes, edges }
}

/**
 * The edges that leave a node.
 */
export function outgoingEdges(
  graph: GraphDocument,
  nodeId: string,
): GraphEdge[] {
  return graph.edges.filter((edge) => edge.from === nodeId)
}

/**
 * The edges that arrive at a node.
 */
export function incomingEdges(
  graph: GraphDocument,
  nodeId: string,
): GraphEdge[] {
  return graph.edges.filter((edge) => edge.to === nodeId)
}
