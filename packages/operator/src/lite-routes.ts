/**
 * The light Garden's own routes, under `/api/lite/`: what the eight screens
 * need that no kept donor route serves.
 *
 * - The Overview and the Inner life views read the stores directly, because
 *   the donor's dashboard service (model usage, shards, the action pipe,
 *   charge) is cut.
 * - Memory deletion follows docs/extraction.md S8 decision (a). An operator
 *   delete is a soft delete with a restorable checkpoint, through the memory
 *   store the memory tool uses. The operator approves or rejects pending
 *   in-turn proposals through the proposal store, as the donor's resolve
 *   did. A proposal whose host turn is still waiting on the host's own
 *   approval is refused.
 * - Settings follows decision (b). The capability tier and the scheduler
 *   owner files are written with the donor's savers and answer
 *   `restartRequired`. The model is read-only.
 *
 * Introspection consent is read-only: its writer is always the companion
 * itself (faculties/core-memory/tools.ts), never the operator.
 * Every write records a Garden audit entry with actor `operator`.
 */
import {
  loadCapabilityTierConfig,
  loadSchedulerConfig,
  saveCapabilityTierConfig,
  saveSchedulerConfig,
  type MemoryDeletionProposal,
} from './companion.ts';
import type { GardenServices } from './garden.ts';
import { conflict, invalid, isNonEmptyString, isRecord, notFound, ok, type Result } from './mcp.ts';

/** Execution host mode for companion background lanes surfaced in the Garden. */
export interface GardenExecutionMode {
  readonly automata: 'hosted' | 'in-core';
  readonly freeTime: 'hosted' | 'in-core';
}

/** What the host tells the Garden about itself. */
export interface GardenHostFacts {
  /** The model the host runs the companion with (read-only: it is named in the host's config). */
  readonly model: { readonly provider: string; readonly modelId: string };
  /** True while a host turn still waits on the host's own approval for this proposal (packages/lifecycle HostMemoryDeletionApprovals.awaiting). */
  readonly awaitingHostTurn: (proposalId: string) => boolean;
  /** How many of the latest session's turns the Overview shows. */
  readonly recentTurnLimit: number;
  /** Whether automata and free-time turns run hosted by an external host or in-core. */
  readonly executionMode?: GardenExecutionMode;
}

export interface LiteRequest {
  readonly principal: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly body: unknown;
}

export interface LiteRoute {
  readonly method: 'GET' | 'POST' | 'PUT';
  /** Path segments; `:name` captures one. */
  readonly pattern: string;
  readonly hasBody: boolean;
  handle(request: LiteRequest): Promise<Result<unknown>>;
}

export const LITE_PREFIX = '/api/lite';

export function buildLiteRoutes(services: GardenServices, host: GardenHostFacts): LiteRoute[] {
  const { companion, ownerFiles, audit } = services;
  const handles = companion.garden;
  const proposals = companion.persistence.memoryDeletionProposalStore;
  const loadOptions = { seedDir: ownerFiles.seedDir };
  const executionMode: GardenExecutionMode = host.executionMode ?? { automata: 'in-core', freeTime: 'in-core' };
  let restartRequired = false;
  const operatorId = (principal: string) => `garden:${principal}`;
  const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : 'unavailable');

  const focus = async (preloaded?: readonly { readonly channelId: string }[]) => {
    const rows = preloaded ?? (await services.sessions.listSessions()).channels;
    return rows
      .map((row) => companion.sessionManager.getActiveFocusSession(row.channelId))
      .filter((snapshot) => snapshot !== null);
  };

  const clipText = (value: string, limit: number): string => (value.length > limit ? `${value.slice(0, limit)}…` : value);

  const parseSessionLimit = (query: URLSearchParams): number => {
    const raw = query.get('limit');
    if (raw === null || raw === '') return 50;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return 50;
    return Math.min(parsed, 100);
  };

  const readRestSilences = async () => {
    try {
      const [quietUntil, idleUntil] = await Promise.all([
        companion.persistence.schedulerLaneStateStore.readSilencedUntil('quiet_hours'),
        companion.persistence.schedulerLaneStateStore.readSilencedUntil('idle'),
      ]);
      const nowMs = Date.now();
      return {
        available: true as const,
        quietHours: { silencedUntilMs: quietUntil, active: quietUntil !== null && quietUntil > nowMs },
        idle: { silencedUntilMs: idleUntil, active: idleUntil !== null && idleUntil > nowMs },
      };
    } catch (error) {
      return { available: false as const, error: errorMessage(error) };
    }
  };

  const readScheduledPrompts = async () => {
    try {
      const pending = await companion.persistence.scheduledPromptStore.listPending({ limit: 20 });
      return {
        available: true as const,
        pending: pending.map((prompt) => ({
          id: prompt.id,
          name: prompt.name,
          runAt: prompt.runAt,
          source: prompt.source,
          channelId: prompt.channelId,
          status: prompt.status,
          createdAt: prompt.createdAt,
        })),
      };
    } catch (error) {
      return { available: false as const, pending: [], error: errorMessage(error) };
    }
  };

  const readIntrospectionLandmarks = async () => {
    try {
      const items = await companion.persistence.introspectionLandmarkStore.listLandmarks(20, 0);
      return {
        available: true as const,
        items: items.map((landmark) => ({
          id: landmark.id,
          turnId: landmark.turnId,
          channelId: landmark.channelId,
          occurredAt: landmark.occurredAt,
          divergenceType: landmark.divergenceType,
          observation: landmark.observation,
          confidence: landmark.confidence,
          companionReflection: landmark.companionReflection,
          consentRevision: landmark.consentRevision,
          stableEstimatorModel: landmark.stableEstimatorModel,
          divergenceAuditorModel: landmark.divergenceAuditorModel,
          companionReflectorModel: landmark.companionReflectorModel,
          createdAt: landmark.createdAt,
        })),
      };
    } catch (error) {
      return { available: false as const, items: [], error: errorMessage(error) };
    }
  };

  const readReflectionJournal = () => {
    try {
      const entries = companion.persistence.reflectionStore.listRecent({ limit: 20 });
      return {
        available: true as const,
        entries: entries.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          occurredAt: entry.occurredAt,
          initiatorSurface: entry.initiatorSurface,
          initiatedBy: entry.initiatedBy,
          ...(entry.reason === undefined ? {} : { reason: entry.reason }),
          ...(entry.templateId === undefined ? {} : { templateId: entry.templateId }),
          ...(entry.templateName === undefined ? {} : { templateName: entry.templateName }),
          ...(entry.executionSource === undefined ? {} : { executionSource: entry.executionSource }),
          ...(entry.channelId === undefined ? {} : { channelId: entry.channelId }),
          ...(entry.mode === undefined ? {} : { mode: entry.mode }),
          ...(entry.metacognitiveFlags === undefined ? {} : { metacognitiveFlags: entry.metacognitiveFlags }),
          ...(entry.reflection === undefined ? {} : { reflection: entry.reflection }),
        })),
      };
    } catch (error) {
      return { available: false as const, entries: [], error: errorMessage(error) };
    }
  };

  return [
    {
      method: 'GET',
      pattern: '/overview',
      hasBody: false,
      handle: async () => {
        const sessions = (await services.sessions.listSessions()).channels
          .slice()
          .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
        const latest = sessions[0];
        const recentTurns = latest === undefined
          ? []
          : (await services.sessions.getSessionMessages(latest.sessionId, { limit: host.recentTurnLimit, messagesOnly: true })).messages;
        const concerns = await handles.concernStore.list({});
        const schedule = services.scheduler.getFullData();
        return ok({
          companionId: services.companionId,
          model: host.model,
          tier: loadCapabilityTierConfig(ownerFiles.dataDir, loadOptions),
          executionMode,
          restartRequired,
          heartbeat: schedule,
          openConcerns: concerns,
          focus: await focus(sessions),
          emotion: handles.emotionState.getState(),
          latestSession: latest ?? null,
          recentTurns,
        });
      },
    },
    {
      method: 'GET',
      pattern: '/inner-life',
      hasBody: false,
      handle: async () => {
        const schedulerConfig = loadSchedulerConfig(ownerFiles.dataDir, loadOptions);
        const [activeFocus, restSilences, scheduledPrompts, landmarks] = await Promise.all([
          focus(),
          readRestSilences(),
          readScheduledPrompts(),
          readIntrospectionLandmarks(),
        ]);
        const audit = schedulerConfig.introspectionAudit;
        const reviewer = schedulerConfig.blindReviewer;
        return ok({
          focus: activeFocus,
          emotion: handles.emotionState.getState(),
          introspectionConsent: handles.introspectionConsentStore.load(),
          wakeWindow: services.scheduler.getWakeWindow(),
          executionMode,
          freeTime: {
            config: {
              enabled: schedulerConfig.freeTime.enabled,
              minBlockIntervalMinutes: schedulerConfig.freeTime.minBlockIntervalMinutes,
              maxBlocksPerDay: schedulerConfig.freeTime.maxBlocksPerDay,
              quietHours: {
                enabled: schedulerConfig.freeTime.quietHours.enabled,
                checkIntervalMs: schedulerConfig.freeTime.quietHours.checkIntervalMs,
              },
              idle: {
                enabled: schedulerConfig.freeTime.idle.enabled,
                checkIntervalMs: schedulerConfig.freeTime.idle.checkIntervalMs,
                minIdleMinutes: schedulerConfig.freeTime.idle.minIdleMinutes,
              },
              maxTurns: schedulerConfig.freeTime.budget.maxTurns,
              chooserEnabled: schedulerConfig.socialAutonomy.freeTimeChooser.enabled,
            },
            restSilences,
            scheduledPrompts,
          },
          introspection: {
            auditConfig: audit === undefined ? null : {
              enabled: audit.enabled,
              intervalMs: audit.intervalMs,
              recentSessionLimit: audit.recentSessionLimit,
              recentTurnLimit: audit.recentTurnLimit,
              maxCandidatesPerRun: audit.maxCandidatesPerRun,
              minConfidence: audit.minConfidence,
            },
            blindReviewerConfig: reviewer === undefined ? null : {
              enabled: reviewer.enabled,
              intervalMs: reviewer.intervalMs,
              effectiveIntervalMs: Math.max(reviewer.intervalMs, schedulerConfig.backgroundMaintenance.intervalMs),
              maxWorkers: reviewer.maxWorkers,
              maxIngestPerRun: reviewer.maxIngestPerRun,
              alertMinConfidence: reviewer.alertMinConfidence,
            },
            landmarks,
          },
          reflections: {
            journal: readReflectionJournal(),
          },
        });
      },
    },
    {
      method: 'GET',
      pattern: '/sessions/:id',
      hasBody: false,
      handle: async ({ params, query }) => {
        const sessionId = params['id'] ?? '';
        if (sessionId === '') return invalid('session id is required');
        const limit = parseSessionLimit(query);
        const page = await services.sessions.getSessionMessagesForAdminRead(sessionId, { limit, includeTurns: false });
        const turnRecords = handles.sessionStore.getRecentTurnRecords(sessionId, limit);
        return ok({
          sessionId: page.sessionId,
          channelId: page.channelId,
          messages: page.messages.map((message) => ({
            role: message.role,
            ...(message.authorName === undefined ? {} : { authorName: message.authorName }),
            content: message.content,
            timestamp: message.timestamp,
          })),
          turns: turnRecords.map((record) => ({
            record: {
              turnId: record.turnId,
              startedAt: record.startedAt,
              status: record.status,
              userMessage: { content: clipText(record.userMessage.content, 500) },
            },
            retrievals: [],
          })),
        });
      },
    },
    {
      method: 'GET',
      pattern: '/sessions/:id/turns/:turnId',
      hasBody: false,
      handle: async ({ params }) => {
        const sessionId = params['id'] ?? '';
        const turnId = params['turnId'] ?? '';
        if (sessionId === '' || turnId === '') return invalid('session id and turn id are required');
        try {
          const detail = await services.sessions.getSessionTurnDetail(sessionId, turnId);
          const { record, retrievals } = detail.turn;
          return ok({
            turn: {
              record: {
                turnId: record.turnId,
                startedAt: record.startedAt,
                status: record.status,
                userMessage: { content: clipText(record.userMessage.content, 1000) },
                toolCalls: record.toolCalls.map((tool) => ({
                  toolName: tool.toolName,
                  ...(tool.outcome === undefined ? {} : { outcome: tool.outcome }),
                })),
                extractedMemoryIds: record.extractedMemoryIds,
                versionPointers: {
                  model: record.versionPointers.model,
                  ...(record.versionPointers.promptMode === undefined ? {} : { promptMode: record.versionPointers.promptMode }),
                  ...(record.versionPointers.promptHash === undefined ? {} : { promptHash: record.versionPointers.promptHash }),
                },
              },
              retrievals: retrievals.map((item) => ({
                count: item.count,
                ...(item.retrievalSource === undefined ? {} : { retrievalSource: item.retrievalSource }),
              })),
            },
          });
        } catch (error) {
          if (error instanceof Error && error.name === 'AdminSessionTurnNotFoundError') return notFound('turn');
          throw error;
        }
      },
    },
    {
      method: 'GET',
      pattern: '/memory-deletions',
      hasBody: false,
      handle: async () => {
        const pending = await proposals.listPendingMemoryDeletionProposals();
        const recoverable = await proposals.listRecoverableMemoryDeletionProposals();
        return ok({
          pending: pending.map((proposal) => ({ ...proposal, awaitingHostTurn: host.awaitingHostTurn(proposal.id) })),
          recoverable,
        });
      },
    },
    {
      method: 'POST',
      pattern: '/memory-deletions/:id/approve',
      hasBody: false,
      handle: async ({ principal, params }) => {
        const proposal = await decidable(params['id'] ?? '');
        if (!proposal.ok) return proposal;
        if (proposal.value.status === 'pending_partner_alert') await proposals.markMemoryDeletionPartnerAlerted(proposal.value.id);
        const approved = await proposals.approveMemoryDeletionProposal(proposal.value.id, operatorId(principal));
        audit.append({
          actionType: 'memory_mutation',
          decision: 'allowed',
          narrative: `Approved memory deletion proposal ${approved.id}.`,
          details: `memory ${approved.memoryId}`,
          actor: 'operator',
        });
        return ok({ proposalId: approved.id, status: approved.status, deleteId: approved.deleteId ?? null });
      },
    },
    {
      method: 'POST',
      pattern: '/memory-deletions/:id/reject',
      hasBody: false,
      handle: async ({ principal, params }) => {
        const proposal = await decidable(params['id'] ?? '');
        if (!proposal.ok) return proposal;
        if (proposal.value.status === 'pending_partner_alert') await proposals.markMemoryDeletionPartnerAlerted(proposal.value.id);
        const denied = await proposals.denyMemoryDeletionProposal(proposal.value.id, operatorId(principal));
        audit.append({
          actionType: 'memory_mutation',
          decision: 'denied',
          narrative: `Rejected memory deletion proposal ${denied.id}; the memory stays.`,
          details: `memory ${denied.memoryId}`,
          actor: 'operator',
        });
        return ok({ proposalId: denied.id, status: denied.status });
      },
    },
    {
      method: 'POST',
      pattern: '/memories/:id/delete',
      hasBody: true,
      handle: async ({ principal, params, body }) => {
        const reason = isRecord(body) && isNonEmptyString(body['reason']) ? body['reason'].trim() : undefined;
        if (body !== undefined && body !== null && !isRecord(body)) return invalid('the body must be a JSON object');
        const id = params['id'] ?? '';
        const deleted = await handles.memoryStore.softDeleteMemory(id, { deletedBy: operatorId(principal), ...(reason === undefined ? {} : { reason }) });
        if (deleted === null) return notFound('memory');
        audit.append({
          actionType: 'memory_mutation',
          decision: 'allowed',
          narrative: `Deleted memory ${deleted.memoryId}; restorable with checkpoint ${deleted.deleteId}.`,
          ...(reason === undefined ? {} : { details: reason }),
          actor: 'operator',
        });
        return ok({ memoryId: deleted.memoryId, deleteId: deleted.deleteId, deletedAt: deleted.deletedAt });
      },
    },
    {
      method: 'POST',
      pattern: '/memories/restore',
      hasBody: true,
      handle: async ({ principal, body }) => {
        const deleteId = isRecord(body) && isNonEmptyString(body['deleteId']) ? body['deleteId'].trim() : null;
        if (deleteId === null) return invalid('deleteId is required');
        const restored = await handles.memoryStore.undoSoftDelete(deleteId, { restoredBy: operatorId(principal), actorRole: 'Operator' });
        if (restored === null) return notFound('delete checkpoint (or it was already restored)');
        audit.append({
          actionType: 'memory_mutation',
          decision: 'allowed',
          narrative: `Restored memory ${restored.memoryId} from checkpoint ${restored.deleteId}.`,
          actor: 'operator',
        });
        return ok({ memoryId: restored.memoryId, deleteId: restored.deleteId, restoredAt: restored.restoredAt ?? null });
      },
    },
    {
      method: 'GET',
      pattern: '/settings',
      hasBody: false,
      handle: () => Promise.resolve(ok({
        model: host.model,
        tier: loadCapabilityTierConfig(ownerFiles.dataDir, loadOptions),
        scheduler: loadSchedulerConfig(ownerFiles.dataDir, loadOptions),
        restartRequired,
      })),
    },
    {
      method: 'PUT',
      pattern: '/settings/tier',
      hasBody: true,
      handle: ({ body }) => Promise.resolve(writeOwnerFile('capability-tier', () => saveCapabilityTierConfig(ownerFiles.dataDir, body))),
    },
    {
      method: 'PUT',
      pattern: '/settings/scheduler',
      hasBody: true,
      handle: ({ body }) => Promise.resolve(writeOwnerFile('scheduler', () => saveSchedulerConfig(ownerFiles.dataDir, body))),
    },
  ];

  /** A pending proposal the operator may decide now: not one a host turn is still waiting to settle. */
  async function decidable(proposalId: string): Promise<Result<MemoryDeletionProposal>> {
    const proposal = await proposals.getMemoryDeletionProposal(proposalId);
    if (proposal === undefined) return notFound('memory deletion proposal');
    if (proposal.status !== 'pending_partner_alert' && proposal.status !== 'pending_operator_validation') {
      return conflict('not_pending', `the proposal is ${proposal.status}`);
    }
    if (host.awaitingHostTurn(proposal.id)) {
      return conflict('awaiting_host_turn', 'a host turn is waiting on its own approval for this proposal; answer it in the host');
    }
    return ok(proposal);
  }

  function writeOwnerFile(file: 'capability-tier' | 'scheduler', save: () => unknown): Result<unknown> {
    let saved: unknown;
    try {
      saved = save();
    } catch (error) {
      audit.append({ actionType: 'settings_change', decision: 'denied', narrative: `Refused an invalid ${file} owner file.`, actor: 'operator' });
      return invalid(error instanceof Error ? error.message : `the ${file} document is not valid`);
    }
    restartRequired = true;
    audit.append({ actionType: 'settings_change', decision: 'allowed', narrative: `Wrote the ${file} owner file; it applies at the next start.`, actor: 'operator' });
    return ok({ restartRequired: true, [file === 'scheduler' ? 'scheduler' : 'tier']: saved });
  }
}
