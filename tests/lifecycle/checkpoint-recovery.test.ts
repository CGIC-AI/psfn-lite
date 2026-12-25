/**
 * Unit tests for crash-orphaned turn recovery in `HostTurnBridge` and the
 * single-pass `createRecordedTurnCheckpointVerifier` batch verifier.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HostTurnBridge,
  type HostTurn,
  type HostTurnAgent,
  type HostTurnContext,
  type HostTurnEnd,
  type HostTurnRelay,
  type OpenOutcome,
} from '../../packages/lifecycle/src/index.ts';
import type { SubstrateMessage, TurnRecord } from '../../packages/lifecycle/src/companion.ts';
import {
  createRecordedTurnCheckpointVerifier,
  sanitizeTurnRecordChannelId,
} from '../../apps/standalone/src/turn-checkpoint.ts';

const INSTALL = '5e1f0c2d9a8b47e6b3c4d5e6f7a8b9c0';
const EMPTY_CONTEXT: HostTurnContext = { systemPrompt: 'sys', messages: [], tools: [], toolChoice: null };

function stubTurn(turnId: string, requestId: string, channelId: string, owner: string): HostTurn {
  let resolveEnd!: (end: HostTurnEnd) => void;
  const done = new Promise<HostTurnEnd>((resolve) => {
    resolveEnd = resolve;
  });
  let ended = false;
  return {
    requestId,
    turnId,
    channelId,
    owner,
    openedAt: Date.now(),
    context: EMPTY_CONTEXT,
    toolCallCount: 0,
    get isEnded() {
      return ended;
    },
    get wasInterrupted() {
      return false;
    },
    end: () => done,
    complete: (reply: string) => {
      ended = true;
      const end: HostTurnEnd = {
        kind: 'response',
        response: { content: reply, channelId, timestamp: new Date() } as never,
      };
      resolveEnd(end);
      return Promise.resolve(end);
    },
    fail: (code: string) => {
      ended = true;
      const end: HostTurnEnd = { kind: 'error', error: new Error(code) };
      resolveEnd(end);
      return Promise.resolve(end);
    },
    interrupt: () => Promise.resolve({ kind: 'error', error: new Error('interrupted') }),
    toolChoice: () => Promise.resolve(null),
    callTool: () => Promise.resolve({ kind: 'result', text: '', isError: false }),
    accept: () => undefined,
    markEnded: () => undefined,
    get endedWith() {
      return null;
    },
  } as unknown as HostTurn;
}

describe('HostTurnBridge crash-orphan recovery and batch checkpoint', () => {
  it('re-opens a crash-orphaned turn under its original turnId when the user entry exists without a TurnRecord, then replays once recorded', async () => {
    const openTurns = new Map<string, HostTurn>();
    const recordedTurns = new Set<string>();
    const sourceEntryTurnIds = new Map<string, string>();
    const begunMessages: SubstrateMessage[] = [];

    const relay = {
      get: (requestId: string) => openTurns.get(requestId),
      open: () => [...openTurns.values()],
      hasRecorded: (channelId: string, requestId: string) => sourceEntryTurnIds.has(`${channelId}\0${requestId}`),
      begin: (message: SubstrateMessage, owner: string): Promise<OpenOutcome> => {
        begunMessages.push(message);
        const turnId = message.routing?.turnId ?? 'unexpected';
        sourceEntryTurnIds.set(`${message.channelId}\0${message.id}`, turnId);
        const turn = stubTurn(turnId, message.id, message.channelId, owner);
        openTurns.set(message.id, turn);
        void turn.end().then(() => {
          openTurns.delete(message.id);
          recordedTurns.add(turnId);
        });
        return Promise.resolve({ kind: 'open', turn });
      },
    } as unknown as HostTurnRelay;

    const agent = {
      handleMessage: vi.fn(),
      abort: vi.fn(),
      hasRecordedSourceMessage: vi.fn(),
    } as unknown as HostTurnAgent;

    const bridge = new HostTurnBridge({
      relay,
      agent,
      companionId: 'comp-1',
      hermesInstallId: INSTALL,
      contactOf: () => ({ contactId: 'contact-1', displayName: 'Operator' }),
      findRecordedTurn: (_channelId, turnId) => Promise.resolve(recordedTurns.has(turnId) ? ({ turnId } as TurnRecord) : null),
      findRecordedSourceTurnId: (channelId, requestId) => sourceEntryTurnIds.get(`${channelId}\0${requestId}`) ?? null,
      maxOpenMs: 60_000,
    });

    const input = { hostInstance: 'h1', hermesInstallId: INSTALL, idempotencyKey: 'key-1', sessionId: 's-1', message: 'hello' };
    const first = await bridge.prepare('op', input);
    expect(first.ok).toBe(true);
    if (!first.ok || first.value.kind !== 'prepared') throw new Error('expected prepared');
    const originalTurnId = first.value.turnId;
    expect(first.value.resumed).toBe(false);

    // Simulate a Lite restart while the turn is open: in-memory relay is wiped,
    // user entry stays in the session journal, no TurnRecord was written yet.
    openTurns.clear();

    const lostSettle = await bridge.settle('op', { hostInstance: 'h1', turnId: originalTurnId, outcome: { kind: 'completed', reply: 'done' } });
    expect(lostSettle.ok).toBe(false);
    if (lostSettle.ok) throw new Error('expected not_found');
    expect(lostSettle.error.kind).toBe('not_found');

    // Re-preparing with the same key must resume the crash-orphaned turn under originalTurnId (not return replayed).
    const recovered = await bridge.prepare('op', input);
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) throw new Error('expected recovered prepare');
    expect(recovered.value).toMatchObject({ kind: 'prepared', turnId: originalTurnId, resumed: true });
    expect(begunMessages.at(-1)?.routing?.turnId).toBe(originalTurnId);

    const settled = await bridge.settle('op', { hostInstance: 'h1', turnId: originalTurnId, outcome: { kind: 'completed', reply: 'done' } });
    expect(settled.ok).toBe(true);

    const check = await bridge.checkpoint('op', INSTALL, 's-1', [originalTurnId]);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.value).toEqual({ settled: [originalTurnId], open: [] });

    // Once the TurnRecord exists, a repeated prepare returns replayed.
    const replayed = await bridge.prepare('op', input);
    expect(replayed.ok).toBe(true);
    if (replayed.ok) expect(replayed.value).toEqual({ kind: 'replayed' });
  });

  it('uses batch findRecordedTurns once per checkpoint and fails closed on missing turns', async () => {
    const relay = { get: () => undefined, open: () => [], hasRecorded: () => false } as unknown as HostTurnRelay;
    const findRecordedTurn = vi.fn(() => Promise.resolve(null));
    const findRecordedTurns = vi.fn((_channelId: string, turnIds: readonly string[]) =>
      Promise.resolve(new Set(turnIds.filter((id) => id !== 'missing'))),
    );
    const bridge = new HostTurnBridge({
      relay,
      agent: {} as HostTurnAgent,
      companionId: 'comp-1',
      hermesInstallId: INSTALL,
      contactOf: () => ({ contactId: 'c1', displayName: 'Op' }),
      findRecordedTurn,
      findRecordedTurns,
      maxOpenMs: 60_000,
    });

    const okResult = await bridge.checkpoint('op', INSTALL, 's-1', ['t-1', 't-2', 't-3']);
    expect(okResult.ok).toBe(true);
    if (okResult.ok) expect(okResult.value).toEqual({ settled: ['t-1', 't-2', 't-3'], open: [] });
    expect(findRecordedTurns).toHaveBeenCalledTimes(1);
    expect(findRecordedTurn).not.toHaveBeenCalled();

    const missingResult = await bridge.checkpoint('op', INSTALL, 's-1', ['t-1', 'missing']);
    expect(missingResult.ok).toBe(false);
    if (!missingResult.ok) expect(missingResult.error.kind).toBe('not_found');
  });
});

describe('createRecordedTurnCheckpointVerifier', () => {
  const dirs: string[] = [];
  const makeDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'psfn-lite-checkpoint-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const channelId = 'api:hermes:abc123';
  const line = (turnId: string, ch = channelId, extra = ''): string =>
    `{"schemaVersion":1,"turnId":"${turnId}","requestId":"host:1","channelId":"${ch}","sessionId":"${ch}","status":"completed"${extra}}`;

  it('verifies turns across active and rotated segments in one pass without individual fallback', async () => {
    const dir = makeDir();
    const sanitized = sanitizeTurnRecordChannelId(channelId);
    writeFileSync(join(dir, `${sanitized}.00001.jsonl`), `${line('t-1')}\n${line('t-other')}\n`);
    writeFileSync(join(dir, `${sanitized}.jsonl`), `${line('t-2')}\n${line('t-3')}\n`);

    const fallback = vi.fn(() => Promise.resolve(null));
    const hasOwnerSession = vi.fn(() => true);
    const verify = createRecordedTurnCheckpointVerifier({
      turnRecordsDir: dir,
      findUniqueSourceRecordedTurn: fallback,
      isJournalTurnTombstoned: () => false,
      hasOwnerSession,
    });

    const found = await verify(channelId, ['t-1', 't-2', 't-3', 't-missing']);
    expect([...found].sort()).toEqual(['t-1', 't-2', 't-3']);
    expect(fallback).not.toHaveBeenCalled();
    expect(hasOwnerSession).toHaveBeenCalledTimes(1);
  });

  it('delegates duplicates, tombstones, missing owners, and unexpected line shapes to findUniqueSourceRecordedTurn', async () => {
    const dir = makeDir();
    const sanitized = sanitizeTurnRecordChannelId(channelId);
    writeFileSync(join(dir, `${sanitized}.00001.jsonl`), `${line('t-dup')}\n${line('t-tomb')}\n`);
    writeFileSync(join(dir, `${sanitized}.jsonl`), `${line('t-dup')}\n${line('t-ok')}\n${line('t-no-owner')}\n`);

    const fallback = vi.fn((_ch: string, turnId: string) => {
      if (turnId === 't-dup') return Promise.reject(new Error('duplicated'));
      if (turnId === 't-tomb') return Promise.reject(new Error('tombstoned'));
      return Promise.resolve(null);
    });
    const verify = createRecordedTurnCheckpointVerifier({
      turnRecordsDir: dir,
      findUniqueSourceRecordedTurn: fallback,
      isJournalTurnTombstoned: (_ch, turnId) => turnId === 't-tomb',
      hasOwnerSession: (sessionId) => sessionId === channelId,
    });

    await expect(verify(channelId, ['t-ok', 't-dup'])).rejects.toThrow('duplicated');
    await expect(verify(channelId, ['t-ok', 't-tomb'])).rejects.toThrow('tombstoned');

    // Unexpected key ordering forces full fallback so no duplicate can slip past prefix matching.
    writeFileSync(join(dir, `${sanitized}.jsonl`), `{"channelId":"${channelId}","turnId":"t-reordered"}\n`);
    const reorderedFallback = vi.fn((_ch: string, turnId: string) => Promise.resolve({ turnId } as TurnRecord));
    const verifyReordered = createRecordedTurnCheckpointVerifier({
      turnRecordsDir: dir,
      findUniqueSourceRecordedTurn: reorderedFallback,
      isJournalTurnTombstoned: () => false,
      hasOwnerSession: () => true,
    });
    const result = await verifyReordered(channelId, ['t-reordered']);
    expect([...result]).toEqual(['t-reordered']);
    expect(reorderedFallback).toHaveBeenCalledWith(channelId, 't-reordered');
  });
});
