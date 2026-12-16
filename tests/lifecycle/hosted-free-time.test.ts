/**
 * Unit tests for hosted free-time execution: stream-call classification,
 * wire parsing, per-run credential ownership, idempotent settlement, retry
 * suppression, timeouts/leases, foreground preemption, distinct outcomes and
 * privacy sanitization of execution reports.
 */
import { describe, expect, it } from 'vitest';
import {
  HostedFreeTimeExecutor,
  parseHostedFreeTimeRequest,
  type HostedFreeTimeReport,
} from '../../packages/lifecycle/src/free-time.ts';
import type { LLMContext } from '../../packages/lifecycle/src/companion.ts';
import { parseFreeTimeClaim, parseFreeTimeRun, parseFreeTimeSettle } from '../../packages/lifecycle/src/wire.ts';

const INSTALL = '5e1f0c2d9a8b47e6b3c4d5e6f7a8b9c0';

function freeTimeContext(overrides: Partial<NonNullable<LLMContext['correlation']>> = {}, userText = '[Free time]\nExplore.'): LLMContext {
  return {
    systemPrompt: 'Companion identity prompt.',
    messages: [{ role: 'user', content: userText }],
    tools: [],
    correlation: {
      channelId: 'internal:free-time:private',
      requestId: 'free-time-idle-0-1797000000000',
      turnId: '0195b800-0000-7000-8000-000000000001',
      callType: 'scheduled',
      ...overrides,
    },
  } as unknown as LLMContext;
}

describe('parseHostedFreeTimeRequest', () => {
  it('recognizes idle and quiet-hours scheduled parent free-time turns and ignores all other calls', () => {
    expect(parseHostedFreeTimeRequest(freeTimeContext())).toMatchObject({
      trigger: 'idle',
      turnIndex: 0,
      channelId: 'internal:free-time:private',
    });
    expect(parseHostedFreeTimeRequest(freeTimeContext({ requestId: 'free-time-quiet_hours-2-1797000000001' }))).toMatchObject({
      trigger: 'quiet_hours',
      turnIndex: 2,
    });
    expect(parseHostedFreeTimeRequest(freeTimeContext({ channelId: 'internal:heartbeat' }))).toBeNull();
    expect(parseHostedFreeTimeRequest(freeTimeContext({ channelId: 'internal:reflection:daily' }))).toBeNull();
    expect(parseHostedFreeTimeRequest(freeTimeContext({ channelId: 'api:hermes:abc' }))).toBeNull();
    expect(parseHostedFreeTimeRequest(freeTimeContext({ callType: 'chat' }))).toBeNull();
    expect(parseHostedFreeTimeRequest(freeTimeContext({ requestId: 'heartbeat-1' }))).toBeNull();
  });
});

describe('hosted free-time wire parsers', () => {
  it('validates claim, heartbeat and settle payloads strictly and refuses tool arguments or unknown keys', () => {
    expect(parseFreeTimeClaim({ hostInstance: 'hermes-1', hermesInstallId: INSTALL, maxIterations: 25, waitMs: 1000 })).toMatchObject({ ok: true });
    expect(parseFreeTimeClaim({ hostInstance: 'hermes-1', hermesInstallId: INSTALL, maxIterations: 25, waitMs: 1000, extra: 1 })).toMatchObject({ ok: false });
    expect(parseFreeTimeRun({ hostInstance: 'hermes-1', hermesInstallId: INSTALL, runCredential: 'a'.repeat(32) })).toMatchObject({ ok: true });
    expect(parseFreeTimeSettle({
      hostInstance: 'hermes-1',
      hermesInstallId: INSTALL,
      runCredential: 'a'.repeat(32),
      execution: {
        host: 'hermes',
        model: 'openai/gpt-5.4',
        apiCalls: 2,
        tools: { attempted: ['read_file', 'terminal'], succeeded: ['read_file'], denied: ['terminal'] },
      },
      outcome: { kind: 'completed', reply: 'Finished reading.' },
    })).toMatchObject({ ok: true });
    // Tool entries must be tool names, never arguments or free text.
    const badTool = parseFreeTimeSettle({
      hostInstance: 'hermes-1',
      hermesInstallId: INSTALL,
      runCredential: 'a'.repeat(32),
      execution: {
        host: 'hermes',
        model: null,
        apiCalls: 1,
        tools: { attempted: ['read_file /etc/passwd'], succeeded: [], denied: [] },
      },
      outcome: { kind: 'stopped' },
    });
    expect(badTool.ok).toBe(false);
    // Completed outcome must carry non-empty reply.
    const emptyReply = parseFreeTimeSettle({
      hostInstance: 'hermes-1',
      hermesInstallId: INSTALL,
      runCredential: 'a'.repeat(32),
      execution: { host: 'hermes', model: null, apiCalls: 1, tools: { attempted: [], succeeded: [], denied: [] } },
      outcome: { kind: 'completed', reply: '   ' },
    });
    expect(emptyReply.ok).toBe(false);
  });
});

describe('HostedFreeTimeExecutor', () => {
  it('enforces single-claim ownership, idempotent settle, retry suppression, distinct outcomes and privacy', async () => {
    const reports: HostedFreeTimeReport[] = [];
    const executor = new HostedFreeTimeExecutor(
      { claimTimeoutMs: 5_000, turnTimeoutMs: 5_000, leaseMs: 5_000, maxIterations: 25 },
      { onReport: (report) => reports.push(report) },
    );
    const secretReply = 'PRIVATE_REPLY_TEXT_DO_NOT_LEAK_9911';
    const ctx = freeTimeContext({ requestId: 'free-time-idle-0-1001' }, 'PRIVATE_PROMPT_SECRET_8822');

    // Over-budget claim is refused.
    expect(await executor.claim('op', 'hermes-1', { maxIterations: 26, waitMs: 0 })).toMatchObject({ ok: false, refusal: 'budget_exceeds_policy' });

    const streamPromise = executor.handleStreamCall(ctx);
    const first = await executor.claim('op', 'hermes-1', { maxIterations: 20, waitMs: 0 });
    expect(first.ok).toBe(true);
    if (!first.ok || first.value === null) throw new Error('expected claim');
    // A second host cannot claim the already-claimed run.
    expect(await executor.claim('op', 'hermes-2', { maxIterations: 20, waitMs: 0 })).toEqual({ ok: true, value: null });
    // Another host instance cannot heartbeat or settle this credential.
    expect(executor.heartbeat('op', 'hermes-2', first.value.runCredential)).toMatchObject({ ok: false, refusal: 'not_run_owner' });
    expect(executor.heartbeat('op', 'hermes-1', first.value.runCredential)).toEqual({ ok: true, value: { status: 'active', reason: null } });

    const settlePayload = {
      execution: { host: 'hermes', model: 'openai/gpt-5.4', apiCalls: 2, attemptedTools: ['read_file', 'terminal'], succeededTools: ['read_file'], deniedTools: ['terminal'] },
      outcome: { kind: 'completed' as const, reply: secretReply },
    };
    const settled = await executor.settle('op', 'hermes-1', first.value.runCredential, settlePayload);
    expect(settled).toEqual({ ok: true, value: { runId: first.value.runId, turnId: first.value.turnId, outcome: 'completed' } });
    // Retrying settle from the same owner is idempotent; heartbeat after settle returns run_ended.
    expect(await executor.settle('op', 'hermes-1', first.value.runCredential, settlePayload)).toEqual(settled);
    expect(executor.heartbeat('op', 'hermes-1', first.value.runCredential)).toMatchObject({ ok: false, refusal: 'run_ended' });

    const response = await streamPromise;
    expect(response.content).toBe(secretReply);

    // Retry of the same terminal requestId is rejected immediately without creating a new hosted run.
    await expect(executor.handleStreamCall(ctx)).rejects.toThrow(/already ended/);
    expect(await executor.claim('op', 'hermes-1', { maxIterations: 20, waitMs: 0 })).toEqual({ ok: true, value: null });

    // Report carries host/model/trigger/tool names/outcome and zero private text or credentials.
    expect(reports).toHaveLength(1);
    const report = reports[0]!;
    expect(report).toMatchObject({
      runId: first.value.runId,
      turnId: first.value.turnId,
      trigger: 'idle',
      executionHost: 'hermes',
      executionModel: 'openai/gpt-5.4',
      attemptedTools: ['read_file', 'terminal'],
      succeededTools: ['read_file'],
      deniedTools: ['terminal'],
      outcome: 'completed',
      failureCode: null,
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(secretReply);
    expect(serialized).not.toContain('PRIVATE_PROMPT_SECRET_8822');
    expect(serialized).not.toContain(first.value.runCredential);

    // Distinct completed_no_tools outcome when no tool succeeded.
    const noToolStream = executor.handleStreamCall(freeTimeContext({ requestId: 'free-time-quiet_hours-0-1002' }));
    const noToolClaim = await executor.claim('op', 'hermes-1', { maxIterations: 10, waitMs: 0 });
    if (!noToolClaim.ok || noToolClaim.value === null) throw new Error('expected claim');
    const noToolSettle = await executor.settle('op', 'hermes-1', noToolClaim.value.runCredential, {
      execution: { host: 'hermes', model: 'openai/gpt-5.4', apiCalls: 1, attemptedTools: ['terminal'], succeededTools: [], deniedTools: ['terminal'] },
      outcome: { kind: 'completed', reply: 'Just reflecting without tools.' },
    });
    expect(noToolSettle).toMatchObject({ ok: true, value: { outcome: 'completed_no_tools' } });
    await noToolStream;

    // Stopped outcome sends core's silent stop token.
    const stopStream = executor.handleStreamCall(freeTimeContext({ requestId: 'free-time-idle-1-1003' }));
    const stopClaim = await executor.claim('op', 'hermes-1', { maxIterations: 10, waitMs: 0 });
    if (!stopClaim.ok || stopClaim.value === null) throw new Error('expected claim');
    const stopSettle = await executor.settle('op', 'hermes-1', stopClaim.value.runCredential, {
      execution: { host: 'hermes', model: 'openai/gpt-5.4', apiCalls: 1, attemptedTools: [], succeededTools: [], deniedTools: [] },
      outcome: { kind: 'stopped' },
    });
    expect(stopSettle).toMatchObject({ ok: true, value: { outcome: 'stopped' } });
    expect((await stopStream).content).toBe('silent');

    executor.close();
  });

  it('fails closed on host_unavailable, lease_expired, timed_out and core preemption without leaking runs', async () => {
    const reports: HostedFreeTimeReport[] = [];
    const executor = new HostedFreeTimeExecutor(
      { claimTimeoutMs: 40, turnTimeoutMs: 120, leaseMs: 60, maxIterations: 10 },
      { onReport: (report) => reports.push(report) },
    );

    // 1. Unavailable host -> fails closed after claimTimeoutMs.
    await expect(executor.handleStreamCall(freeTimeContext({ requestId: 'free-time-idle-0-2001' }))).rejects.toThrow(/host_unavailable/);
    expect(reports.at(-1)?.outcome).toBe('host_unavailable');

    // 2. Lease expiry -> fails closed when host stops heartbeating.
    const leaseStream = executor.handleStreamCall(freeTimeContext({ requestId: 'free-time-idle-0-2002' }));
    const leaseClaim = await executor.claim('op', 'hermes-1', { maxIterations: 10, waitMs: 0 });
    if (!leaseClaim.ok || leaseClaim.value === null) throw new Error('expected claim');
    await expect(leaseStream).rejects.toThrow(/host_lease_expired/);
    expect(reports.at(-1)?.outcome).toBe('lease_expired');
    expect(executor.heartbeat('op', 'hermes-1', leaseClaim.value.runCredential)).toMatchObject({ ok: false, refusal: 'run_ended' });

    // 3. Hard turn timeout -> fails closed even while heartbeating.
    const timeoutStream = executor.handleStreamCall(freeTimeContext({ requestId: 'free-time-quiet_hours-0-2003' }));
    const timeoutClaim = await executor.claim('op', 'hermes-1', { maxIterations: 10, waitMs: 0 });
    if (!timeoutClaim.ok || timeoutClaim.value === null) throw new Error('expected claim');
    const hb = setInterval(() => {
      executor.heartbeat('op', 'hermes-1', timeoutClaim.value!.runCredential);
    }, 25);
    try {
      await expect(timeoutStream).rejects.toThrow(/host_turn_timeout/);
    } finally {
      clearInterval(hb);
    }
    expect(reports.at(-1)?.outcome).toBe('timed_out');

    // 4. Core preemption via AbortSignal -> cancels stream immediately and signals host on next heartbeat.
    const controller = new AbortController();
    const preemptStream = executor.handleStreamCall(freeTimeContext({ requestId: 'free-time-idle-0-2004' }), { signal: controller.signal });
    const preemptClaim = await executor.claim('op', 'hermes-1', { maxIterations: 10, waitMs: 0 });
    if (!preemptClaim.ok || preemptClaim.value === null) throw new Error('expected claim');
    controller.abort(new Error('preempted by foreground'));
    await expect(preemptStream).rejects.toThrow(/preempted/);
    expect(executor.heartbeat('op', 'hermes-1', preemptClaim.value.runCredential)).toEqual({
      ok: true,
      value: { status: 'cancel_requested', reason: 'preempted' },
    });
    const preemptSettled = await executor.settle('op', 'hermes-1', preemptClaim.value.runCredential, {
      execution: { host: 'hermes', model: 'openai/gpt-5.4', apiCalls: 1, attemptedTools: [], succeededTools: [], deniedTools: [] },
      outcome: { kind: 'cancelled', reason: 'preempted' },
    });
    expect(preemptSettled).toMatchObject({ ok: true, value: { outcome: 'preempted' } });
    expect(reports.at(-1)?.outcome).toBe('preempted');

    executor.close();
  });
});
