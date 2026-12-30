/**
 * The public surface of the business graph.
 *
 * The core is a knowledge graph that binds product language to code: an
 * entry knows which rules belong to it, a rule knows the decision in the code
 * that expresses it, and the decision belongs to a symbol in the call chain.
 * The DSH plugin is one way to look at it; the command line and the exported
 * HTML are other ways, and none of them is the core.
 */
export * from './model.js'
export * from './protocol.js'
export * from './paths.js'
export { CodeGraph, describeFailure } from './codegraph.js'
export {
  planSpawn,
  resolveBinary,
  resolveTimeout,
  escapeWindowsArgument,
  findCodeGraphEntry,
  DEFAULT_TIMEOUT_MS,
} from './spawn.js'
export type { SpawnPlan, PlanOptions } from './spawn.js'
export {
  buildCallChain,
  chainToSteps,
  classifyLine,
  collectDecisionCandidates,
  isTrivialCondition,
  pathShape,
  resolveRoute,
  scoreRoute,
} from './analysis.js'
export type {
  ChainNode,
  DecisionCandidate,
  RouteMatchKind,
  RouteResolution,
} from './analysis.js'
export { openDatabase, migrate, readSchemaVersion, SCHEMA_VERSION } from './db.js'
export { KnowledgeStore, projectId } from './store.js'
export type {
  BindingQuery,
  ProfileQuery,
  ReviewQuery,
  SaveAliasInput,
  SaveBindingInput,
  SaveReviewInput,
} from './store.js'
export { GraphService } from './service.js'
export { readCandidateSource, extractDependencies } from './service.js'
export type { BindOptions, BindResult } from './service.js'
export type {
  AnalyzeAllEntry,
  AnalyzeAllOptions,
  AnalyzeAllResult,
  ChainDetailResult,
  ChainListResult,
  ProposalListResult,
  SeamResult,
} from './service.js'
export { buildGraph } from './graph.js'
export type { BuildGraphOptions, BuildGraphResult } from './graph.js'
export {
  buildChains,
  buildSeamCandidates,
  chainId,
  collectFacts,
  findRelations,
  orderEntries,
} from './chain.js'
export type {
  BusinessChain,
  BusinessStep,
  ChainEntry,
  ChainGap,
  ChainGapKind,
  ChainInput,
  ChainOptions,
  Seam,
  SeamCandidate,
  SeamKind,
} from './chain.js'
export { buildCoverageMap, GAP_CODES } from './coverage.js'
export { CORE_VERSION } from './version.js'
export type { CoverageOptions, CoverageRoute } from './coverage.js'
export {
  confirmTerm,
  rememberAnalysis,
  rememberBinding,
  resolveTerm,
  reviewCandidates,
  tracePaths,
} from './query.js'
export type {
  AffectedRule,
  ConfirmInput,
  ConfirmResult,
  DecisionPoint,
  EntryImpact,
  EntryRef,
  Effort,
  KnowledgeGap,
  PathsResult,
  RememberAnalysisInput,
  RememberAnalysisResult,
  RememberBindingInput,
  ResolveMatch,
  ResolveResult,
  ReviewInput,
  ReviewItem,
  ReviewItemResult,
  ReviewResult,
} from './query.js'
export { exportGraph, exportPaths } from './export.js'
export type { ExportFile, ExportOptions, ExportResult } from './export.js'
export { renderGraphHtml } from './html.js'
export type { HtmlOptions } from './html.js'
export { renderChainViewHtml } from './chain-html.js'
export type { ChainView } from './chain-html.js'
export { startChainServer } from './serve.js'
export type { ChainServer, ChainServerOptions, ProposalRequest } from './serve.js'
export { runCli } from './cli.js'
export type { CliOptions } from './cli.js'
export { buildAnalysisDigest, buildProfileDigest, DEFAULT_LABELS } from './digest.js'
export type { DigestLabels } from './digest.js'
