/**
 * The Pi model and embedding adapters a host hands the companion core: the
 * catalog model runtime (no ambient credentials), the core's provider
 * runtime and registry entry over it, and the core's embedding provider over
 * a host-supplied embedding port.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import {
  companionEmbeddingProviderOf,
  companionModelRegistryEntryOf,
  companionProviderRuntimeOf,
  createCatalogModelRuntime,
  ok,
  unavailable,
} from '../../packages/pi/src/index.ts';
import { fauxModel } from '../support/faux-model.ts';

describe('catalog model credentials', () => {
  const saved = { ANTHROPIC_API_KEY: process.env['ANTHROPIC_API_KEY'], ANTHROPIC_OAUTH_TOKEN: process.env['ANTHROPIC_OAUTH_TOKEN'] };
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const runtimeFor = (apiKey: string | null) => {
    const modelId = builtinProviders().find((p) => p.id === 'anthropic')?.getModels()[0]?.id ?? '';
    const runtime = createCatalogModelRuntime({ provider: 'anthropic', modelId, apiKey, maxOutputTokens: 16 });
    if (!runtime.ok) throw new Error(JSON.stringify(runtime.error));
    return runtime.value;
  };

  it('never picks up a credential the config did not name, from the environment or from files', async () => {
    process.env['ANTHROPIC_API_KEY'] = 'ambient-not-in-config';
    process.env['ANTHROPIC_OAUTH_TOKEN'] = 'ambient-token-not-in-config';
    const runtime = runtimeFor(null);
    expect(await runtime.models.getAuth(runtime.model)).toBeUndefined();
    // A request without a key fails closed instead of authenticating with the ambient one.
    const reply = await runtime.models.completeSimple(runtime.model, { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }, { maxTokens: 16 });
    expect(reply.stopReason).toBe('error');
    expect(reply.errorMessage).toContain('Provider is not configured: anthropic');
    expect(JSON.stringify(reply)).not.toContain('ambient');
  });

  it('authenticates with the explicit key only', async () => {
    process.env['ANTHROPIC_API_KEY'] = 'ambient-not-in-config';
    const runtime = runtimeFor('configured-key');
    const auth = await runtime.models.getAuth(runtime.model, { apiKey: 'configured-key' });
    expect(JSON.stringify(auth)).toContain('configured-key');
    expect(JSON.stringify(auth)).not.toContain('ambient');
  });
});

describe('the companion core provider seam', () => {
  it('accepts the Z.AI GLM-5.3 Flash catalog entry for background work', () => {
    const runtime = createCatalogModelRuntime({ provider: 'zai', modelId: 'glm-5.3-flash', apiKey: null, maxOutputTokens: 256 });
    if (!runtime.ok) throw new Error(JSON.stringify(runtime.error));
    const entry = companionModelRegistryEntryOf(runtime.value);
    expect(entry.identity).toMatchObject({ provider: 'zai', model: 'glm-5.3-flash' });
    expect(entry.purposes).toContainEqual(expect.objectContaining({ purpose: 'background' }));
  });

  it('accepts the Z.AI GLM-5.4 catalog entry for inner-system and background work', () => {
    const runtime = createCatalogModelRuntime({ provider: 'zai', modelId: 'glm-5.4', apiKey: null, maxOutputTokens: 256 });
    if (!runtime.ok) throw new Error(JSON.stringify(runtime.error));
    const entry = companionModelRegistryEntryOf(runtime.value);
    expect(entry.identity).toMatchObject({ provider: 'zai', model: 'glm-5.4' });
    expect(entry.purposes).toContainEqual(expect.objectContaining({ purpose: 'background' }));
  });

  it('caps every request at the host output ceiling and answers only its own provider key', async () => {
    const { runtime, calls } = fauxModel(() => 'hello');
    const provider = companionProviderRuntimeOf({ ...runtime, apiKey: 'host-key' });
    const reply = await provider.complete(runtime.model, { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }, { maxTokens: 999_999 });
    expect(reply.content).toEqual([{ type: 'text', text: 'hello' }]);
    expect(calls).toHaveLength(1);
    expect(provider.getProviders()).toEqual([runtime.model.provider]);
    expect(provider.resolveProviderApiKey(runtime.model.provider)).toBe('host-key');
    expect(provider.resolveProviderApiKey('anthropic')).toBeUndefined();
    expect(companionProviderRuntimeOf(runtime).resolveProviderApiKey(runtime.model.provider)).toBeUndefined();
  });

  it('routes every single-model purpose to the host model in one registry entry', () => {
    const { runtime } = fauxModel(() => null);
    const entry = companionModelRegistryEntryOf(runtime);
    expect(entry).toMatchObject({ id: 'host-model', rank: 1, identity: { provider: runtime.model.provider, model: runtime.model.id } });
    expect(entry.purposes.map((p) => p.purpose)).toEqual(['chat', 'background', 'memory', 'extraction', 'summary', 'reasoning', 'longContext']);
    expect(entry.capabilities).toEqual({ maxOutputTokens: 1024, contextWindow: runtime.model.contextWindow, supportsVision: runtime.model.input.includes('image') });
  });

  it('gives the core an embedding provider that throws on an unavailable port and on wrong dimensions', async () => {
    const refusing = companionEmbeddingProviderOf({ embed: () => Promise.resolve(unavailable('embeddings', 'the host has no vectors')) }, { model: 'm', dimensions: 3 });
    expect(refusing).toMatchObject({ kind: 'api', model: 'm', dims: 3 });
    await expect(refusing.embed('x')).rejects.toThrow('Embedding provider unavailable: the host has no vectors');
    const fixed = companionEmbeddingProviderOf({ embed: (texts) => Promise.resolve(ok(texts.map(() => [1, 2, 3]))) }, { model: 'm', dimensions: 3 });
    expect(Array.from(await fixed.embed('x'))).toEqual([1, 2, 3]);
    const wrong = companionEmbeddingProviderOf({ embed: (texts) => Promise.resolve(ok(texts.map(() => [1, 2]))) }, { model: 'm', dimensions: 3 });
    await expect(wrong.embedBatch(['x'])).rejects.toThrow('Embedding 0 has 2 dimensions, expected 3');
  });
});
