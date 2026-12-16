/**
 * Real PSFN Lite host fixture for end-to-end hosted free-time tests from the
 * Hermes plugin (`integrations/hermes/tests/test_e2e_free_time.py`).
 *
 * Starts a real `createLiteRuntime` over a throwaway PostgreSQL container with
 * `lifecycle.freeTime` enabled, MCP + lifecycle bridge mounted on loopback,
 * and `scheduler.json` configured for both `free-time:quiet-hours` and
 * `free-time:idle` (plus `freeTimeChooser.enabled: true`).
 *
 * Protocol:
 * - Prints one ready JSON line on stdout: `{mcpUrl, lifecycleUrl, controlUrl, credentials, hermesInstallId}`.
 * - Serves loopback control requests on `controlUrl` so the Python e2e suite
 *   can trigger the ACTUAL companion scheduler (`free-time:idle` and
 *   `free-time:quiet-hours`), toggle the chooser between `private_wander` and
 *   `rest`, and inspect `freeTimeReports`, private session messages, and
 *   in-core model call counts.
 * - Exits cleanly and removes its Postgres container and temp dirs when stdin closes.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiteRuntime, parseLiteConfig, runCli, type LiteDiagnostic, type LiteRuntime } from '../../../apps/standalone/src/index.ts';
import { deterministicEmbeddings } from '../../support/embeddings.ts';
import { fauxModel } from '../../support/faux-model.ts';
import {
  DATABASE_URL_ENV,
  HERMES_TEST_INSTALL_ID,
  SESSION_KEYS_ENV,
  liteConfigDocument,
  newCredential,
  newSessionKeys,
  provisionDatabase,
  writeCharacterCard,
} from '../../support/lite-install.ts';
import { startPostgresHarness } from '../../support/postgres-harness.ts';

const protocol = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

const CREDENTIAL_ENV = 'LITE_E2E_FT_OPERATOR_TOKEN';

async function configureScheduler(dataDir: string): Promise<void> {
  const path = join(dataDir, 'scheduler.json');
  const doc = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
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
    seedText: 'Explore your workspace and notes during free time.',
    quietHours: { enabled: true, checkIntervalMs: 3_600_000 },
    idle: { enabled: true, checkIntervalMs: 3_600_000, minIdleMinutes: 1 },
    budget: { maxTurns: 1, maxChargeUnits: 8 },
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

async function main(): Promise<void> {
  // Monotonic clock offset so the test can advance past minBlockIntervalMinutes between scheduler blocks.
  const realDateNow = Date.now.bind(Date);
  let clockOffsetMs = 0;
  Date.now = () => realDateNow() + clockOffsetMs;

  const harness = await startPostgresHarness();
  const root = await mkdtemp(join(tmpdir(), 'lite-hermes-ft-e2e-'));
  const dataDir = join(root, 'data');
  try {
    const databaseUrl = await provisionDatabase(await harness.createDatabase());
    const credential = newCredential();
    const sessionKeys = newSessionKeys();
    const document = liteConfigDocument(dataDir, crypto.randomUUID());
    document.mcp = {
      host: '127.0.0.1',
      port: 0,
      allowedHosts: null,
      bindings: [{ principal: 'hermes-operator', credential: { env: CREDENTIAL_ENV }, contact: 'operator' }],
    };
    document.lifecycle = {
      host: '127.0.0.1',
      port: 0,
      allowedHosts: null,
      hostTurnTimeoutMs: 30_000,
      hermesInstallId: HERMES_TEST_INSTALL_ID,
      automata: null,
      freeTime: {
        claimTimeoutMs: 2_500,
        turnTimeoutMs: 30_000,
        leaseMs: 10_000,
        maxIterations: 15,
      },
    };
    await mkdir(dataDir, { recursive: true });
    const configPath = join(root, 'lite.json');
    await writeFile(configPath, JSON.stringify(document, null, 2));
    await writeCharacterCard(document.characterCardPath);
    const env: Record<string, string> = {
      [DATABASE_URL_ENV]: databaseUrl,
      [SESSION_KEYS_ENV]: sessionKeys,
      [CREDENTIAL_ENV]: credential,
    };
    let initStderr = '';
    const initCode = await runCli(['init', '--config', configPath], {
      stdout: () => undefined,
      stderr: (t) => {
        initStderr += t;
      },
      env,
      readFile: (p) => readFile(p, 'utf8'),
      lines: async function* () {},
      onInterrupt: () => () => undefined,
    });
    if (initCode !== 0) throw new Error(`init failed: ${initStderr}`);
    await configureScheduler(dataDir);

    let chooserOption: 'private_wander' | 'rest' = 'private_wander';
    const model = fauxModel((call) => {
      if (call.systemPrompt.includes('[Free-time choice]')) {
        return JSON.stringify({ optionId: chooserOption, reason: chooserOption === 'rest' ? 'resting' : 'exploring' });
      }
      return 'Private free-time summary.';
    }, { api: 'openai-completions' });

    const parsed = parseLiteConfig(document);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
    const diagnostics: LiteDiagnostic[] = [];
    const started = await createLiteRuntime({
      config: parsed.value,
      secrets: { databaseUrl, modelApiKey: null },
      env,
      onDiagnostic: (d) => diagnostics.push(d),
      overrides: {
        model: model.runtime,
        embeddings: deterministicEmbeddings,
        textEmotionClassifier: { preload: () => Promise.resolve(), classify: () => Promise.resolve([{ label: 'neutral', score: 1 }]) },
      },
    });
    if (!started.ok) throw new Error(JSON.stringify(started.error));
    const runtime: LiteRuntime = started.value;
    const { mcpUrl, lifecycleUrl } = runtime.transports;
    if (mcpUrl === null || lifecycleUrl === null) throw new Error('transports not mounted');

    const control = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
        const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
        try {
          if (req.url === '/chooser') {
            chooserOption = body['option'] === 'rest' ? 'rest' : 'private_wander';
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ option: chooserOption }));
            return;
          }
          if (req.url === '/trigger') {
            const taskId = body['taskId'] === 'free-time:quiet-hours' ? 'free-time:quiet-hours' : 'free-time:idle';
            const other = taskId === 'free-time:idle' ? 'free-time:quiet-hours' : 'free-time:idle';
            if (body['advanceMinutes'] !== undefined) {
              clockOffsetMs += Number(body['advanceMinutes']) * 60_000;
            }
            runtime.companion.scheduler.updateTask(other, { state: 'paused' });
            runtime.companion.scheduler.updateTask(taskId, { state: 'idle', intervalMs: 1 });
            clockOffsetMs += 10;
            try {
              await runtime.companion.scheduler.tick();
            } finally {
              runtime.companion.scheduler.updateTask(taskId, { intervalMs: 3_600_000 });
              runtime.companion.scheduler.updateTask(other, { state: 'idle', intervalMs: 3_600_000 });
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
          }
          if (req.url === '/state') {
            const reports = runtime.freeTimeReports();
            const channels = ['internal:free-time:private', 'internal:free-time:wandering'];
            const messages: Record<string, unknown[]> = {};
            for (const ch of channels) {
              messages[ch] = runtime.companion.sessionManager.getRecentMessages(ch, 50).map((m) => ({ role: m.role, content: m.content }));
            }
            const inCoreParentFreeTimeCalls = model.calls.filter((c) => c.lastUser.includes('[Free time]')).length;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ reports, messages, inCoreParentFreeTimeCalls }));
            return;
          }
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      })();
    });
    await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve));
    const controlUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}`;

    try {
      protocol(`${JSON.stringify({
        mcpUrl,
        lifecycleUrl,
        controlUrl,
        credentials: { 'hermes-operator': credential },
        hermesInstallId: HERMES_TEST_INSTALL_ID,
      })}\n`);
      process.stdin.resume();
      await new Promise<void>((resolve) => process.stdin.once('end', resolve));
    } finally {
      await new Promise<void>((resolve) => control.close(() => resolve()));
      await runtime.close();
    }
  } finally {
    harness.stop();
    await rm(root, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`lite-free-time-host failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exit(1);
  },
);
