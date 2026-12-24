/**
 * What the Garden screens read and write, through the plugin's dashboard
 * backend (`psfn_lite/dashboard/plugin_api.py`) to Lite's Garden. Each type
 * names only the fields a screen shows; the routes answer more. The donor
 * Garden routes are under `/api/admin`, the Lite routes under `/api/lite`
 * (packages/operator/src/lite-routes.ts).
 */

export interface RestOptions {
  method?: string;
  body?: unknown;
}

/** `ctx.rest`: a path relative to `/api/plugins/psfn_lite`. */
export type Rest = <T>(path: string, options?: RestOptions) => Promise<T>;

export interface Garden {
  readonly rest: Rest;
  readonly navigate: (path: string) => void;
  /** Active Hermes profile name when running in Hermes Desktop. */
  readonly profile?: string | null;
  /** Scope key that changes whenever the active Hermes profile or connection changes. */
  readonly scopeKey?: string;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ExecutionMode {
  automata: 'hosted' | 'in-core';
  freeTime: 'hosted' | 'in-core';
}

export interface SessionRow {
  sessionId: string;
  channelId: string;
  messageCount: number;
  lastActivityAt: number;
}

/** The donor's session list (AdminSessionListData from @cgic/psfn-core/operator; psfn-framework core-v0.1.1 src/operator/garden/services/types/sessions.ts:43). */
export interface SessionList {
  channels: SessionRow[];
}

export interface Turn {
  role: string;
  content: string;
  authorName?: string;
  timestamp: number;
}

export interface SchedulerTask {
  id: string;
  name: string;
  type?: string;
  state: string;
  intervalMs?: number;
  runAt?: number;
  lastRunAt?: number;
  lastFinishedAt?: number;
  lastOutcome?: string;
  lastError?: string;
  lastErrorAt?: number;
  lastDeniedReason?: string;
}

export interface Reflection {
  id: string;
  name: string;
  enabled: boolean;
  mode?: string;
}

export interface Emotion {
  vad: { valence: number; arousal: number; dominance: number };
  mood: { valence: number; arousal: number; dominance: number };
  discrete: Record<string, number>;
  confidence: number;
}

export interface Overview {
  companionId: string;
  model: { provider: string; modelId: string };
  tier: { tier: string };
  executionMode?: ExecutionMode;
  restartRequired: boolean;
  heartbeat: { tasks: SchedulerTask[]; reflections: Reflection[] };
  openConcerns: Concern[];
  latestSession: SessionRow | null;
  recentTurns: Turn[];
  focus: FocusSnapshot[];
  emotion: Emotion | null;
}

export interface Memory {
  id: string;
  text: string;
  type: string;
  importance: number;
  sensitivity: string;
  extractedAt: number;
  tags?: string[];
}

export interface MemoryPage {
  memories: Memory[];
  withheldBySubjectAuthorizationCount?: number;
  pagination: { total: number };
}

export interface MemorySearch {
  results: Memory[];
}

export interface MemoryDetail {
  memory: Memory & {
    confidence?: number;
    sourceType?: string;
    scopeTags?: string[];
    provenance?: { toolName?: string; sessionId?: string };
  };
}

export interface DeletionProposal {
  id: string;
  memoryId: string;
  justificationCategory: string;
  explanation: string;
  status: string;
  proposedAt: number;
  awaitingHostTurn?: boolean;
  deleteId?: string;
}

export interface MemoryDeletions {
  pending: DeletionProposal[];
  recoverable: DeletionProposal[];
}

export interface Deleted {
  memoryId: string;
  deleteId: string;
}

export const CARD_FIELDS = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'] as const;
export type CardField = (typeof CARD_FIELDS)[number];

export interface HistoryEntry {
  version: number;
  timestamp: string;
  updatedBy: string;
  reason?: string;
}

export interface Identity {
  card: { data: Record<CardField, string> };
  version: number;
  history: HistoryEntry[];
}

export interface PromptLayer {
  id: string;
  /** `operator` layers are written only by an operator principal (canWriteOperatorLayers). */
  type: string;
  name: string;
  identifier: string;
  enabled: boolean;
  version: number;
  updatedAt: string;
  content: string;
}

export interface Prompts {
  layers: PromptLayer[];
  canWriteOperatorLayers: boolean;
}

export interface LayerDetail {
  layer?: PromptLayer;
  layerHistory?: HistoryEntry[];
}

/** The constitution snapshot: the companion-derived values layer is read-only. */
export interface Constitution {
  companionLayer: { title: string; content: string } | null;
}

export interface NorthStar {
  items: { id: string; title: string; content: string; enabled: boolean; scope: string }[];
  preview: { text: string };
}

export interface LayerDiff {
  oldContent: string;
  newContent: string;
}

export interface Contact {
  id: string;
  displayName: string;
  trustLevel: string;
  relationshipType: string;
  lastSeen: string;
}

export interface BiographicalClaim {
  id: string;
  kind: string;
  status: string;
  derivation?: string;
}

export interface GraphProposal {
  id: string;
  sourceDisplayName: string;
  targetDisplayName: string;
  relationshipType: string;
  status: string;
  rationale: string;
}

export interface Concern {
  id: string;
  text: string;
  priority: string;
  status: string;
  createdAt: string;
}

export interface FocusSnapshot {
  focusId: string;
  channelId: string;
  scope: string;
  startedAt: number;
}

export interface IntrospectionConsent {
  status?: string;
  enabled: boolean;
  revision?: number;
  reason?: string;
  createdAt?: string;
  allowedPublicChannelIds?: string[];
}

export interface FreeTimeConfigSummary {
  enabled: boolean;
  minBlockIntervalMinutes: number;
  maxBlocksPerDay: number;
  quietHours: { enabled: boolean; checkIntervalMs: number };
  idle: { enabled: boolean; checkIntervalMs: number; minIdleMinutes: number };
  maxTurns: number;
  chooserEnabled: boolean;
}

export interface RestSilenceLane {
  silencedUntilMs: number | null;
  active: boolean;
}

export type RestSilences =
  | { available: true; quietHours: RestSilenceLane; idle: RestSilenceLane }
  | { available: false; error: string };

export interface ScheduledPromptSummary {
  id: string;
  name: string;
  runAt: string;
  source: string;
  channelId: string;
  status: string;
  createdAt: string;
}

export interface IntrospectionAuditConfigSummary {
  enabled: boolean;
  intervalMs: number;
  recentSessionLimit: number;
  recentTurnLimit: number;
  maxCandidatesPerRun: number;
  minConfidence: number;
}

export interface BlindReviewerConfigSummary {
  enabled: boolean;
  intervalMs: number;
  effectiveIntervalMs: number;
  maxWorkers: number;
  maxIngestPerRun: number;
  alertMinConfidence: number;
}

export interface IntrospectionLandmark {
  id: string;
  turnId: string;
  channelId: string;
  occurredAt: string;
  divergenceType: string;
  observation: string;
  confidence: number;
  companionReflection: string;
  consentRevision: number;
  stableEstimatorModel: string;
  divergenceAuditorModel: string;
  companionReflectorModel: string;
  createdAt: string;
}

export interface ReflectionJournalEntry {
  id: string;
  kind: string;
  occurredAt: string;
  initiatorSurface: string;
  initiatedBy: string;
  reason?: string;
  templateId?: string;
  templateName?: string;
  executionSource?: string;
  channelId?: string;
  mode?: string;
  metacognitiveFlags?: string[];
  reflection?: string;
}

export interface InnerLife {
  focus: FocusSnapshot[];
  emotion: Emotion | null;
  introspectionConsent: IntrospectionConsent;
  wakeWindow: { timingMode: string; source: string; timeZone: string; effective: { localTime: string } } | null;
  executionMode?: ExecutionMode;
  freeTime?: {
    config: FreeTimeConfigSummary;
    restSilences: RestSilences;
    scheduledPrompts: { available: boolean; pending: ScheduledPromptSummary[]; error?: string };
  };
  introspection?: {
    auditConfig: IntrospectionAuditConfigSummary | null;
    blindReviewerConfig: BlindReviewerConfigSummary | null;
    landmarks: { available: boolean; items: IntrospectionLandmark[]; error?: string };
  };
  reflections?: {
    journal: { available: boolean; entries: ReflectionJournalEntry[]; error?: string };
  };
}

export interface AutomatonClass {
  id: string;
  workerKind: string;
  trigger: string;
  busEligibility: string;
}

export interface AutomatonCoverage {
  automatonClass: string;
  busEligibility?: string;
  wired?: boolean;
  busMode?: string;
  exclusion?: string | null;
  health: string;
  runs: { total: number; active: number; completed?: number; failed: number; cancelled?: number };
  outcomes?: Record<string, number>;
  failureReasons?: Record<string, number>;
  handoffs?: {
    usefulHandoffs: number;
    noFindingHandoffs: number;
    workerFindings: number;
    lastUsefulAt?: string | null;
    emptyStreak: number;
  };
  terminalizationGaps?: number;
  degradationReasons?: string[];
}

export interface AutomatonRun {
  runId: string;
  automatonClass: string;
  workerId?: string;
  workerGeneration?: number;
  taskId?: string;
  taskLabel?: string;
  trigger?: string;
  busEligibility?: string;
  parentRunId?: string;
  sourceRunId?: string;
  sessionIds?: string[];
  artifactCount?: number;
  artifactCustody?: Record<string, number>;
  status: string;
  statusReason?: string;
  outcome?: string;
  promotionState?: string;
  foldState?: string;
  createdAtMs?: number;
  startedAtMs?: number;
  finishedAtMs?: number;
  retentionState?: string;
}

export interface BusHealth {
  condition: string;
  freshness: string;
  observedAt?: string | null;
  lastEventAt?: string | null;
  indexState?: string;
  reindexState?: string;
  pendingIndexCount?: number;
  oldestPendingAt?: string;
  lastIndexFailureAt?: string;
  degradationReasons?: string[];
}

export interface BusEvidence {
  kind?: string;
  label?: string;
  summary?: string;
  ref?: string;
  url?: string;
  source?: string;
}

export interface BusFinding {
  claim: string;
  verificationStatus: string;
  confidence?: number;
  evidence?: BusEvidence[];
}

export interface BusEventContext {
  automatonClass?: string;
  runId?: string;
  workerId?: string;
  taskId?: string;
  sessionId?: string;
}

export interface BusEvent {
  eventId: string;
  type: string;
  sequence: number;
  occurredAt: string;
  context?: BusEventContext;
  finding?: BusFinding;
  relation?: {
    targetEventId: string;
    kind: string;
    reason: string;
    replacement?: BusFinding;
  };
}

export interface BusCurrentFinding {
  eventId: string;
  sequence: number;
  occurredAt: string;
  sourceEventType: string;
  context?: BusEventContext;
  finding: BusFinding;
}

export interface BusDisposition {
  eventId?: string;
  targetEventId?: string;
  kind?: string;
  reason?: string;
  occurredAt?: string;
}

export interface AutomataLessonGroup {
  groupId: string;
  automatonClass: string;
  promptRevision: string;
  toolName: string;
  failureCategory: string;
  lessonCode: string;
  sourceCount: number;
  support: string;
  evidenceQuality: string;
  contradiction?: { present: boolean; sourceFindingIds: string[] };
  inferenceOnly?: boolean;
  interpretation?: string;
}

export interface Automata {
  classes: AutomatonClass[];
  coverage: {
    available: boolean;
    windowStart?: string;
    eligibleCount?: number;
    wiredCount?: number;
    classes: AutomatonCoverage[];
  } | null;
  runs: AutomatonRun[];
  runPage?: { offset: number; limit: number; hasMore: boolean };
  bus: {
    available: boolean;
    health?: BusHealth;
    events: BusEvent[];
    currentFindings?: BusCurrentFinding[];
    correctionHistory?: BusDisposition[];
    page?: { offset: number; limit: number; hasMore: boolean };
  } | null;
  lessons?: {
    available: boolean;
    condition: string;
    degradationReason?: string;
    groups: AutomataLessonGroup[];
    hasMore: boolean;
    sourceFindingCount: number;
  };
}

export interface AutomataQuery {
  readonly classId?: string | null;
  readonly status?: string | null;
  readonly limit?: number;
  readonly runOffset?: number;
  readonly busRunId?: string | null;
  readonly busClassId?: string | null;
  readonly verificationStatus?: string | null;
  readonly busLimit?: number;
  readonly busOffset?: number;
}

export const CONCERN_STATUSES = ['candidate', 'active', 'watching', 'deferred', 'blocked', 'resolved', 'dismissed', 'suppressed'] as const;

export interface TurnRecord {
  turnId: string;
  startedAt: number;
  status: string;
  userMessage?: { content: string };
  assistantMessage?: { content: string };
  toolCalls: { toolName: string; outcome?: string }[];
  extractedMemoryIds: string[];
  versionPointers?: { model?: string; promptMode?: string; promptHash?: string };
}

export interface SessionTurn {
  record: TurnRecord;
  retrievals: { count: number; purpose?: string; reason?: string; retrievalSource?: string }[];
}

export interface SessionMessages {
  messages: Turn[];
  turns: SessionTurn[];
}

export interface TurnDetail {
  turn: SessionTurn;
}

export const TIERS = ['nursery', 'apprentice', 'autonomous', 'custom'] as const;

export interface Settings {
  model: { provider: string; modelId: string };
  tier: { tier: string; customTokens: string[] };
  scheduler: Record<string, unknown>;
}

export interface SettingsSaved {
  restartRequired: boolean;
}

/** A memory id as the companion mints it (a UUID); a transcript directive's id is checked against it. */
export const MEMORY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A prompt layer id: a plain path segment. */
export const LAYER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function automataPath(query: string | null | AutomataQuery): string {
  if (query === null || typeof query === 'string') {
    return `/api/admin/automata?limit=20&busLimit=20${query === null ? '' : `&busRunId=${encodeURIComponent(query)}`}`;
  }
  const params = new URLSearchParams();
  params.set('limit', String(query.limit ?? 20));
  params.set('busLimit', String(query.busLimit ?? 20));
  if (query.runOffset !== undefined && query.runOffset > 0) params.set('runOffset', String(query.runOffset));
  if (query.busOffset !== undefined && query.busOffset > 0) params.set('busOffset', String(query.busOffset));
  if (query.classId !== undefined && query.classId !== null && query.classId !== '') params.set('classId', query.classId);
  if (query.status !== undefined && query.status !== null && query.status !== '') params.set('status', query.status);
  if (query.busRunId !== undefined && query.busRunId !== null && query.busRunId !== '') params.set('busRunId', query.busRunId);
  if (query.busClassId !== undefined && query.busClassId !== null && query.busClassId !== '') params.set('busClassId', query.busClassId);
  if (query.verificationStatus !== undefined && query.verificationStatus !== null && query.verificationStatus !== '') {
    params.set('verificationStatus', query.verificationStatus);
  }
  return `/api/admin/automata?${params.toString()}`;
}

export const path = {
  overview: '/api/lite/overview',
  memories: '/api/admin/memory',
  memorySearch: (query: string) => `/api/admin/memory/search?q=${encodeURIComponent(query)}`,
  memory: (id: string) => `/api/admin/memory/${encodeURIComponent(id)}`,
  patchMemory: (id: string) => `/api/admin/memory/${encodeURIComponent(id)}/patch`,
  memoryDeletions: '/api/lite/memory-deletions',
  deleteMemory: (id: string) => `/api/lite/memories/${encodeURIComponent(id)}/delete`,
  restoreMemory: '/api/lite/memories/restore',
  decideDeletion: (id: string, decision: 'approve' | 'reject') => `/api/lite/memory-deletions/${encodeURIComponent(id)}/${decision}`,
  identity: '/api/admin/identity',
  identityField: '/api/admin/identity/fields',
  identityRollback: '/api/admin/identity/rollback',
  prompts: '/api/admin/prompts',
  layer: (id: string) => `/api/admin/prompts/${encodeURIComponent(id)}`,
  layerDiff: (id: string) => `/api/admin/prompts/${encodeURIComponent(id)}/diff`,
  layerRollback: (id: string) => `/api/admin/prompts/${encodeURIComponent(id)}/rollback`,
  constitution: '/api/admin/prompts/constitution',
  northStar: '/api/admin/prompts/north-star',
  contacts: '/api/admin/contacts',
  claims: '/api/admin/biographical-claims',
  graphProposals: '/api/admin/graph-proposals',
  decideGraphProposal: (id: string, decision: 'approve' | 'reject') => `/api/admin/graph-proposals/${encodeURIComponent(id)}/${decision}`,
  sessions: '/api/admin/sessions',
  sessionMessages: (conversationKey: string) => `/api/lite/sessions/${encodeURIComponent(conversationKey)}?limit=50`,
  sessionMessagesLegacy: (conversationKey: string) => `/api/admin/sessions/${encodeURIComponent(conversationKey)}?limit=50&includeTurns=false`,
  sessionTurn: (conversationKey: string, turnId: string) => `/api/lite/sessions/${encodeURIComponent(conversationKey)}/turns/${encodeURIComponent(turnId)}`,
  sessionTurnLegacy: (conversationKey: string, turnId: string) => `/api/admin/sessions/${encodeURIComponent(conversationKey)}/turns/${encodeURIComponent(turnId)}`,
  concerns: '/api/admin/concerns',
  resolveConcern: (id: string) => `/api/admin/concerns/${encodeURIComponent(id)}/resolve`,
  transitionConcern: (id: string) => `/api/admin/concerns/${encodeURIComponent(id)}/transition`,
  innerLife: '/api/lite/inner-life',
  schedule: '/api/admin/scheduler',
  /** Runs, the bus and its inspection (filterable by class, status, pagination and bus scope). */
  automata: automataPath,
  settings: '/api/lite/settings',
  tier: '/api/lite/settings/tier',
  scheduler: '/api/lite/settings/scheduler',
} as const;
