/**
 * The business chain.
 *
 * A chain is not stored anywhere: it is what the entries of one product look
 * like once the seams between them are taken into account. Two entries belong
 * to the same chain when they carry the same product name, and the seams — the
 * places where one entry writes what another one reads, or where one entry
 * reaches the handler of another — decide in which order the chain runs.
 *
 * Nothing here calls a model. The tool only reads what the harness recorded
 * and answers questions about it; the judgement of what joins two boundaries
 * is left to the reader, and `business-graph propose link` is how a join is written down.
 */
import type { ChainNode } from './analysis.js'
import { buildCallChain, chainToSteps, resolveRoute } from './analysis.js'
import type { CodeGraph, CodeGraphRoute } from './codegraph.js'
import { slugify } from './model.js'
import type {
  BusinessRule,
  ChainLinkProposal,
  ChainStep,
  DecisionCandidate,
  ProductEntry,
  ProfileStatus,
} from './protocol.js'
import type { KnowledgeStore } from './store.js'

/* ------------------------------------------------------------------ */
/* types                                                               */
/* ------------------------------------------------------------------ */

/**
 * A file that every entry walks through — a helper, a shared library — says
 * nothing about whether two entries are one thing. Only a file that belongs
 * to the code itself is worth reporting.
 */
export function isInfrastructure(file: string): boolean {
  const parts = file.split('/')
  const name = parts[parts.length - 1] ?? file
  const directories = parts.slice(0, -1)
  if (
    directories.some((part) =>
      /^(utils?|helpers?|common|shared|libs?|support|infra|infrastructure|mixins?|constants?)$/i.test(part),
    )
  ) {
    return true
  }
  return /(utils?|helpers?|common|shared|mixins?|constants?)/i.test(name)
}

/** What joins two steps of a chain. */
export type SeamKind =
  /** One boundary reaches the handler of the next one in the code. */
  | 'code'
  /** One boundary hands its result to another one. */
  | 'link'

/** The join between two steps of a chain. */
export interface Seam {
  kind: SeamKind
  /** One sentence: what joins the two steps. */
  detail: string
  /**
   * What the two stand on the way to each other: a table, a file, a topic.
   *
   * Only a person or an agent that read the code knows this, so it is
   * written down with the link and never worked out.
   */
  via?: string
  /** Where the first step hands the data over. */
  site?: { file: string; line: number; symbol?: string }
  /**
   * How the two talk to each other: rpc, mq, http, a table, a file.
   *
   * The code says which function calls which; it never says that the call
   * goes over the wire, or through a queue. Only a person or an agent that
   * read it knows, so it is written down with the link.
   */
  channel?: string
  /**
   * What happens when the call does not come back: the number of tries, the
   * back-off, the queue that swallows it.
   */
  retry?: string
  /** The chain on the other side, for a link seam. */
  toChain?: string
  /** The chain this link starts in, for a link seam. */
  fromChain?: string
  /** The proposal the link was decided in. */
  proposalId?: string
  /** `candidate` until somebody confirmed the fact. */
  status: 'candidate' | 'confirmed'
}

/** One chain joined to another. */
export interface ChainLink {
  /** The other chain. */
  chain: string
  /** Which way the relation goes. */
  direction: 'in' | 'out'
  /** The entry of this chain that is part of the relation. */
  entry: { method: string; path: string; title: string }
  /** The entry of the other chain. */
  other: { method: string; path: string; title: string }
  /** One sentence: what joins the two chains. */
  detail: string
  /** How the two talk to each other: rpc, mq, http, a table, a file. */
  channel?: string
  /** What happens when the call does not come back. */
  retry?: string
  /** The proposal the decision was made in. */
  proposalId?: string
  status: 'candidate' | 'confirmed'
}

/** What a chain does not know yet. */
export type ChainGapKind =
  /** Two steps of the chain are not joined by anything. */
  | 'no_seam'
  /** The code behind a step could not be read. */
  | 'no_chain'
  /** A step has no rule yet. */
  | 'no_rules'
  /** A step was never confirmed by a person. */
  | 'unconfirmed'

/** One thing a chain does not know yet. */
export interface ChainGap {
  kind: ChainGapKind
  /** One sentence. */
  message: string
  /** What would close it. */
  action: string
}

/** One step of a chain: one entry of the product. */
export interface BusinessStep {
  /** 1-based position in the chain. */
  order: number
  method: string
  path: string
  title: string
  summary: string
  /** The product the step belongs to. */
  product: string
  status: ProfileStatus
  /** The join that brings the flow into this step. */
  seamIn?: Seam
  /**
   * The relation somebody wrote down between the step before this one and this
   * step: what the first one hands over. It is missing when the order of the
   * chain was written down but the relation was not.
   */
  linkIn?: Seam
  /**
   * The lane this step works in — who is answerable for it.
   *
   * It is written down on the door; when nobody wrote it down it falls back
   * to the module the code lives in, and the view says which of the two it is.
   */
  lane: string
  /** Where the lane came from: somebody wrote it down, or it was read from the code. */
  laneSource: 'written' | 'module'
  /**
   * The branches of this step: the places where the code decides something.
   *
   * They are not rules yet — they are the places a rule may live, and the
   * place the swimlane looks to show where a step forks.
   */
  branches: DecisionCandidate[]
  /** The call chain the code shows — the raw material the chain is made of. */
  chain: ChainStep[]
  /** The rules that were written down for this step. */
  rules: BusinessRule[]
  /** What is still missing on this step. */
  gaps: ChainGap[]
}

/** One business chain of a project. */
export interface BusinessChain {
  /** Stable id inside the project. */
  id: string
  /** The project the chain belongs to. */
  projectId: string
  /** The product the chain belongs to. */
  name: string
  /** What the chain is called, in the language of the business. */
  title: string
  /** One sentence about the chain. */
  summary: string
  /** Whether the order of the doors was written down by somebody. */
  composed: boolean
  /** The steps, in the order the seams give. */
  steps: BusinessStep[]
  /** Every seam inside the chain, not only the ones between neighbours. */
  seams: Seam[]
  /** The other chains this one is joined to. */
  links: ChainLink[]
  /** The files the chain touches. */
  files: string[]
  /** What the chain does not know yet. */
  gaps: ChainGap[]
}

/** One entry of the project, as a chain sees it. */
export interface ChainEntry {
  method: string
  path: string
  title: string
  /** The product the entry belongs to today; empty when it belongs to none. */
  product: string
}

/** A pair of entries that looks like one chain but is not joined yet. */
export interface SeamCandidate {
  id: string
  kind:
    /** One boundary reaches the other in code, but they are not one chain yet. */
    | 'code'
    /** They are in one chain, but nothing joins the two steps. */
    | 'missing'
    /**
     * The order of the chain was written down, but what one step hands to the
     * next was not.
     */
    | 'no_reason'
  /** One sentence: why this pair is interesting. */
  reason: string
  /** What the reader should do with it. */
  action: string
  from: ChainEntry
  to: ChainEntry
  /** Where in code the relation happens, when it is known. */
  site?: { file: string; line: number; symbol?: string }
  /** How much the pair can be trusted. */
  status: 'candidate' | 'confirmed'
  /** The products the two entries belong to today. */
  products: { from: string; to: string }
  /**
   * The request that would answer this candidate.
   *
   * A person runs it on the command line; an agent calls the same thing
   * through the plugin. Both read it from here, so neither has to work out
   * which two entries the candidate is about.
   */
  proposal?: {
    /** The chain that comes first. */
    from: string
    /** The chain that comes after. */
    to: string
    /** The step that hands the result over. */
    from_entry: { method: string; path: string }
    /** The step that picks the result up. */
    to_entry: { method: string; path: string }
  }
}

/**
 * How a candidate is called in the words of a person.
 *
 * The kind is for machines; this is what the reader sees.
 */
export const SEAM_CANDIDATE_LABELS: Record<string, string> = {
  code: '代码上相邻',
  missing: '链上没有缝',
  no_reason: '还没写为什么',
}

/* ------------------------------------------------------------------ */
/* building                                                            */
/* ------------------------------------------------------------------ */

/** What the builder needs to know about one project. */
export interface ChainInput {
  store: KnowledgeStore
  codeGraph: CodeGraph
  projectRoot: string
  projectId: string
  /** The route catalogue of the project; without it no code seam is found. */
  routes?: CodeGraphRoute[]
}

/** Options of the chain builder. */
export interface ChainOptions {
  /** How deep the call chain of a step is walked. */
  depth?: number
  /** Do not walk the call chains: the seams that need code stay unknown. */
  skipCode?: boolean
  /**
   * Read the code again instead of using the chain that was recorded.
   *
   * The recorded chain is the same code, read at the moment the entry was
   * analysed. Walking the code again for every entry of a large project
   * costs minutes; the recorded chain costs nothing. The code is read again
   * when a person asks for it.
   */
  live?: boolean
}

/** What is known about one entry. */
export interface EntryFacts {
  entry: ProductEntry
  /** `METHOD PATH` — the identity of the entry inside the project. */
  key: string
  route: CodeGraphRoute | null
  nodes: ChainNode[]
  steps: ChainStep[]
  /** The handler of the route, as `file#symbol`. */
  handlerKeys: Set<string>
  /** Every symbol the call chain reaches, as `file#symbol`. */
  nodeKeys: Set<string>
}

/** One join between two entries. */
interface Relation {
  from: string
  to: string
  seam: Seam
}

/** The key of an entry. */
function entryKey(entry: ProductEntry): string {
  return `${entry.method.toUpperCase()} ${entry.path}`
}

/**
 * Read everything the chains need about the entries of a project.
 *
 * The call chain of an entry is read once and reused: the chain view, the
 * candidate list and the details all look at the same facts.
 */
export async function collectFacts(
  input: ChainInput,
  options: ChainOptions = {},
): Promise<EntryFacts[]> {
  const entries = input.store.listProfiles(input.projectId)
  const facts: EntryFacts[] = []
  for (const entry of entries) {
    const key = entryKey(entry)
    let route: CodeGraphRoute | null = null
    let nodes: ChainNode[] = []
    if (input.routes && input.routes.length > 0) {
      route = resolveRoute(input.routes, entry.method, entry.path)?.route ?? null
    }
    const recorded = entry.chain ?? []
    // The chain that was recorded when the entry was analysed is the same code,
    // read at that moment. Reading the code again for every entry of a large
    // project costs minutes, so the recorded chain is used unless the
    // customer asks for the live one or the entry was never analysed.
    if (!options.skipCode && (options.live || recorded.length === 0) && route) {
      try {
        nodes = await buildCallChain(input.codeGraph, input.projectRoot, route, {
          maxDepth: options.depth ?? 3,
        })
      } catch {
        // A repository that cannot be read yields an empty chain, not a failure.
        nodes = []
      }
    }
    const steps = nodes.length > 0 ? chainToSteps(nodes) : recorded
    const handlers = nodes.length > 0
      ? nodes.filter((node) => node.depth === 1)
      : recorded.filter((step) => step.depth === 1).length > 0
        ? recorded.filter((step) => step.depth === 1)
        : recorded.slice(0, 1)
    // A door that is not a route has no handler in the route index; the
    // definition behind the door is the handler. Without this, every door
    // that shares a helper would look as if it reached the others.
    const isDoor = entry.entryKind !== 'http' && !!entry.entryFile && !!entry.entrySymbol
    facts.push({
      entry,
      key,
      route,
      nodes,
      // The raw material of a step is what the code says, not what the tool
      // can read right now.
      steps,
      handlerKeys: isDoor
        ? new Set([`${entry.entryFile}#${entry.entrySymbol}`])
        : new Set(handlers.map((node) => `${node.file}#${node.symbol}`)),
      nodeKeys: new Set(steps.map((node) => `${node.file}#${node.symbol}`)),
    })
  }
  return facts
}

/**
 * Find the joins between the entries.
 *
 * A code seam is one boundary reaching the handler of another — a fact the
 * call graph already holds. A link seam is a relation a person decided on:
 * the result of one boundary is the input of another. Both are facts the tool
 * can read; whether they mean the same business is not decided here.
 */
export function findRelations(
  facts: EntryFacts[],
  proposals: ChainLinkProposal[] = [],
): Relation[] {
  const byKey = new Map(facts.map((fact) => [fact.key, fact]))
  const relations: Relation[] = []
  const seen = new Set<string>()

  const push = (from: string, to: string, seam: Seam): void => {
    if (from === to) return
    const id = [
      from,
      to,
      seam.kind,
      seam.site ? `${seam.site.file}:${seam.site.line}` : '',
    ].join('|')
    if (seen.has(id)) return
    seen.add(id)
    relations.push({ from, to, seam })
  }

  for (const from of facts) {
    for (const to of facts) {
      if (from.key === to.key) continue
      for (const handler of to.handlerKeys) {
        if (!from.nodeKeys.has(handler)) continue
        const separator = handler.indexOf('#')
        const file = handler.slice(0, separator)
        const symbol = handler.slice(separator + 1)
        push(from.key, to.key, {
          kind: 'code',
          detail: `${from.entry.title || from.key} 的调用链走到了 ${to.entry.title || to.key} 的处理函数 ${symbol}`,
          site: { file, line: to.route?.line ?? to.entry.entryLine ?? 0, symbol },
          status: from.entry.status === 'confirmed' && to.entry.status === 'confirmed' ? 'confirmed' : 'candidate',
        })
        break
      }
    }
  }

  // The relations a person decided on: the result of one chain is the input
  // of another. They are facts about the product, not about the code, so they
  // are read from the decisions and never guessed.
  for (const proposal of proposals) {
    if (proposal.status !== 'approved') continue
    const from = `${proposal.from.method.toUpperCase()} ${proposal.from.path}`
    const to = `${proposal.to.method.toUpperCase()} ${proposal.to.path}`
    if (!byKey.has(from) || !byKey.has(to)) continue
    const fromFact = byKey.get(from)!
    const toFact = byKey.get(to)!
    push(from, to, {
      kind: 'link',
      detail:
        proposal.reason ||
        `「${proposal.from.product || fromFact.entry.product}」的 ${fromFact.entry.title || from} 把结果交给「${proposal.to.product || toFact.entry.product}」的 ${toFact.entry.title || to}`,
      ...(proposal.via ? { via: proposal.via } : {}),
      ...(proposal.channel ? { channel: proposal.channel } : {}),
      ...(proposal.retry ? { retry: proposal.retry } : {}),
      toChain: proposal.to.product || (toFact.entry.product ?? '').trim(),
      fromChain: proposal.from.product || (fromFact.entry.product ?? '').trim(),
      proposalId: proposal.id,
      status: 'confirmed',
    })
  }

  return relations
}

/**
 * Order the steps of a chain.
 *
 * The order comes from the seams: an entry that writes what another one reads
 * comes first. When the seams do not decide — a step that joins nothing, or a
 * loop between two steps — the rest keeps the order of the paths, and the
 * chain says so instead of pretending the order was known.
 */
export function orderEntries(
  keys: string[],
  relations: Relation[],
  rank?: (key: string) => string,
): string[] {
  const outgoing = new Map<string, string[]>()
  const indegree = new Map<string, number>()
  for (const key of keys) {
    outgoing.set(key, [])
    indegree.set(key, 0)
  }
  for (const relation of relations) {
    if (!outgoing.has(relation.from) || !outgoing.has(relation.to)) continue
    outgoing.get(relation.from)!.push(relation.to)
    indegree.set(relation.to, (indegree.get(relation.to) ?? 0) + 1)
  }

  const byRank = (left: string, right: string): number =>
    (rank?.(left) ?? left).localeCompare(rank?.(right) ?? right)
  const ready = keys.filter((key) => (indegree.get(key) ?? 0) === 0).sort(byRank)
  const order: string[] = []
  while (ready.length > 0) {
    const key = ready.shift()!
    order.push(key)
    for (const next of outgoing.get(key) ?? []) {
      const degree = (indegree.get(next) ?? 1) - 1
      indegree.set(next, degree)
      if (degree === 0) {
        ready.push(next)
        ready.sort(byRank)
      }
    }
  }
  for (const key of keys) if (!order.includes(key)) order.push(key)
  return order
}

/**
 * The order a business usually happens in: it writes, then it reads, then it
 * changes, and it deletes last.
 *
 * When the seams do not decide the order of a chain, the steps are left in the
 * order of their paths, and a chain of thirty endpoints reads like an index
 * rather than like a piece of business. This is the reading that gives the
 * order a meaning while the seams are still missing.
 */
const METHOD_ORDER: Record<string, number> = { POST: 0, GET: 1, PUT: 2, PATCH: 2, DELETE: 3 }

/** The rank of one entry of a chain, when no seam decides where it goes. */
export function businessRank(key: string): string {
  const method = key.split(' ')[0]?.toUpperCase() ?? ''
  const order = METHOD_ORDER[method] ?? 1
  return `${order}:${key}`
}

/** The chain a product name gets. */
export function chainId(projectId: string, product: string): string {
  return `${projectId}:chain:${slugify(product)}`
}

/**
 * The command that records what one step hands over to the next.
 *
 * The page and the candidate list both show it, so that the answer to "what
 * do I type?" is written next to the question.
 */
export function proposeStepCommand(
  chain: string,
  from: { method: string; path: string },
  to: { method: string; path: string },
): string {
  return (
    `business-graph propose link "${chain}"` +
    ` --from-method ${from.method} --from-path ${from.path}` +
    ` --to-method ${to.method} --to-path ${to.path}` +
    ` --reason "这一步把什么交给了下一步"`
  )
}

/**
 * The label of a retry policy.
 *
 * Somebody writes "3 次" or "指数退避，最多 3 次"; somebody else writes
 * "重试 3 次". The view says it once, in one way, without repeating itself.
 */
export function retryLabel(value: string | undefined | null): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return ''
  if (/^(重试|retry)/i.test(trimmed)) return trimmed
  return `重试 ${trimmed}`
}

/**
 * The module the code of a door lives in.
 *
 * A lane is a business fact: it names the team, the service or the component
 * that owns the door, and it is written down. When nobody wrote it down, the
 * swimlane still needs a row to put the step in, and the name of the file the
 * code lives in is the closest thing the code can say — `alerts.py` answers
 * "who looks after this step" better than `backend/app/api` does. The view
 * tells the two apart.
 */
export function moduleOf(file: string | undefined): string {
  if (!file) return ''
  const parts = file.split('/').filter(Boolean)
  if (parts.length === 0) return ''
  const name = parts[parts.length - 1] ?? ''
  const stem = name.replace(/\.[^.]+$/, '')
  // A file that only holds the folder does not name the area; the folder does.
  if (stem === '' || stem === 'index' || stem === '__init__' || stem === 'main' || stem === 'mod') {
    return parts.length >= 2 ? (parts[parts.length - 2] ?? '') : ''
  }
  return stem
}

/** Group the entries by the product they belong to. */
function groupByProduct(facts: EntryFacts[]): Map<string, EntryFacts[]> {
  const groups = new Map<string, EntryFacts[]>()
  for (const fact of facts) {
    const product = (fact.entry.product ?? '').trim()
    if (!product) continue
    const list = groups.get(product) ?? []
    list.push(fact)
    groups.set(product, list)
  }
  return groups
}

/** The seam that joins two steps, the best one first. */
function seamBetween(
  relations: Relation[],
  from: string,
  to: string,
): Relation | undefined {
  const matches = relations.filter((relation) => relation.from === from && relation.to === to)
  if (matches.length === 0) return undefined
  return matches.sort((left, right) => {
    if (left.seam.status !== right.seam.status) {
      return left.seam.status === 'confirmed' ? -1 : 1
    }
    return 0
  })[0]
}

/** Put one chain together. */
export function assembleChain(
  projectId: string,
  product: string,
  group: EntryFacts[],
  relations: Relation[],
  allFacts?: Map<string, EntryFacts>,
  written?: { order?: string[]; title?: string; summary?: string },
): BusinessChain {
  const keys = group.map((fact) => fact.key)
  const byKey = new Map(group.map((fact) => [fact.key, fact]))
  const everyKey = allFacts ?? byKey
  const groupRelations = relations.filter(
    (relation) => keys.includes(relation.from) && keys.includes(relation.to),
  )
  // The relations that leave this chain or come into it: one chain handing
  // its result to another.
  const linkRelations = relations.filter(
    (relation) =>
      relation.seam.kind === 'link' &&
      (keys.includes(relation.from) || keys.includes(relation.to)) &&
      // A link between two steps of this chain says which one comes first;
      // it is an order, not a relation to another chain.
      !(keys.includes(relation.from) && keys.includes(relation.to)),
  )
  // The order somebody wrote down comes first; the doors they left out keep
  // the order the seams give, so nothing is lost.
  const writtenOrder = (written?.order ?? []).filter((key) => keys.includes(key))
  const derived = orderEntries(keys, groupRelations, businessRank)
  const order = writtenOrder.length > 0
    ? [...writtenOrder, ...derived.filter((key) => !writtenOrder.includes(key))]
    : derived

  const links: ChainLink[] = []
  for (const relation of linkRelations) {
    const outgoing = keys.includes(relation.from)
    const own = byKey.get(outgoing ? relation.from : relation.to)!
    const otherKey = outgoing ? relation.to : relation.from
    const other = everyKey.get(otherKey) ?? byKey.get(otherKey)
    links.push({
      chain: outgoing
        ? (relation.seam.toChain ?? (other?.entry.product ?? '').trim())
        : (relation.seam.fromChain ?? (other?.entry.product ?? '').trim()),
      direction: outgoing ? 'out' : 'in',
      entry: {
        method: own.entry.method,
        path: own.entry.path,
        title: own.entry.title,
      },
      other: {
        method: other?.entry.method ?? otherKey,
        path: other?.entry.path ?? '',
        title: other?.entry.title ?? '',
      },
      detail: relation.seam.detail,
      proposalId: relation.seam.proposalId,
      status: relation.seam.status,
    })
  }

  const steps: BusinessStep[] = []
  const used = new Set<Relation>()
  order.forEach((key, index) => {
    const fact = byKey.get(key)!
    const gaps: ChainGap[] = []

    let seamIn: Seam | undefined
    let linkIn: Seam | undefined
    if (index > 0) {
      const relation = seamBetween(groupRelations, order[index - 1], key)
      if (relation) {
        seamIn = relation.seam
        used.add(relation)
      } else {
        gaps.push({
          kind: 'no_seam',
          message: `「${byKey.get(order[index - 1])!.entry.title || order[index - 1]}」和「${fact.entry.title || key}」之间没有找到缝。`,
          action: '用 `business-graph propose link` 记下这两个边界之间的关系，或者确认它们其实是两件事（给不同的 product）。',
        })
      }
      // What somebody wrote down between these two steps: the handover.
      const written = groupRelations.find(
        (relation) =>
          relation.from === order[index - 1] &&
          relation.to === key &&
          relation.seam.kind === 'link',
      )
      if (written) linkIn = written.seam
    } else {
      // The chain may start with the result of another chain.
      const incoming = linkRelations.find(
        (relation) => relation.to === key && !keys.includes(relation.from),
      )
      if (incoming) {
        seamIn = incoming.seam
        used.add(incoming)
      } else if (group.length === 1) {
        gaps.push({
          kind: 'no_seam',
          message: '这条链只有这一步：它还没有和别的接口接上。',
          action: '给这个边界提一条 link 申请（`business-graph propose link`），或者把它归到一条更长的业务链上。',
        })
      }
    }

    if (fact.steps.length === 0) {
      gaps.push({
        kind: 'no_chain',
        message: '读不出这个接口后面的代码。',
        action: '确认 CodeGraph 里有这个仓库（`codegraph init <仓库路径>`），或者路由的名字和代码对不上。',
      })
    }
    if (fact.entry.rules.length === 0) {
      gaps.push({
        kind: 'no_rules',
        message: '这个接口还没有业务规则。',
        action: '读一遍代码，把这里决定业务的地方记成规则。',
      })
    }
    if (fact.entry.status !== 'confirmed') {
      gaps.push({
        kind: 'unconfirmed',
        message: '这个接口的业务描述还没有人确认。',
        action: '确认之后，这条链才可信。',
      })
    }

    const written = (fact.entry.lane ?? '').trim()
    const module = moduleOf(fact.entry.entryFile ?? fact.route?.file ?? fact.steps[0]?.file)
    const lane = written || module || '未分组'

    steps.push({
      order: index + 1,
      method: fact.entry.method,
      path: fact.entry.path,
      title: fact.entry.title,
      summary: fact.entry.summary,
      product: (fact.entry.product ?? '').trim(),
      status: fact.entry.status,
      seamIn,
      linkIn,
      lane,
      laneSource: written ? 'written' : 'module',
      branches: fact.entry.candidates ?? [],
      chain: fact.steps,
      rules: fact.entry.rules,
      gaps,
    })
  })

  const seams: Seam[] = []
  for (const relation of groupRelations) {
    if (!seams.includes(relation.seam)) seams.push(relation.seam)
  }

  const files = new Set<string>()
  for (const fact of group) {
    if (fact.route) files.add(fact.route.file)
    for (const step of fact.steps) files.add(step.file)
  }
  for (const seam of seams) {
    if (seam.site) files.add(seam.site.file)
  }

  const gaps: ChainGap[] = []
  if (seams.length === 0 && steps.length > 1) {
    gaps.push({
      kind: 'no_seam',
      message: '这条链上的接口之间没有任何缝。',
      action: '它们共享文件，或者一个调用另一个——把这些关系记下来。',
    })
  }

  const names = steps.map((step) => `${step.method} ${step.path}`).join(' → ')
  const confirmed = seams.filter((seam) => seam.status === 'confirmed').length
  const otherChains = [...new Set(links.map((link) => link.chain).filter(Boolean))]
  const linkNote =
    otherChains.length > 0 ? ` 它和「${otherChains.join('」「')}」接在一起。` : ''
  const summary =
    (steps.length === 0
      ? `${product}：这条链还没有门。`
      : steps.length === 1
        ? `${product}：只有 ${names} 这一步，还没有和别的接口接上。`
        : seams.length === 0
          ? `${product}：${names}。这一步之间还没有找到缝。`
          : `${product}：${names}。${seams.length} 处缝把它们接起来，其中 ${confirmed} 处已经确认。`) + linkNote

  return {
    id: chainId(projectId, product),
    projectId,
    name: product,
    title: written?.title ?? '',
    summary: written?.summary ?? summary,
    composed: writtenOrder.length > 0,
    steps,
    seams,
    links,
    files: [...files].sort(),
    gaps,
  }
}

/**
 * Build the chains of a project.
 *
 * Every entry with a product name belongs to a chain; an entry without one
 * belongs to none, and the caller says so. A chain somebody wrote down
 * keeps the doors and the order that were written down; a chain nobody
 * touched yet is worked out from the seams.
 */
export async function buildChains(
  input: ChainInput,
  options: ChainOptions = {},
): Promise<BusinessChain[]> {
  const facts = await collectFacts(input, options)
  return assembleChains(input, facts)
}

/**
 * Put the chains of a project together from what is already known about the
 * entries.
 *
 * The facts are read once and reused: the chain view, the candidate list and
 * the details all look at the same entries.
 */
export function assembleChains(input: ChainInput, facts: EntryFacts[]): BusinessChain[] {
  const proposals = input.store.listProposals({
    projectId: input.projectId,
    status: 'approved',
  })
  const relations = findRelations(facts, proposals)
  const groups = groupByProduct(facts)
  const everyKey = new Map(facts.map((fact) => [fact.key, fact]))
  const byId = new Map(facts.map((fact) => [fact.entry.id, fact]))

  // The chains that were written down, and the chains that only exist as a
  // name on a door. Both are chains.
  const names = new Set<string>([
    ...groups.keys(),
    ...input.store.listChains(input.projectId).map((chain) => chain.name),
  ])

  const chains: BusinessChain[] = []
  for (const product of names) {
    const group = groups.get(product) ?? []
    const written = input.store.getChain(input.projectId, product)
    if (!written) {
      chains.push(assembleChain(input.projectId, product, group, relations, everyKey))
      continue
    }
    const steps = input.store.listChainSteps(written.id)
    if (steps.length === 0) {
      // The chain was named but nobody wrote its doors down yet: it keeps
      // the doors that carry the name, in the order the seams give.
      chains.push(
        assembleChain(input.projectId, product, group, relations, everyKey, {
          title: written.title,
          summary: written.summary,
        }),
      )
      continue
    }
    // The written order is the truth: the doors it names are the chain.
    const members = steps
      .map((step) => byId.get(step.entryId))
      .filter((fact): fact is EntryFacts => fact !== undefined)
    const order = steps
      .map((step) => byId.get(step.entryId)?.key)
      .filter((key): key is string => key !== undefined)
    chains.push(
      assembleChain(input.projectId, product, members, relations, everyKey, {
        order,
        title: written.title,
        summary: written.summary,
      }),
    )
  }
  return chains
}

/**
 * Find the pairs that look like one chain but are not joined yet.
 *
 * Three kinds of pair are reported: two entries that touch the same data
 * without anything recording the direction, two entries that are joined in the
 * code but sit in different products, and two steps of one chain with nothing
 * between them. The tool does not say which of them is right — it says where
 * to look.
 */
export async function buildSeamCandidates(
  input: ChainInput,
  options: ChainOptions = {},
): Promise<SeamCandidate[]> {
  const facts = await collectFacts(input, options)
  // The relations somebody decided on are facts too: a pair that was joined
  // is not a candidate any more.
  const proposals = input.store.listProposals({
    projectId: input.projectId,
    status: 'approved',
  })
  const relations = findRelations(facts, proposals)
  const byKey = new Map(facts.map((fact) => [fact.key, fact]))
  const candidates: SeamCandidate[] = []
  const seen = new Set<string>()

  // A connection somebody refused is not offered again: the answer was
  // "these are two things", and the tool believes it.
  const refused = new Set(
    input.store
      .listProposals({ projectId: input.projectId, status: 'rejected' })
      .map((proposal) => {
        const from = `${proposal.from.method.toUpperCase()} ${proposal.from.path}`
        const to = `${proposal.to.method.toUpperCase()} ${proposal.to.path}`
        return `${from}|${to}`
      }),
  )
  const wasRefused = (left: ChainEntry, right: ChainEntry): boolean => {
    const from = `${left.method.toUpperCase()} ${left.path}`
    const to = `${right.method.toUpperCase()} ${right.path}`
    return refused.has(`${from}|${to}`) || refused.has(`${to}|${from}`)
  }

  const refOf = (fact: EntryFacts): ChainEntry => ({
    method: fact.entry.method,
    path: fact.entry.path,
    title: fact.entry.title,
    product: (fact.entry.product ?? '').trim(),
  })

  /**
   * The request that would join the two entries.
   *
   * Two entries that belong to no chain yet cannot be joined by a request —
   * they need a chain first. Two entries that are in one chain are joined by
   * naming both of them.
   */
  const proposalBetween = (
    left: EntryFacts,
    right: EntryFacts,
  ): { proposal?: SeamCandidate['proposal'] } => {
    const from = (left.entry.product ?? '').trim()
    const to = (right.entry.product ?? '').trim()
    if (!from || !to) return {}
    return {
      proposal: {
        from,
        to,
        from_entry: { method: left.entry.method, path: left.entry.path },
        to_entry: { method: right.entry.method, path: right.entry.path },
      },
    }
  }

  const push = (candidate: SeamCandidate): void => {
    if (seen.has(candidate.id)) return
    if (wasRefused(candidate.from, candidate.to)) return
    seen.add(candidate.id)
    candidates.push(candidate)
  }

  // The chains somebody wrote down: their order is a fact, and every pair of
  // neighbouring steps in it should say what one hands to the next.
  const chains = assembleChains(input, facts)
  const linked = new Set<string>()
  for (const relation of relations) {
    if (relation.seam.kind === 'link') linked.add(`${relation.from}>${relation.to}`)
  }
  const writtenPairs = new Set<string>()
  for (const chain of chains) {
    if (!chain.composed) continue
    for (let index = 0; index + 1 < chain.steps.length; index += 1) {
      const from = chain.steps[index]
      const to = chain.steps[index + 1]
      const fromKey = `${from.method.toUpperCase()} ${from.path}`
      const toKey = `${to.method.toUpperCase()} ${to.path}`
      if (linked.has(`${fromKey}>${toKey}`)) continue
      const code = relations.find(
        (relation) =>
          relation.from === fromKey &&
          relation.to === toKey &&
          relation.seam.kind === 'code',
      )
      const pair = `${fromKey}|${toKey}`
      writtenPairs.add(pair)
      push({
        id: `no_reason:${chain.name}|${pair}`,
        kind: 'no_reason',
        reason: code
          ? `「${from.title || fromKey}」和「${to.title || toKey}」在「${chain.name}」这条链上挨着，顺序是写定的，代码上也连着（${code.seam.detail}），但还没写清楚这一步把什么交给了下一步。`
          : `「${from.title || fromKey}」和「${to.title || toKey}」在「${chain.name}」这条链上挨着，顺序是写定的，但还没写它们之间是什么关系。`,
        action: `读一遍这两步之间的代码，然后记下这一步把什么交给了下一步：${proposeStepCommand(chain.name, from, to)}`,
        from: {
          method: from.method,
          path: from.path,
          title: from.title,
          product: chain.name,
        },
        to: {
          method: to.method,
          path: to.path,
          title: to.title,
          product: chain.name,
        },
        ...(code?.seam.site ? { site: code.seam.site } : {}),
        status: 'candidate',
        products: { from: chain.name, to: chain.name },
        proposal: {
          from: chain.name,
          to: chain.name,
          from_entry: { method: from.method, path: from.path },
          to_entry: { method: to.method, path: to.path },
        },
      })
    }
  }

  // Two entries that are joined in the code but sit in different products.
  for (const relation of relations) {
    if (relation.seam.kind !== 'code') continue
    const from = byKey.get(relation.from)
    const to = byKey.get(relation.to)
    if (!from || !to) continue
    if (inSameChain(from, to)) continue
    push({
      id: `code:${relation.from}|${relation.to}`,
      kind: 'code',
      reason: relation.seam.detail,
      action: '它们在代码上是连续的，却不在同一条业务链上：给同一个 product，或者说明为什么不是一条链。',
      from: refOf(from),
      to: refOf(to),
      site: relation.seam.site,
      status: relation.seam.status,
      products: {
        from: (from.entry.product ?? '').trim(),
        to: (to.entry.product ?? '').trim(),
      },
      ...(proposalBetween(from, to)),
    })
  }

  // Two entries that touch the same file: the code says they stand next to
  // each other, even when neither of them calls the other.
  //
  // A file everybody touches — a utility, a repository — says nothing, so
  // only the files that are near one or two entries are reported. The closer
  // a file is to one entry, the more it tells.
  const fileUsers = new Map<string, Set<string>>()
  for (const fact of facts) {
    for (const file of new Set(fact.steps.map((step) => step.file))) {
      const users = fileUsers.get(file) ?? new Set<string>()
      users.add(fact.key)
      fileUsers.set(file, users)
    }
  }
  for (let i = 0; i < facts.length; i += 1) {
    for (let j = i + 1; j < facts.length; j += 1) {
      const left = facts[i]
      const right = facts[j]
      const leftFiles = new Map(left.steps.map((step) => [step.file, step.line]))
      const shared = right.steps
        .filter((step) => leftFiles.has(step.file))
        .filter((step) => (fileUsers.get(step.file)?.size ?? 0) <= 2)
        .filter((step) => !isInfrastructure(step.file))
        .map((step) => ({ file: step.file, line: leftFiles.get(step.file) ?? step.line }))
      if (shared.length === 0) continue
      // A pair that is already joined has its seam; saying again that the two
      // stand next to each other in the code adds nothing.
      const joined = relations.some(
        (relation) =>
          (relation.from === left.key && relation.to === right.key) ||
          (relation.from === right.key && relation.to === left.key),
      )
      if (joined) continue
      const same = inSameChain(left, right)
      // A pair that stands next to each other in a chain somebody wrote down
      // is already reported: what that pair needs is not a neighbour but a
      // reason.
      if (writtenPairs.has(`${left.key}|${right.key}`) || writtenPairs.has(`${right.key}|${left.key}`)) {
        continue
      }
      push({
        id: `file:${left.key}|${right.key}|${shared[0].file}`,
        kind: same ? 'missing' : 'code',
        reason: same
          ? `「${left.entry.title || left.key}」和「${right.entry.title || right.key}」都在「${(left.entry.product ?? '').trim()}」这条链上，又都动到了 ${shared[0].file}，却没有人记下它们之间是什么关系。`
          : `两个接口都动到了 ${shared[0].file}：${left.entry.title || left.key} 和 ${right.entry.title || right.key}。代码上它们离得很近。`,
        action: same
          ? '它们是同一条链里的两步：读一遍代码，用 `business-graph propose link` 说清谁在前、谁在后。'
          : '它们可能是同一件事的两半：给同一个 product，或者说明为什么不是一条链。',
        from: refOf(left),
        to: refOf(right),
        site: { file: shared[0].file, line: shared[0].line },
        status: 'candidate',
        products: {
          from: (left.entry.product ?? '').trim(),
          to: (right.entry.product ?? '').trim(),
        },
        ...(proposalBetween(left, right)),
      })
    }
  }

  return candidates
}

/**
 * Two entries belong to the same chain only when both carry the same
 * business name. An entry without a name belongs to no chain, so it is
 * compared with everything: that is where the missing names are found.
 */
function inSameChain(left: EntryFacts, right: EntryFacts): boolean {
  const a = (left.entry.product ?? '').trim()
  const b = (right.entry.product ?? '').trim()
  return a !== '' && a === b
}

/** The groups of entries that carry a product name. */
function groupsOf(facts: EntryFacts[]): [string, EntryFacts[]][] {
  return [...groupByProduct(facts).entries()]
}
