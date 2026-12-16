/**
 * Standalone regression test: without `lifecycle.freeTime` (the default),
 * Lite's scheduler still runs parent free-time turns in-core on `base.stream`
 * and does not mount the hosted free-time bridge routes.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Script } from '../support/faux-model.ts';
import { RUNTIME_TIMEOUT_MS } from '../support/lite-world.ts';
import { dockerTestsOptedOut } from '../support/postgres-harness.ts';
import { INSTALL, bridge, useBridgeWorld } from './bridge-world.ts';

const IN_CORE_REPLY = 'In-core standalone free-time reflection.';

const standaloneScript: Script = (call) => {
  if (call.lastUser.includes('[Free time]')) return IN_CORE_REPLY;
  if (call.lastUser.includes('[Free time — still yours]')) return 'silent';
  return null;
};

async function enableIdleFreeTime(dataDir: string): Promise<void> {
  const path = join(dataDir, 'scheduler.json');
  const doc = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  doc['freeTime'] = {
    enabled: true,
    minBlockIntervalMinutes: 1,
    maxBlocksPerDay: 5,
    seedText: 'Standalone free time.',
    quietHours: { enabled: false, checkIntervalMs: 3_600_000 },
    idle: { enabled: true, checkIntervalMs: 3_600_000, minIdleMinutes: 1 },
    budget: { maxTurns: 2, maxChargeUnits: 8 },
    returnNote: { summaryMaxTokens: 160 },
  };
  await writeFile(path, `${JSON.stringify(doc, null, 2)}\n`);
}

describe.skipIf(dockerTestsOptedOut('standalone free-time regression'))('standalone default free-time regression', () => {
  const world = useBridgeWorld(standaloneScript, {
    freeTime: null,
    editDataDir: enableIdleFreeTime,
  });

  it('keeps free time running in-core on base.stream when lifecycle.freeTime is null', async () => {
    const w = world();
    const operator = w.credentials['hermes-operator'];

    // Hosted free-time routes are not mounted when lifecycle.freeTime is null.
    const claim = await bridge(w, 'free-time/claim', operator, {
      hostInstance: 'hermes-1',
      hermesInstallId: INSTALL,
      maxIterations: 20,
      waitMs: 0,
    });
    expect(claim.status).toBe(404);

    // Triggering the real scheduler runs free time through the in-core model unchanged.
    w.runtime.companion.scheduler.updateTask('free-time:idle', { state: 'idle', intervalMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    await w.runtime.companion.scheduler.tick();

    expect(w.model.calls.some((call) => call.lastUser.includes('[Free time]'))).toBe(true);
    const messages = w.runtime.companion.sessionManager.getRecentMessages('internal:free-time:wandering', 20);
    expect(messages.some((m) => m.role === 'assistant' && m.content.includes(IN_CORE_REPLY))).toBe(true);
    expect(w.runtime.freeTimeReports()).toEqual([]);
  }, RUNTIME_TIMEOUT_MS);
});
