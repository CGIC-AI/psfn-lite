/**
 * Z.AI / GLM wire-contract adapter for the Coding Plan OpenAI-compatible
 * endpoint (`api.z.ai/api/coding/paas/v4`, `open.bigmodel.cn`) — bead
 * psfn-lite-bls.
 *
 * Z.AI's GLM-5.x Coding endpoint enforces three rules that the companion core's
 * internal/scheduled tool loops violate when passed straight through pi-ai:
 *
 * 1. At least one non-empty `role: "user"` message must appear in `messages[]`,
 *    or Z.AI rejects the request with HTTP 400 code 1214 ("The messages
 *    parameter is illegal"). On internal turns (free time, reflection,
 *    sleeptime, scheduled prompts), the core renders the `[System note]`
 *    trigger as `role: "user"` only when it is the trailing message (Step 1);
 *    after a tool call and tool result are appended (Step 2+), the trigger
 *    reverts to `role: "assistant"`, leaving zero user messages. Promoting
 *    that `[System note]` trigger back to `role: "user"` in-place restores
 *    Step-1 prefix parity (preserving Z.AI's prompt cache and leaving tool
 *    results at the tail); when no trigger note exists, a neutral continuation
 *    user turn is inserted after any leading system messages.
 * 2. Tool-call-only assistant messages should serialize `content: ""` rather
 *    than `content: null` (`compat.requiresNonNullAssistantContent = true`).
 * 3. With Z.AI Preserved Thinking (`clear_thinking: false`), same-model
 *    assistant messages should replay `reasoning_content` alongside
 *    `tool_calls`. The companion core's stream bridge reconstructs thinking
 *    blocks without `thinkingSignature`; restoring
 *    `thinkingSignature: "reasoning_content"` lets pi-ai emit
 *    `reasoning_content` on the wire without leaking cross-model reasoning.
 */
import type {
  Api,
  AssistantMessage,
  Context,
  Message,
  Model,
  UserMessage,
} from './pi.ts';

const SYSTEM_NOTE_PREFIX = '[System note]';
const ZAI_REASONING_FIELD = 'reasoning_content';

export function isZaiModel(model: Pick<Model<Api>, 'provider' | 'baseUrl'>): boolean {
  const baseUrl = model.baseUrl.toLowerCase();
  return (
    model.provider === 'zai' ||
    model.provider === 'zai-coding-cn' ||
    baseUrl.includes('api.z.ai') ||
    baseUrl.includes('open.bigmodel.cn')
  );
}

/**
 * Ensures Z.AI OpenAI-completions models set `requiresNonNullAssistantContent`
 * while preserving every catalog compat setting (`thinkingFormat: "zai"`,
 * `zaiToolStream: true`, `supportsStrictMode: true`, `maxTokensField`, etc.).
 */
export function prepareZaiModel<TApi extends Api>(model: Model<TApi>): Model<TApi> {
  if (!isZaiModel(model) || model.api !== 'openai-completions') return model;
  const openAiModel = model as Model<'openai-completions'>;
  if (openAiModel.compat?.requiresNonNullAssistantContent === true) return model;
  const patched: Model<'openai-completions'> = {
    ...openAiModel,
    compat: {
      ...openAiModel.compat,
      requiresNonNullAssistantContent: true,
    },
  };
  return patched as Model<TApi>;
}

function assistantPlainText(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function hasEmittableUserMessage(messages: readonly Message[]): boolean {
  return messages.some((message) => {
    if (message.role !== 'user') return false;
    if (typeof message.content === 'string') return message.content.trim().length > 0;
    return message.content.some((block) => (block.type === 'text' ? block.text.trim().length > 0 : true));
  });
}

function isSystemNoteTrigger(message: Message): message is AssistantMessage {
  if (message.role !== 'assistant') return false;
  if (message.content.some((block) => block.type === 'toolCall')) return false;
  const text = assistantPlainText(message).trim();
  if (text.length === 0) return false;
  const taggedClass = (message as { readonly messageClass?: unknown }).messageClass;
  return taggedClass === 'systemNote' || text.startsWith(SYSTEM_NOTE_PREFIX);
}

function restoreZaiThinkingReplay(model: Model<Api>, message: AssistantMessage): AssistantMessage {
  if (!model.reasoning) return message;
  if (message.provider !== model.provider || message.api !== model.api || message.model !== model.id) {
    return message;
  }
  const needsSignature = message.content.some(
    (block) =>
      block.type === 'thinking' &&
      block.redacted !== true &&
      (block.thinkingSignature === undefined || block.thinkingSignature === '') &&
      block.thinking.trim().length > 0,
  );
  if (!needsSignature) return message;
  return {
    ...message,
    content: message.content.map((block) =>
      block.type === 'thinking' &&
      block.redacted !== true &&
      (block.thinkingSignature === undefined || block.thinkingSignature === '') &&
      block.thinking.trim().length > 0
        ? { ...block, thinkingSignature: ZAI_REASONING_FIELD }
        : block,
    ),
  };
}

/**
 * Adapts a request context for Z.AI's OpenAI-compatible Coding endpoint:
 * restores same-model `reasoning_content` signatures and ensures at least one
 * non-empty `role: "user"` message is present without altering non-Z.AI calls.
 */
export function adaptZaiContext(model: Model<Api>, context: Context): Context {
  if (!isZaiModel(model) || model.api !== 'openai-completions') return context;

  let changed = false;
  const messages: Message[] = context.messages.map((message) => {
    if (message.role !== 'assistant') return message;
    const restored = restoreZaiThinkingReplay(model, message);
    if (restored !== message) changed = true;
    return restored;
  });

  if (!hasEmittableUserMessage(messages)) {
    changed = true;
    let triggerIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const candidate = messages[i];
      if (candidate !== undefined && isSystemNoteTrigger(candidate)) {
        triggerIndex = i;
        break;
      }
    }
    if (triggerIndex >= 0) {
      const trigger = messages[triggerIndex] as AssistantMessage;
      const promoted: UserMessage = {
        role: 'user',
        content: assistantPlainText(trigger),
        timestamp: trigger.timestamp,
      };
      messages[triggerIndex] = promoted;
    } else {
      let insertIndex = 0;
      while (insertIndex < messages.length && messages[insertIndex]?.role === 'system') {
        insertIndex += 1;
      }
      const fallbackTimestamp =
        messages[insertIndex]?.timestamp ?? messages[messages.length - 1]?.timestamp ?? Date.now();
      const continuation: UserMessage = {
        role: 'user',
        content: 'Continue.',
        timestamp: fallbackTimestamp,
      };
      messages.splice(insertIndex, 0, continuation);
    }
  }

  return changed ? { ...context, messages } : context;
}
