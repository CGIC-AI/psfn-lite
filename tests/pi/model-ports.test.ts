/**
 * The Pi model and embedding adapters a host hands the companion core: the
 * catalog model runtime (no ambient credentials), the core's provider
 * runtime and registry entry over it, and the core's embedding provider over
 * a host-supplied embedding port.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import {
  adaptZaiContext,
  companionEmbeddingProviderOf,
  companionModelRegistryEntryOf,
  companionProviderRuntimeOf,
  createCatalogModelRuntime,
  isZaiModel,
  ok,
  prepareZaiModel,
  unavailable,
} from '../../packages/pi/src/index.ts';
import type { AssistantMessage, Context, Model } from '@earendil-works/pi-ai';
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

describe('Z.AI / GLM Coding wire-contract adapter (psfn-lite-bls)', () => {
  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  const zaiRuntime = (modelId: 'glm-5.4' | 'glm-5.3-flash' = 'glm-5.4') => {
    const runtime = createCatalogModelRuntime({ provider: 'zai', modelId, apiKey: 'test-zai-key', maxOutputTokens: 256 });
    if (!runtime.ok) throw new Error(JSON.stringify(runtime.error));
    return runtime.value;
  };

  it('sets requiresNonNullAssistantContent on Z.AI catalog models while preserving Z.AI tool-calling compat flags', () => {
    const runtime = zaiRuntime('glm-5.4');
    expect(isZaiModel(runtime.model)).toBe(true);
    const model = runtime.model as Model<'openai-completions'>;
    expect(model.compat).toMatchObject({
      requiresNonNullAssistantContent: true,
      thinkingFormat: 'zai',
      zaiToolStream: true,
      supportsStrictMode: true,
      maxTokensField: 'max_tokens',
      supportsStore: false,
    });
    const provider = companionProviderRuntimeOf(runtime);
    const catalogEntry = provider.getModels('zai').find((m) => m.id === 'glm-5.4') as Model<'openai-completions'> | undefined;
    expect(catalogEntry?.compat?.requiresNonNullAssistantContent).toBe(true);

    const anthropic = createCatalogModelRuntime({
      provider: 'anthropic',
      modelId: builtinProviders().find((p) => p.id === 'anthropic')?.getModels()[0]?.id ?? '',
      apiKey: null,
      maxOutputTokens: 16,
    });
    if (!anthropic.ok) throw new Error(JSON.stringify(anthropic.error));
    expect(isZaiModel(anthropic.value.model)).toBe(false);
    expect(prepareZaiModel(anthropic.value.model)).toBe(anthropic.value.model);
  });

  it('emits a valid Z.AI Step-2 tool-loop wire payload: promotes [System note] to user, sends content:"", and replays reasoning_content', async () => {
    const runtime = zaiRuntime('glm-5.4');
    const provider = companionProviderRuntimeOf(runtime);
    let capturedBody: Record<string, unknown> | undefined;
    const captureFetch: typeof globalThis.fetch = (_input, init) => {
      if (typeof init?.body === 'string') {
        capturedBody = JSON.parse(init.body) as Record<string, unknown>;
      }
      const sse = [
        'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"glm-5.4","choices":[{"index":0,"delta":{"role":"assistant","content":"Done."},"finish_reason":null}]}',
        '',
        'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"glm-5.4","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
        '',
        'data: [DONE]',
        '',
      ].join('\n');
      return Promise.resolve(new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    };

    const priorAssistant: AssistantMessage = {
      role: 'assistant',
      api: 'openai-completions',
      provider: 'zai',
      model: 'glm-5.4',
      content: [{ type: 'text', text: 'Held from earlier window.' }],
      usage: zeroUsage,
      stopReason: 'stop',
      timestamp: 100,
    };
    const systemNoteTrigger: AssistantMessage & { messageClass: string } = {
      role: 'assistant',
      api: '',
      provider: '',
      model: '',
      content: [{ type: 'text', text: '[System note] [SYSTEM: Free Time] Explore something.' }],
      usage: zeroUsage,
      stopReason: 'stop',
      timestamp: 200,
      messageClass: 'systemNote',
    };
    const step1ToolCall: AssistantMessage = {
      role: 'assistant',
      api: 'openai-completions',
      provider: 'zai',
      model: 'glm-5.4',
      // Core stream bridge strips thinkingSignature; the adapter must restore it for same-model Z.AI replay.
      content: [
        { type: 'thinking', thinking: 'Let me search memory tools first.' },
        { type: 'toolCall', id: 'call_abc123', name: 'tool_search', arguments: { query: 'memory' } },
      ],
      usage: zeroUsage,
      stopReason: 'toolUse',
      timestamp: 300,
    };

    const reply = await provider.complete(
      runtime.model,
      {
        systemPrompt: 'You are a test companion.',
        messages: [
          priorAssistant,
          systemNoteTrigger,
          step1ToolCall,
          {
            role: 'toolResult',
            toolCallId: 'call_abc123',
            toolName: 'tool_search',
            content: [{ type: 'text', text: '{"tools":["memory"]}' }],
            isError: false,
            timestamp: 400,
          },
        ],
        tools: [
          {
            name: 'tool_search',
            description: 'Search tools',
            parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
          },
        ],
      },
      { reasoning: 'high', fetch: captureFetch },
    );

    expect(reply.stopReason).toBe('stop');
    expect(capturedBody).toBeDefined();
    expect(capturedBody?.['tool_stream']).toBe(true);
    expect(capturedBody?.['thinking']).toEqual({ type: 'enabled', clear_thinking: false });
    const wireMessages = capturedBody?.['messages'] as Record<string, unknown>[];
    expect(wireMessages.map((m) => m['role'])).toEqual(['system', 'assistant', 'user', 'assistant', 'tool']);
    expect(wireMessages[2]?.['content']).toBe('[System note] [SYSTEM: Free Time] Explore something.');
    expect(wireMessages[3]?.['content']).toBe('');
    expect(wireMessages[3]?.['reasoning_content']).toBe('Let me search memory tools first.');
    expect(wireMessages[3]?.['tool_calls']).toEqual([
      { id: 'call_abc123', type: 'function', function: { name: 'tool_search', arguments: '{"query":"memory"}' } },
    ]);
    expect(wireMessages[4]).toMatchObject({ role: 'tool', tool_call_id: 'call_abc123', content: '{"tools":["memory"]}' });
  });

  it('falls back to a neutral continuation user message after leading system messages when no user or system-note trigger exists', () => {
    const runtime = zaiRuntime('glm-5.4');
    const context: Context = {
      systemPrompt: 'System only',
      messages: [
        {
          role: 'assistant',
          api: 'openai-completions',
          provider: 'zai',
          model: 'glm-5.4',
          content: [{ type: 'toolCall', id: 'call_1', name: 'echo', arguments: {} }],
          usage: zeroUsage,
          stopReason: 'toolUse',
          timestamp: 500,
        },
        {
          role: 'toolResult',
          toolCallId: 'call_1',
          toolName: 'echo',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          timestamp: 501,
        },
      ],
    };
    const adapted = adaptZaiContext(runtime.model, context);
    expect(adapted.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'toolResult']);
    expect(adapted.messages[0]).toMatchObject({ role: 'user', content: 'Continue.' });
  });

  it('preserves existing user turns untouched and does not leak cross-model thinking signatures', () => {
    const runtime = zaiRuntime('glm-5.4');
    const otherModelThinking: AssistantMessage = {
      role: 'assistant',
      api: 'openai-completions',
      provider: 'zai',
      model: 'glm-5.3-flash',
      content: [
        { type: 'thinking', thinking: 'Old model reasoning.' },
        { type: 'text', text: 'Earlier answer.' },
      ],
      usage: zeroUsage,
      stopReason: 'stop',
      timestamp: 10,
    };
    const context: Context = {
      messages: [
        { role: 'user', content: 'Hi', timestamp: 1 },
        otherModelThinking,
      ],
    };
    const adapted = adaptZaiContext(runtime.model, context);
    expect(adapted).toBe(context);
    const thinking = (adapted.messages[1] as AssistantMessage).content[0];
    expect(thinking?.type === 'thinking' ? thinking.thinkingSignature : undefined).toBeUndefined();
  });
});
