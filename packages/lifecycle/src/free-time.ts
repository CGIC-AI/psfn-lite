/**
 * Hosted execution for Lite-initiated parent free-time turns (idle and
 * quiet-hours).
 *
 * Core's `registerFreeTimeLane` retains the chooser, timing, gates, privacy,
 * continuity, rest, return-note projection and block budgets. When the host
 * enables `lifecycle.freeTime`, the parent free-time turns that core invokes
 * through `agentLoop.handleMessage` on `internal:free-time:*` are intercepted
 * in `HostTurnRelay.wrapTransport` instead of going to the in-core `base.stream`
 * model runtime.
 *
 * The bound Hermes profile claims each waiting turn over the lifecycle bridge
 * with its standing credential (bound to the primary contact and the bound
 * Hermes install), receives a fresh per-run credential and lease, runs the
 * turn with the profile's normal tools subject to existing approval,
 * capability, quiet-hours and egress policy, relays companion MCP tool calls
 * back into this open parent turn, and settles with a sanitized execution
 * report (host/model, trigger, attempted/succeeded/denied tool names and
 * outcome — never private text or tool arguments).
 *
 * Fail-closed invariants:
 * - No silent fallback to in-core `base.stream` when no host claims, a lease
 *   expires, a turn times out, or the host fails.
 * - Rest / suppressed / degraded chooser outcomes never reach `stream()`, so
 *   no host run is started.
 * - Foreground preemption aborts core's `AbortSignal`; the executor releases
 *   `agentLoop` immediately and marks the run `cancel_requested` so the host
 *   interrupts its agent without leaking turns or duplicating effects.
 * - Retried settlements from the same owner are idempotent; terminal
 *   `requestId`s are remembered so stream-adapter retries never start a second
 *   hosted run.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  NonRecoverableFallbackError,
  createTurnId,
  type LLMContext,
  type LLMProviderStreamOptions,
  type LLMResponse,
} from './companion.ts';
import {
  HostTurn,
  hostContextOf,
  type FreeTimeStreamInterceptor,
  type HostToolChoice,
  type HostTurnContext,
  type PendingCall,
  type ToolRelayResult,
} from './host-turns.ts';

export type FreeTimeTrigger = 'idle' | 'quiet_hours';

/** Distinct sanitized outcomes for one hosted free-time parent turn. */
export type HostedFreeTimeOutcome =
  | 'completed'
  | 'completed_no_tools'
  | 'stopped'
  | 'failed'
  | 'host_unavailable'
  | 'timed_out'
  | 'lease_expired'
  | 'preempted'
  | 'cancelled';

export interface HostedFreeTimePolicy {
  /** How long Lite waits for the bound host to claim a free-time parent turn before failing closed. */
  readonly claimTimeoutMs: number;
  /** Hard wall-clock limit for one claimed hosted free-time parent turn. */
  readonly turnTimeoutMs: number;
  /** Lease window between heartbeats or tool calls from the claiming host. */
  readonly leaseMs: number;
  /** Largest per-turn iteration budget a claiming host may declare. */
  readonly maxIterations: number;
}

export interface HostedFreeTimeExecutionMeta {
  readonly host: string;
  readonly model: string | null;
  readonly apiCalls: number;
  readonly attemptedTools: readonly string[];
  readonly succeededTools: readonly string[];
  readonly deniedTools: readonly string[];
}

export type HostedFreeTimeSettleOutcome =
  | { readonly kind: 'completed'; readonly reply: string }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'cancelled'; readonly reason: string }
  | { readonly kind: 'failed'; readonly code: string; readonly message: string };

/** Sanitized execution report emitted on every terminal hosted free-time run. Carries no private text or arguments. */
export interface HostedFreeTimeReport {
  readonly runId: string;
  readonly turnId: string;
  readonly channelId: string;
  readonly trigger: FreeTimeTrigger;
  readonly turnIndex: number;
  readonly hostInstance: string | null;
  readonly executionHost: string | null;
  readonly executionModel: string | null;
  readonly apiCalls: number;
  readonly attemptedTools: readonly string[];
  readonly succeededTools: readonly string[];
  readonly deniedTools: readonly string[];
  readonly outcome: HostedFreeTimeOutcome;
  readonly failureCode: string | null;
}

export interface HostedFreeTimeClaim {
  readonly runId: string;
  readonly turnId: string;
  readonly channelId: string;
  readonly trigger: FreeTimeTrigger;
  readonly turnIndex: number;
  readonly runCredential: string;
  readonly leaseMs: number;
  readonly turnTimeoutMs: number;
  readonly maxIterations: number;
  readonly context: HostTurnContext;
}

export interface HostedFreeTimeHeartbeat {
  readonly status: 'active' | 'cancel_requested';
  readonly reason: string | null;
}

export interface HostedFreeTimeSettleAnswer {
  readonly runId: string;
  readonly turnId: string;
  readonly outcome: HostedFreeTimeOutcome;
}

export type HostedFreeTimeRefusal =
  | 'unknown_run'
  | 'run_ended'
  | 'not_run_owner'
  | 'budget_exceeds_policy'
  | 'invalid';

export type HostedFreeTimeResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: HostedFreeTimeRefusal; readonly message: string };

export interface HostedFreeTimeExecutorOptions {
  readonly now?: () => number;
  readonly onReport?: (report: HostedFreeTimeReport) => void;
  /** Maximum number of terminal runs remembered for idempotent settle and retry suppression. */
  readonly historyLimit?: number;
}

/** Matches `free-time-${lane}-${turnIndex}-${timestamp}` built by core's `registerFreeTimeLane` invokeTurn. */
const FREE_TIME_REQUEST_PATTERN = /^free-time-(idle|quiet_hours)-(\d+)-/;
const FREE_TIME_CHANNEL_PREFIX = 'internal:free-time:';
/** Core's `REFLECTION_SILENT_TOKEN` (`src/core/scheduler/free-time.ts` isStopSignal): non-empty so stream validation accepts it, and treated as a clean stop by `runFreeTimeBlock`. */
const FREE_TIME_STOP_TOKEN = 'silent';
const DEFAULT_HISTORY_LIMIT = 256;

interface ParsedFreeTimeRequest {
  readonly requestId: string;
  readonly turnId: string;
  readonly channelId: string;
  readonly trigger: FreeTimeTrigger;
  readonly turnIndex: number;
}

/** Recognizes parent free-time turns initiated by core's `registerFreeTimeLane`. */
export function parseHostedFreeTimeRequest(context: LLMContext): ParsedFreeTimeRequest | null {
  const correlation = context.correlation;
  if (correlation === undefined) return null;
  if (correlation.callType !== 'scheduled') return null;
  const channelId = correlation.channelId;
  if (typeof channelId !== 'string' || !channelId.startsWith(FREE_TIME_CHANNEL_PREFIX) || channelId.length <= FREE_TIME_CHANNEL_PREFIX.length) {
    return null;
  }
  const requestId = correlation.requestId;
  if (typeof requestId !== 'string') return null;
  const match = FREE_TIME_REQUEST_PATTERN.exec(requestId);
  if (match === null) return null;
  const trigger = match[1] as FreeTimeTrigger;
  const turnIndex = Number.parseInt(match[2] ?? '0', 10);
  const turnId = typeof correlation.turnId === 'string' && correlation.turnId.trim() !== '' ? correlation.turnId : createTurnId();
  return { requestId, turnId, channelId, trigger, turnIndex };
}

/** Non-retryable error for core's stream-adapter: status 422 prevents `isRetryableError` from retrying. */
function nonRetryableError(message: string, options?: { callerCancelled?: boolean }): Error {
  const cause = Object.assign(new Error(message), { status: 422 });
  return new NonRecoverableFallbackError(cause, options);
}

function digestOf(credential: string): Buffer {
  return createHash('sha256').update(credential, 'utf8').digest();
}

function sameDigest(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function uniqueNames(names: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (name === '' || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

interface ActiveRun {
  readonly runId: string;
  readonly requestId: string;
  readonly turnId: string;
  readonly channelId: string;
  readonly trigger: FreeTimeTrigger;
  readonly turnIndex: number;
  readonly turn: HostTurn;
  readonly resolveStreamSettled: () => void;
  state: 'waiting_claim' | 'claimed' | 'settling' | 'cancel_requested' | 'ended';
  principal: string | null;
  hostInstance: string | null;
  owner: string | null;
  credentialDigest: Buffer | null;
  maxIterations: number;
  cancelReason: string | null;
  claimTimer: ReturnType<typeof setTimeout> | null;
  leaseTimer: ReturnType<typeof setTimeout> | null;
  turnTimer: ReturnType<typeof setTimeout> | null;
  reported: boolean;
}

interface SettledRecord {
  readonly runId: string;
  readonly turnId: string;
  readonly owner: string | null;
  readonly credentialDigest: Buffer | null;
  readonly outcome: HostedFreeTimeOutcome;
  readonly endedReason: string;
  readonly settledByHost: boolean;
}

export class HostedFreeTimeExecutor implements FreeTimeStreamInterceptor {
  private readonly policy: HostedFreeTimePolicy;
  private readonly now: () => number;
  private readonly onReport: ((report: HostedFreeTimeReport) => void) | undefined;
  private readonly historyLimit: number;
  private readonly activeByRequest = new Map<string, ActiveRun>();
  private readonly endedRequests = new Set<string>();
  private readonly settledRuns: SettledRecord[] = [];
  private readonly reports: HostedFreeTimeReport[] = [];
  private readonly claimWaiters = new Set<() => void>();
  private closed = false;

  constructor(policy: HostedFreeTimePolicy, options: HostedFreeTimeExecutorOptions = {}) {
    this.policy = policy;
    this.now = options.now ?? Date.now;
    this.onReport = options.onReport;
    this.historyLimit = options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
  }

  matches(context: LLMContext): boolean {
    return parseHostedFreeTimeRequest(context) !== null;
  }

  /** Recent sanitized execution reports, oldest first. */
  recentReports(): readonly HostedFreeTimeReport[] {
    return [...this.reports];
  }

  /** Active claimed run owned by `principal` (not cancelled or ended), for MCP tool relay. */
  activeRunForPrincipal(principal: string): { readonly runId: string; readonly turnId: string; readonly channelId: string } | null {
    const run = this.findClaimedForPrincipal(principal);
    return run === null ? null : { runId: run.runId, turnId: run.turnId, channelId: run.channelId };
  }

  /** Relays an MCP tool call into the primary principal's active hosted free-time turn. */
  async callToolForPrincipal(principal: string, name: string, args: Readonly<Record<string, unknown>>): Promise<ToolRelayResult | null> {
    const run = this.findClaimedForPrincipal(principal);
    if (run === null) return null;
    this.armLeaseTimer(run);
    return await run.turn.callTool(name, { ...args });
  }

  /** Explicit tool choice for the pending model call of an active claimed run. */
  async toolChoice(
    principal: string,
    hostInstance: string,
    runCredential: string,
  ): Promise<HostedFreeTimeResult<{ readonly toolChoice: HostToolChoice }>> {
    const looked = this.resolveByCredential(principal, hostInstance, runCredential);
    if (!looked.ok) return looked;
    if (looked.value.kind === 'settled') {
      return { ok: false, refusal: 'run_ended', message: `the hosted free-time run already ended (${looked.value.record.endedReason})` };
    }
    const run = looked.value.run;
    if (run.state === 'settling') {
      return { ok: false, refusal: 'run_ended', message: 'the hosted free-time run is already settling' };
    }
    if (run.state === 'cancel_requested') {
      return { ok: false, refusal: 'run_ended', message: `the hosted free-time run was cancelled (${run.cancelReason ?? 'cancelled'})` };
    }
    this.armLeaseTimer(run);
    return { ok: true, value: { toolChoice: await run.turn.toolChoice() } };
  }

  /**
   * Intercepts a `stream()` call from core's `registerFreeTimeLane` parent turn.
   * First call for a `requestId` opens a claimable run; subsequent calls for the
   * same `requestId` hand tool results back to the open `HostTurn`.
   */
  handleStreamCall(context: LLMContext, options?: LLMProviderStreamOptions): Promise<LLMResponse> {
    const parsed = parseHostedFreeTimeRequest(context);
    if (parsed === null) {
      return Promise.reject(nonRetryableError('stream call is not a hosted free-time parent turn'));
    }
    if (this.closed) {
      return Promise.reject(nonRetryableError('hosted free-time executor is closed'));
    }
    if (this.endedRequests.has(parsed.requestId)) {
      return Promise.reject(nonRetryableError('hosted free-time turn already ended'));
    }
    const existing = this.activeByRequest.get(parsed.requestId);
    if (existing !== undefined) {
      if (existing.state === 'ended' || existing.state === 'cancel_requested') {
        return Promise.reject(nonRetryableError('hosted free-time turn already ended'));
      }
      return this.bindPendingCall(existing, context, options, false);
    }
    if (options?.signal?.aborted === true) {
      const report: HostedFreeTimeReport = {
        runId: randomUUID(),
        turnId: parsed.turnId,
        channelId: parsed.channelId,
        trigger: parsed.trigger,
        turnIndex: parsed.turnIndex,
        hostInstance: null,
        executionHost: null,
        executionModel: null,
        apiCalls: 0,
        attemptedTools: [],
        succeededTools: [],
        deniedTools: [],
        outcome: 'preempted',
        failureCode: 'preempted',
      };
      this.rememberEndedRequest(parsed.requestId);
      this.emitReport(report);
      return Promise.reject(nonRetryableError('hosted free-time turn preempted before start', { callerCancelled: true }));
    }

    let resolveStreamSettled: () => void = () => undefined;
    const streamSettled = new Promise<void>((resolve) => {
      resolveStreamSettled = resolve;
    });
    const turn = new HostTurn({
      requestId: parsed.requestId,
      turnId: parsed.turnId,
      channelId: parsed.channelId,
      owner: 'free-time:unclaimed',
      done: streamSettled.then(() => ({
        kind: 'error' as const,
        error: new Error('hosted free-time stream settled'),
      })),
      context: hostContextOf(context),
      now: this.now(),
    });
    const run: ActiveRun = {
      runId: randomUUID(),
      requestId: parsed.requestId,
      turnId: parsed.turnId,
      channelId: parsed.channelId,
      trigger: parsed.trigger,
      turnIndex: parsed.turnIndex,
      turn,
      resolveStreamSettled,
      state: 'waiting_claim',
      principal: null,
      hostInstance: null,
      owner: null,
      credentialDigest: null,
      maxIterations: 0,
      cancelReason: null,
      claimTimer: null,
      leaseTimer: null,
      turnTimer: null,
      reported: false,
    };
    this.activeByRequest.set(parsed.requestId, run);
    this.armClaimTimer(run);
    const streamPromise = this.bindPendingCall(run, context, options, true);
    this.wakeClaimWaiters();
    return streamPromise;
  }

  /** Claims the next waiting free-time parent turn, optionally long-polling up to `waitMs`. */
  async claim(
    principal: string,
    hostInstance: string,
    input: { readonly maxIterations: number; readonly waitMs: number },
  ): Promise<HostedFreeTimeResult<HostedFreeTimeClaim | null>> {
    if (this.closed) return { ok: true, value: null };
    if (input.maxIterations > this.policy.maxIterations) {
      return {
        ok: false,
        refusal: 'budget_exceeds_policy',
        message: `declared maxIterations (${input.maxIterations}) exceeds hosted free-time policy (${this.policy.maxIterations})`,
      };
    }
    const immediate = this.tryClaimWaiting(principal, hostInstance, input.maxIterations);
    if (immediate !== null || input.waitMs <= 0) return { ok: true, value: immediate };

    const deadline = this.now() + input.waitMs;
    for (;;) {
      if (this.isClosed()) return { ok: true, value: null };
      const remaining = deadline - this.now();
      if (remaining <= 0) return { ok: true, value: null };
      await this.waitForWake(remaining);
      if (this.isClosed()) return { ok: true, value: null };
      const claimed = this.tryClaimWaiting(principal, hostInstance, input.maxIterations);
      if (claimed !== null) return { ok: true, value: claimed };
    }
  }

  private isClosed(): boolean {
    return this.closed;
  }

  /** Renews the lease for a claimed run or tells the host to stop if core preempted/cancelled it. */
  heartbeat(principal: string, hostInstance: string, runCredential: string): HostedFreeTimeResult<HostedFreeTimeHeartbeat> {
    const looked = this.resolveByCredential(principal, hostInstance, runCredential);
    if (!looked.ok) return looked;
    if (looked.value.kind === 'settled') {
      return { ok: false, refusal: 'run_ended', message: `the hosted free-time run already ended (${looked.value.record.endedReason})` };
    }
    const run = looked.value.run;
    if (run.state === 'settling') {
      return { ok: false, refusal: 'run_ended', message: 'the hosted free-time run is already settling' };
    }
    if (run.state === 'cancel_requested') {
      return { ok: true, value: { status: 'cancel_requested', reason: run.cancelReason } };
    }
    this.armLeaseTimer(run);
    return { ok: true, value: { status: 'active', reason: null } };
  }

  /** Settles a claimed hosted free-time turn with the host's execution metadata and outcome. Idempotent for the owning host. */
  async settle(
    principal: string,
    hostInstance: string,
    runCredential: string,
    input: { readonly execution: HostedFreeTimeExecutionMeta; readonly outcome: HostedFreeTimeSettleOutcome },
  ): Promise<HostedFreeTimeResult<HostedFreeTimeSettleAnswer>> {
    const looked = this.resolveByCredential(principal, hostInstance, runCredential);
    if (!looked.ok) return looked;
    if (looked.value.kind === 'settled') {
      const record = looked.value.record;
      if (record.settledByHost) {
        return { ok: true, value: { runId: record.runId, turnId: record.turnId, outcome: record.outcome } };
      }
      return { ok: false, refusal: 'run_ended', message: `the hosted free-time run already ended (${record.endedReason})` };
    }
    const run = looked.value.run;
    const attemptedTools = uniqueNames(input.execution.attemptedTools);
    const succeededTools = uniqueNames(input.execution.succeededTools);
    const deniedTools = uniqueNames(input.execution.deniedTools);

    if (run.state === 'settling') {
      return { ok: false, refusal: 'run_ended', message: 'the hosted free-time run is already settling' };
    }
    if (run.state === 'cancel_requested') {
      const outcome: HostedFreeTimeOutcome = run.cancelReason === 'preempted' ? 'preempted' : 'cancelled';
      const report: HostedFreeTimeReport = {
        runId: run.runId,
        turnId: run.turnId,
        channelId: run.channelId,
        trigger: run.trigger,
        turnIndex: run.turnIndex,
        hostInstance: run.hostInstance,
        executionHost: input.execution.host,
        executionModel: input.execution.model,
        apiCalls: input.execution.apiCalls,
        attemptedTools,
        succeededTools,
        deniedTools,
        outcome,
        failureCode: run.cancelReason ?? 'cancelled',
      };
      this.finalizeRun(run, outcome, run.cancelReason ?? 'cancelled', true, report);
      return { ok: true, value: { runId: run.runId, turnId: run.turnId, outcome } };
    }

    const { outcome: settleOutcome } = input;
    let resolvedOutcome: HostedFreeTimeOutcome;
    let failureCode: string | null = null;
    let replyToCore: string | null = null;
    if (settleOutcome.kind === 'completed') {
      const trimmed = settleOutcome.reply.trim();
      if (trimmed.toLowerCase() === FREE_TIME_STOP_TOKEN) {
        resolvedOutcome = 'stopped';
        replyToCore = FREE_TIME_STOP_TOKEN;
      } else {
        resolvedOutcome = succeededTools.length > 0 ? 'completed' : 'completed_no_tools';
        replyToCore = settleOutcome.reply;
      }
    } else if (settleOutcome.kind === 'stopped') {
      resolvedOutcome = 'stopped';
      replyToCore = FREE_TIME_STOP_TOKEN;
    } else if (settleOutcome.kind === 'cancelled') {
      resolvedOutcome = settleOutcome.reason === 'preempted' ? 'preempted' : 'cancelled';
      failureCode = settleOutcome.reason;
    } else {
      resolvedOutcome = 'failed';
      failureCode = settleOutcome.code;
    }

    const report: HostedFreeTimeReport = {
      runId: run.runId,
      turnId: run.turnId,
      channelId: run.channelId,
      trigger: run.trigger,
      turnIndex: run.turnIndex,
      hostInstance: run.hostInstance,
      executionHost: input.execution.host,
      executionModel: input.execution.model,
      apiCalls: input.execution.apiCalls,
      attemptedTools,
      succeededTools,
      deniedTools,
      outcome: resolvedOutcome,
      failureCode,
    };

    // Transition to settling so no further tool calls or concurrent settles interleave,
    // answer the suspended stream call (serialized behind any in-flight tool call), then finalize.
    run.state = 'settling';
    this.clearTimers(run);
    if (replyToCore !== null) {
      await run.turn.complete(replyToCore);
    } else {
      await run.turn.fail(failureCode ?? resolvedOutcome);
    }
    this.finalizeRun(run, resolvedOutcome, failureCode ?? resolvedOutcome, true, report);
    return { ok: true, value: { runId: run.runId, turnId: run.turnId, outcome: resolvedOutcome } };
  }

  /** Cancels any waiting or claimed runs cleanly when the runtime shuts down. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const run of [...this.activeByRequest.values()]) {
      const report: HostedFreeTimeReport = {
        runId: run.runId,
        turnId: run.turnId,
        channelId: run.channelId,
        trigger: run.trigger,
        turnIndex: run.turnIndex,
        hostInstance: run.hostInstance,
        executionHost: null,
        executionModel: null,
        apiCalls: 0,
        attemptedTools: [],
        succeededTools: [],
        deniedTools: [],
        outcome: 'cancelled',
        failureCode: 'runtime_closed',
      };
      this.finalizeRun(run, 'cancelled', 'runtime_closed', false, report);
      void run.turn.fail('runtime_closed');
    }
    this.wakeClaimWaiters();
  }

  private bindPendingCall(
    run: ActiveRun,
    context: LLMContext,
    options: LLMProviderStreamOptions | undefined,
    isFirstCall: boolean,
  ): Promise<LLMResponse> {
    return new Promise<LLMResponse>((resolve, reject) => {
      const signal = options?.signal;
      let settled = false;
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        this.handleCoreAbort(run);
        reject(nonRetryableError('hosted free-time turn preempted', { callerCancelled: true }));
        run.resolveStreamSettled();
      };
      const call: PendingCall = {
        context,
        resolve: (value) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
          if (value.stopReason !== 'toolUse') run.resolveStreamSettled();
        },
        reject: (error) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          const wrapped = error instanceof NonRecoverableFallbackError
            ? new NonRecoverableFallbackError(Object.assign(error.causeError, { status: 422 }), error.callerCancelled ? { callerCancelled: true } : undefined)
            : nonRetryableError(error.message);
          reject(wrapped);
          run.resolveStreamSettled();
        },
      };
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      if (isFirstCall && run.state === 'ended') {
        call.reject(nonRetryableError('hosted free-time turn already ended'));
        return;
      }
      run.turn.accept(call);
    });
  }

  /** Core aborted the free-time run (e.g. foreground turn preemption or shutdown). */
  private handleCoreAbort(run: ActiveRun): void {
    if (run.state === 'ended') return;
    if (run.state === 'waiting_claim') {
      const report: HostedFreeTimeReport = {
        runId: run.runId,
        turnId: run.turnId,
        channelId: run.channelId,
        trigger: run.trigger,
        turnIndex: run.turnIndex,
        hostInstance: null,
        executionHost: null,
        executionModel: null,
        apiCalls: 0,
        attemptedTools: [],
        succeededTools: [],
        deniedTools: [],
        outcome: 'preempted',
        failureCode: 'preempted',
      };
      this.finalizeRun(run, 'preempted', 'preempted', false, report);
      return;
    }
    if (run.state === 'claimed') {
      run.state = 'cancel_requested';
      run.cancelReason = 'preempted';
      this.clearTimers(run);
      // Keep the run briefly so the host's next heartbeat sees `cancel_requested` and settles cleanly;
      // if the host never checks in within leaseMs, finalize it so nothing leaks.
      run.leaseTimer = setTimeout(() => {
        if (run.state !== 'cancel_requested') return;
        const report: HostedFreeTimeReport = {
          runId: run.runId,
          turnId: run.turnId,
          channelId: run.channelId,
          trigger: run.trigger,
          turnIndex: run.turnIndex,
          hostInstance: run.hostInstance,
          executionHost: null,
          executionModel: null,
          apiCalls: 0,
          attemptedTools: [],
          succeededTools: [],
          deniedTools: [],
          outcome: 'preempted',
          failureCode: 'preempted',
        };
        this.finalizeRun(run, 'preempted', 'preempted', false, report);
      }, this.policy.leaseMs);
      run.leaseTimer.unref();
    }
  }

  private tryClaimWaiting(principal: string, hostInstance: string, maxIterations: number): HostedFreeTimeClaim | null {
    for (const run of this.activeByRequest.values()) {
      if (run.state !== 'waiting_claim') continue;
      const runCredential = randomBytes(32).toString('base64url');
      run.state = 'claimed';
      run.principal = principal;
      run.hostInstance = hostInstance;
      run.owner = `${principal}/${hostInstance}`;
      run.credentialDigest = digestOf(runCredential);
      run.maxIterations = maxIterations;
      if (run.claimTimer !== null) {
        clearTimeout(run.claimTimer);
        run.claimTimer = null;
      }
      this.armLeaseTimer(run);
      this.armTurnTimer(run);
      return {
        runId: run.runId,
        turnId: run.turnId,
        channelId: run.channelId,
        trigger: run.trigger,
        turnIndex: run.turnIndex,
        runCredential,
        leaseMs: this.policy.leaseMs,
        turnTimeoutMs: this.policy.turnTimeoutMs,
        maxIterations,
        context: run.turn.context,
      };
    }
    return null;
  }

  private findClaimedForPrincipal(principal: string): ActiveRun | null {
    for (const run of this.activeByRequest.values()) {
      if (run.state === 'claimed' && run.principal === principal) return run;
    }
    return null;
  }

  private resolveByCredential(
    principal: string,
    hostInstance: string,
    runCredential: string,
  ): HostedFreeTimeResult<{ readonly kind: 'active'; readonly run: ActiveRun } | { readonly kind: 'settled'; readonly record: SettledRecord }> {
    const digest = digestOf(runCredential);
    const expectedOwner = `${principal}/${hostInstance}`;
    for (const run of this.activeByRequest.values()) {
      if (run.credentialDigest !== null && sameDigest(run.credentialDigest, digest)) {
        if (run.owner !== expectedOwner) {
          return { ok: false, refusal: 'not_run_owner', message: 'this hosted free-time run belongs to another host instance or principal' };
        }
        return { ok: true, value: { kind: 'active', run } };
      }
    }
    for (const record of this.settledRuns) {
      if (record.credentialDigest !== null && sameDigest(record.credentialDigest, digest)) {
        if (record.owner !== expectedOwner) {
          return { ok: false, refusal: 'not_run_owner', message: 'this hosted free-time run belongs to another host instance or principal' };
        }
        return { ok: true, value: { kind: 'settled', record } };
      }
    }
    return { ok: false, refusal: 'unknown_run', message: 'unknown hosted free-time run credential' };
  }

  private armClaimTimer(run: ActiveRun): void {
    run.claimTimer = setTimeout(() => {
      if (run.state !== 'waiting_claim') return;
      const report: HostedFreeTimeReport = {
        runId: run.runId,
        turnId: run.turnId,
        channelId: run.channelId,
        trigger: run.trigger,
        turnIndex: run.turnIndex,
        hostInstance: null,
        executionHost: null,
        executionModel: null,
        apiCalls: 0,
        attemptedTools: [],
        succeededTools: [],
        deniedTools: [],
        outcome: 'host_unavailable',
        failureCode: 'host_unavailable',
      };
      this.finalizeRun(run, 'host_unavailable', 'host_unavailable', false, report);
      void run.turn.fail('host_unavailable');
    }, this.policy.claimTimeoutMs);
    run.claimTimer.unref();
  }

  private armLeaseTimer(run: ActiveRun): void {
    if (run.leaseTimer !== null) clearTimeout(run.leaseTimer);
    run.leaseTimer = setTimeout(() => {
      if (run.state !== 'claimed') return;
      const report: HostedFreeTimeReport = {
        runId: run.runId,
        turnId: run.turnId,
        channelId: run.channelId,
        trigger: run.trigger,
        turnIndex: run.turnIndex,
        hostInstance: run.hostInstance,
        executionHost: null,
        executionModel: null,
        apiCalls: 0,
        attemptedTools: [],
        succeededTools: [],
        deniedTools: [],
        outcome: 'lease_expired',
        failureCode: 'host_lease_expired',
      };
      this.finalizeRun(run, 'lease_expired', 'host_lease_expired', false, report);
      void run.turn.fail('host_lease_expired');
    }, this.policy.leaseMs);
    run.leaseTimer.unref();
  }

  private armTurnTimer(run: ActiveRun): void {
    if (run.turnTimer !== null) clearTimeout(run.turnTimer);
    run.turnTimer = setTimeout(() => {
      if (run.state !== 'claimed') return;
      const report: HostedFreeTimeReport = {
        runId: run.runId,
        turnId: run.turnId,
        channelId: run.channelId,
        trigger: run.trigger,
        turnIndex: run.turnIndex,
        hostInstance: run.hostInstance,
        executionHost: null,
        executionModel: null,
        apiCalls: 0,
        attemptedTools: [],
        succeededTools: [],
        deniedTools: [],
        outcome: 'timed_out',
        failureCode: 'host_turn_timeout',
      };
      this.finalizeRun(run, 'timed_out', 'host_turn_timeout', false, report);
      void run.turn.fail('host_turn_timeout');
    }, this.policy.turnTimeoutMs);
    run.turnTimer.unref();
  }

  private clearTimers(run: ActiveRun): void {
    if (run.claimTimer !== null) {
      clearTimeout(run.claimTimer);
      run.claimTimer = null;
    }
    if (run.leaseTimer !== null) {
      clearTimeout(run.leaseTimer);
      run.leaseTimer = null;
    }
    if (run.turnTimer !== null) {
      clearTimeout(run.turnTimer);
      run.turnTimer = null;
    }
  }

  private finalizeRun(
    run: ActiveRun,
    outcome: HostedFreeTimeOutcome,
    endedReason: string,
    settledByHost: boolean,
    report: HostedFreeTimeReport,
  ): void {
    if (run.state === 'ended') return;
    run.state = 'ended';
    this.clearTimers(run);
    this.activeByRequest.delete(run.requestId);
    this.rememberEndedRequest(run.requestId);
    if (run.credentialDigest !== null) {
      this.settledRuns.push({
        runId: run.runId,
        turnId: run.turnId,
        owner: run.owner,
        credentialDigest: run.credentialDigest,
        outcome,
        endedReason,
        settledByHost,
      });
      while (this.settledRuns.length > this.historyLimit) this.settledRuns.shift();
    }
    run.turn.markEnded({ kind: 'error', error: new Error(`hosted free-time run ended: ${endedReason}`) });
    run.resolveStreamSettled();
    if (!run.reported) {
      run.reported = true;
      this.emitReport(report);
    }
  }

  private rememberEndedRequest(requestId: string): void {
    this.endedRequests.add(requestId);
    while (this.endedRequests.size > this.historyLimit) {
      const oldest = this.endedRequests.values().next().value;
      if (oldest === undefined) break;
      this.endedRequests.delete(oldest);
    }
  }

  private emitReport(report: HostedFreeTimeReport): void {
    this.reports.push(report);
    while (this.reports.length > this.historyLimit) this.reports.shift();
    this.onReport?.(report);
  }

  private waitForWake(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.claimWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref();
      this.claimWaiters.add(done);
    });
  }

  private wakeClaimWaiters(): void {
    for (const wake of [...this.claimWaiters]) wake();
  }
}
