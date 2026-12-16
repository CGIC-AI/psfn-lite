/**
 * Real-scheduler integration tests for hosted free-time parent turns
 * (`lifecycle.freeTime`): exercises both `free-time:idle` and
 * `free-time:quiet-hours` through the actual companion scheduler with real
 * PostgreSQL, MCP companion tool relay, chooser rest, budget enforcement,
 * retries, foreground contention/preemption, timeout/unavailable host (no
 * silent fallback to in-core `base.stream`), private continuity, and sanitized
 * diagnostic reports.
 */
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { HostedFreeTimeReport } from '../../packages/lifecycle/src/index.ts';
import type { Script } from '../support/faux-model.ts';
import { RUNTIME_TIMEOUT_MS } from '../support/lite-world.ts';
import { dockerTestsOptedOut } from '../support/postgres-harness.ts';
import { INSTALL, bridge, mcpClient, useBridgeWorld, type BridgeWorld } from './bridge-world.ts';

const POLICY = { claimTimeoutMs: 1_200, turnTimeoutMs: 2_500, leaseMs: 1_500, maxIterations: 25 };
const OTHER_INSTALL = 'ffffffffffffffffffffffffffffffff';

interface ClaimedRun {
  readonly runId: string;
  readonly turnId: string;
  readonly channelId: string;
  readonly trigger: 'idle' | 'quiet_hours';
  readonly turnIndex: number;
  readonly runCredential: string;
  readonly leaseMs: number;
  readonly turnTimeoutMs: number;
  readonly maxIterations: number;
  readonly context: {
    readonly systemPrompt: string;
    readonly messages: readonly { readonly role: string; readonly text: string }[];
    readonly tools: readonly string[];
  };
}

let chooserOption: 'private_wander' | 'rest' = 'private_wander';

const chooserScript: Script = (call) => {
  if (call.systemPrompt.includes('[Free-time choice]')) {
    return JSON.stringify({ optionId: chooserOption, reason: chooserOption === 'rest' ? 'resting now' : 'exploring' });
  }
  return 'summary of private work';
};

async function configureSchedulerForFreeTime(dataDir: string): Promise<void> {
  const path = join(dataDir, 'scheduler.json');
  const doc = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  // Wide rest window so quiet-hours free time is eligible at any wall-clock time during the test.
  doc['episodicProcessing'] = {
    enabled: true,
    startLocalTime: '00:00',
    endLocalTime: '23:59',
    timeZone: 'local',
    inactivityThresholdMinutes: 1,
  };
  doc['freeTime'] = {
    enabled: true,
    minBlockIntervalMinutes: 1,
    maxBlocksPerDay: 20,
    seedText: 'Explore something interesting during free time.',
    quietHours: { enabled: true, checkIntervalMs: 3_600_000 },
    idle: { enabled: true, checkIntervalMs: 3_600_000, minIdleMinutes: 1 },
    budget: { maxTurns: 2, maxChargeUnits: 8 },
    returnNote: { summaryMaxTokens: 160 },
  };
  const social = (doc['socialAutonomy'] ?? {}) as Record<string, unknown>;
  social['freeTimeChooser'] = {
    enabled: true,
    chooserDeadlineMs: 10_000,
    chooserMaxOutputTokens: 256,
    projectListCap: 4,
    projectMetadataChars: 120,
    silencePersistenceMinutes: 1,
    chooserReasoningDeadlineMs: 10_000,
  };
  doc['socialAutonomy'] = social;
  await writeFile(path, `${JSON.stringify(doc, null, 2)}\n`);
}

async function triggerSchedulerTask(w: BridgeWorld, taskId: 'free-time:idle' | 'free-time:quiet-hours', advanceMs: (ms: number) => void): Promise<void> {
  // Pause the sibling free-time task while ticking so each test drives exactly one named scheduler lane.
  const other = taskId === 'free-time:idle' ? 'free-time:quiet-hours' : 'free-time:idle';
  w.runtime.companion.scheduler.updateTask(other, { state: 'paused' });
  w.runtime.companion.scheduler.updateTask(taskId, { state: 'idle', intervalMs: 1 });
  advanceMs(5);
  try {
    await w.runtime.companion.scheduler.tick();
  } finally {
    w.runtime.companion.scheduler.updateTask(taskId, { intervalMs: 3_600_000 });
    w.runtime.companion.scheduler.updateTask(other, { state: 'idle', intervalMs: 3_600_000 });
  }
}

async function claimFreeTime(w: BridgeWorld, credential: string, hostInstance = 'hermes-ft-1', waitMs = 5_000): Promise<ClaimedRun | null> {
  const res = await bridge(w, 'free-time/claim', credential, {
    hostInstance,
    hermesInstallId: INSTALL,
    maxIterations: 20,
    waitMs,
  });
  expect(res.status).toBe(200);
  return (res.body['run'] as ClaimedRun | null) ?? null;
}

function freeTimeReports(w: BridgeWorld): readonly HostedFreeTimeReport[] {
  return w.runtime.freeTimeReports();
}

describe.skipIf(dockerTestsOptedOut('lifecycle hosted free time'))('hosted free-time parent turns over the real scheduler', () => {
  const realDateNow = Date.now.bind(Date);
  let clockOffsetMs = 0;
  const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => realDateNow() + clockOffsetMs);
  afterAll(() => {
    nowSpy.mockRestore();
  });
  const advanceClockMinutes = (minutes: number): void => {
    clockOffsetMs += minutes * 60_000;
  };
  const advanceClockMs = (ms: number): void => {
    clockOffsetMs += ms;
  };

  const world = useBridgeWorld(chooserScript, {
    freeTime: POLICY,
    editDataDir: configureSchedulerForFreeTime,
  });

  it('runs both quiet-hours and idle free time through the scheduler, relays MCP tools, enforces auth/budgets, and keeps reports private', async () => {
    const w = world();
    const operator = w.credentials['hermes-operator'];
    const friend = w.credentials['hermes-friend'];
    chooserOption = 'private_wander';

    // Auth & install & budget checks on free-time/claim.
    expect((await bridge(w, 'free-time/claim', friend, { hostInstance: 'hermes-1', hermesInstallId: INSTALL, maxIterations: 20, waitMs: 0 })).status).toBe(403);
    expect((await bridge(w, 'free-time/claim', operator, { hostInstance: 'hermes-1', hermesInstallId: OTHER_INSTALL, maxIterations: 20, waitMs: 0 })).status).toBe(403);
    expect((await bridge(w, 'free-time/claim', operator, { hostInstance: 'hermes-1', hermesInstallId: INSTALL, maxIterations: 26, waitMs: 0 })).status).toBe(409);

    // 1. Quiet-hours free time through the actual scheduler (run first before any foreground partner activity).
    const quietMarker = `QH-MARKER-${randomBytes(8).toString('hex')}`;
    const quietTick = triggerSchedulerTask(w, 'free-time:quiet-hours', advanceClockMs);
    const quietRun = await claimFreeTime(w, operator);
    expect(quietRun).not.toBeNull();
    expect(quietRun).toMatchObject({ trigger: 'quiet_hours', turnIndex: 0 });
    expect(quietRun!.channelId.startsWith('internal:free-time:')).toBe(true);

    // Inside the hosted free-time turn, companion MCP tools route into this open parent turn.
    const client = await mcpClient(w, operator);
    try {
      const wrote = await client.callTool({ name: 'journal', arguments: { action: 'write', path: 'free-time/quiet.md', content: `Quiet finding: ${quietMarker}` } });
      expect(wrote.isError ?? false).toBe(false);
    } finally {
      await client.close();
    }

    // Settle turn 0 with completed reply carrying the marker; retry settle to verify idempotency.
    const quietSettleBody = {
      hostInstance: 'hermes-ft-1',
      hermesInstallId: INSTALL,
      runCredential: quietRun!.runCredential,
      execution: {
        host: 'hermes',
        model: 'test/hermes-model',
        apiCalls: 2,
        tools: { attempted: ['read_file', 'mcp__psfn_lite__journal', 'send_message'], succeeded: ['read_file', 'mcp__psfn_lite__journal'], denied: ['send_message'] },
      },
      outcome: { kind: 'completed', reply: `Read fixture marker ${quietMarker} and saved a journal note.` },
    };
    const qSettled = await bridge(w, 'free-time/settle', operator, quietSettleBody);
    expect(qSettled.status).toBe(200);
    expect(qSettled.body).toEqual({ runId: quietRun!.runId, turnId: quietRun!.turnId, outcome: 'completed' });
    // Idempotent retry produces the exact same settlement.
    expect(await bridge(w, 'free-time/settle', operator, quietSettleBody)).toEqual(qSettled);
    // Heartbeat after settlement is refused with 410 run_ended.
    expect((await bridge(w, 'free-time/heartbeat', operator, { hostInstance: 'hermes-ft-1', hermesInstallId: INSTALL, runCredential: quietRun!.runCredential })).status).toBe(410);

    // Core's budget.maxTurns is 2, so turn 1 follows; respond `stopped` to finish the block cleanly.
    const quietTurn1 = await claimFreeTime(w, operator);
    expect(quietTurn1).toMatchObject({ trigger: 'quiet_hours', turnIndex: 1 });
    const qStop = await bridge(w, 'free-time/settle', operator, {
      hostInstance: 'hermes-ft-1',
      hermesInstallId: INSTALL,
      runCredential: quietTurn1!.runCredential,
      execution: { host: 'hermes', model: 'test/hermes-model', apiCalls: 1, tools: { attempted: [], succeeded: [], denied: [] } },
      outcome: { kind: 'stopped' },
    });
    expect(qStop.body).toMatchObject({ outcome: 'stopped' });
    await quietTick;

    // 2. Idle free time through the actual scheduler, hitting budget.maxTurns=2 (completed + completed_no_tools).
    advanceClockMinutes(5);
    const idleMarker = `IDLE-MARKER-${randomBytes(8).toString('hex')}`;
    const idleTick = triggerSchedulerTask(w, 'free-time:idle', advanceClockMs);
    const idleTurn0 = await claimFreeTime(w, operator);
    expect(idleTurn0).toMatchObject({ trigger: 'idle', turnIndex: 0, channelId: 'internal:free-time:private' });
    const iSettled0 = await bridge(w, 'free-time/settle', operator, {
      hostInstance: 'hermes-ft-1',
      hermesInstallId: INSTALL,
      runCredential: idleTurn0!.runCredential,
      execution: {
        host: 'hermes',
        model: 'test/hermes-model',
        apiCalls: 2,
        tools: { attempted: ['read_file'], succeeded: ['read_file'], denied: [] },
      },
      outcome: { kind: 'completed', reply: `Idle fixture marker: ${idleMarker}` },
    });
    expect(iSettled0.body).toEqual({ runId: idleTurn0!.runId, turnId: idleTurn0!.turnId, outcome: 'completed' });

    const idleTurn1 = await claimFreeTime(w, operator);
    expect(idleTurn1).toMatchObject({ trigger: 'idle', turnIndex: 1 });
    // Turn 1 uses no tools -> distinct `completed_no_tools` outcome.
    const iSettled1 = await bridge(w, 'free-time/settle', operator, {
      hostInstance: 'hermes-ft-1',
      hermesInstallId: INSTALL,
      runCredential: idleTurn1!.runCredential,
      execution: { host: 'hermes', model: 'test/hermes-model', apiCalls: 1, tools: { attempted: [], succeeded: [], denied: [] } },
      outcome: { kind: 'completed', reply: 'Done reflecting for now.' },
    });
    expect(iSettled1.body).toEqual({ runId: idleTurn1!.runId, turnId: idleTurn1!.turnId, outcome: 'completed_no_tools' });
    await idleTick;
    // Budget enforcement: maxTurns=2 means no 3rd turn was opened.
    expect(await claimFreeTime(w, operator, 'hermes-ft-1', 0)).toBeNull();

    // Private continuity: both markers are archived in their internal:free-time:* channels and never leaked in diagnostic reports.
    const quietMessages = w.runtime.companion.sessionManager.getRecentMessages(quietRun!.channelId, 50);
    const idleMessages = w.runtime.companion.sessionManager.getRecentMessages(idleTurn0!.channelId, 50);
    expect(quietMessages.some((m) => m.role === 'assistant' && m.content.includes(quietMarker))).toBe(true);
    expect(idleMessages.some((m) => m.role === 'assistant' && m.content.includes(idleMarker))).toBe(true);

    // In-core faux model NEVER ran a parent free-time turn.
    expect(w.model.calls.some((c) => c.lastUser.includes('[Free time]'))).toBe(false);

    // Sanitized reports carry host/model/trigger/tools/outcome and ZERO markers or private reply text.
    const reports = freeTimeReports(w);
    expect(reports.map((r) => [r.trigger, r.outcome])).toEqual([
      ['quiet_hours', 'completed'],
      ['quiet_hours', 'stopped'],
      ['idle', 'completed'],
      ['idle', 'completed_no_tools'],
    ]);
    const serializedReports = JSON.stringify(reports);
    expect(serializedReports).not.toContain(quietMarker);
    expect(serializedReports).not.toContain(idleMarker);
  }, RUNTIME_TIMEOUT_MS);

  it('starts no host when the chooser selects rest', async () => {
    const w = world();
    const operator = w.credentials['hermes-operator'];
    const beforeCount = freeTimeReports(w).length;
    chooserOption = 'rest';
    advanceClockMinutes(5);

    await triggerSchedulerTask(w, 'free-time:idle', advanceClockMs);
    expect(await claimFreeTime(w, operator, 'hermes-ft-1', 0)).toBeNull();
    expect(freeTimeReports(w).length).toBe(beforeCount);
    chooserOption = 'private_wander';
  }, RUNTIME_TIMEOUT_MS);

  it('fails closed on host_unavailable and timed_out with no silent fallback to base.stream', async () => {
    const w = world();
    const operator = w.credentials['hermes-operator'];
    chooserOption = 'private_wander';
    advanceClockMinutes(5);

    // 1. Unavailable host: nobody claims within claimTimeoutMs -> fails closed, zero in-core parent calls.
    const callsBefore = w.model.calls.filter((c) => c.lastUser.includes('[Free time]')).length;
    await triggerSchedulerTask(w, 'free-time:idle', advanceClockMs);
    expect(freeTimeReports(w).at(-1)?.outcome).toBe('host_unavailable');
    expect(w.model.calls.filter((c) => c.lastUser.includes('[Free time]')).length).toBe(callsBefore);

    // 2. Claimed host stalls past turnTimeoutMs while heartbeating -> fails closed as timed_out, credential invalidated (410).
    advanceClockMinutes(5);
    const stalledTick = triggerSchedulerTask(w, 'free-time:idle', advanceClockMs);
    const claimed = await claimFreeTime(w, operator);
    expect(claimed).not.toBeNull();
    const hb = setInterval(() => {
      void bridge(w, 'free-time/heartbeat', operator, { hostInstance: 'hermes-ft-1', hermesInstallId: INSTALL, runCredential: claimed!.runCredential });
    }, 400);
    try {
      await stalledTick;
    } finally {
      clearInterval(hb);
    }
    expect(freeTimeReports(w).at(-1)?.outcome).toBe('timed_out');
    expect((await bridge(w, 'free-time/heartbeat', operator, { hostInstance: 'hermes-ft-1', hermesInstallId: INSTALL, runCredential: claimed!.runCredential })).status).toBe(410);
    expect(w.model.calls.filter((c) => c.lastUser.includes('[Free time]')).length).toBe(callsBefore);
  }, RUNTIME_TIMEOUT_MS);

  it('preempts a running hosted free-time turn cleanly when a foreground turn arrives, with no leaked turn or wholesale transcript forwarding', async () => {
    const w = world();
    const operator = w.credentials['hermes-operator'];
    chooserOption = 'private_wander';
    advanceClockMinutes(5);

    const tick = triggerSchedulerTask(w, 'free-time:idle', advanceClockMs);
    const running = await claimFreeTime(w, operator);
    expect(running).not.toBeNull();

    // Foreground chat turn arrives while hosted free-time is open: must NOT fail with 503/409.
    const fgPrepared = await bridge(w, 'prepare', operator, {
      hostInstance: 'hermes-chat-1',
      hermesInstallId: INSTALL,
      idempotencyKey: 'fg-preempt-1',
      sessionId: 'chat-session-1',
      message: 'Hey, are you free to talk?',
    });
    expect(fgPrepared.status).toBe(200);
    expect(fgPrepared.body['kind']).toBe('prepared');

    // Private free-time transcript was NOT forwarded wholesale into the foreground chat context.
    const fgContext = JSON.stringify(fgPrepared.body['context']);
    expect(fgContext).not.toContain('QH-MARKER-');
    expect(fgContext).not.toContain('IDLE-MARKER-');

    // The preempted free-time host sees cancel_requested on its next heartbeat and settles cleanly.
    const hb = await bridge(w, 'free-time/heartbeat', operator, {
      hostInstance: 'hermes-ft-1',
      hermesInstallId: INSTALL,
      runCredential: running!.runCredential,
    });
    expect(hb.status).toBe(200);
    expect(hb.body).toEqual({ status: 'cancel_requested', reason: 'preempted' });

    const settledPreempt = await bridge(w, 'free-time/settle', operator, {
      hostInstance: 'hermes-ft-1',
      hermesInstallId: INSTALL,
      runCredential: running!.runCredential,
      execution: { host: 'hermes', model: 'test/hermes-model', apiCalls: 1, tools: { attempted: [], succeeded: [], denied: [] } },
      outcome: { kind: 'cancelled', reason: 'preempted' },
    });
    expect(settledPreempt.status).toBe(200);
    expect(settledPreempt.body).toMatchObject({ outcome: 'preempted' });

    // Foreground turn settles cleanly with zero leaked turns.
    const fgSettled = await bridge(w, 'settle', operator, {
      hostInstance: 'hermes-chat-1',
      turnId: fgPrepared.body['turnId'],
      outcome: { kind: 'completed', reply: 'Always here for you.' },
    });
    expect(fgSettled.status).toBe(200);
    expect(fgSettled.body).toMatchObject({ status: 'completed' });
    await tick;
    expect(freeTimeReports(w).at(-1)?.outcome).toBe('preempted');
  }, RUNTIME_TIMEOUT_MS);
});
