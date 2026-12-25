import { ToolCallStream } from '../../shared/agent';
import { CHARACTER_RESPONSE_FORMAT, generatedCharacterCard, validateCharacterDraft } from '../../shared/character-draft';
import { avatarImage } from '../../shared/avatar';
import { modelInput } from '../../shared/model-input';
import { generationNotice, isToolCapableFinish, mapUpstreamFinishReason } from '../../shared/outcomes';
import { sseData } from '../../shared/sse';
import type { PromptMessage } from '../../shared/prompt';
import { DEFAULT_SETTINGS, type FinishReason, type JsonObject, type Settings } from '../../shared/types';
import { contextLimit } from '../../shared/context';
import { call, connection, ContextOverflow, gateway, recordLimit } from './providers';

export type Connection = Awaited<ReturnType<typeof connection>>;
export class Incomplete extends Error {
  constructor(readonly reason: FinishReason) { super(generationNotice(reason)); }
}

type Chunk = {content?: string; reasoning_content?: string; reasoning?: string; tool_calls?: object[]};
type Completion = { error?: unknown; choices?: {delta?: Chunk; message?: Chunk; finish_reason?: string}[] };
async function* chunks(response: Response, signal: AbortSignal): AsyncGenerator<Completion> {
  if (!response.body) throw new Incomplete('empty');
  if (response.headers.get('content-type')?.includes('application/json')) {
    yield await response.json();
    return;
  }
  for await (const data of sseData(response.body, signal)) {
    if (data === '[DONE]') return;
    try { yield JSON.parse(data); } catch { throw new Incomplete('interrupted'); }
  }
}
export async function infer({provider, model}: Connection, settings: Settings, messages: PromptMessage[], signal: AbortSignal,
  extra: JsonObject = {}, onText?: (text: string) => void, onReasoning?: (text: string) => void) {
  const {cache_prompt, reasoning_format, stream_options, top_k, min_p, repetition_penalty,
    chat_template_kwargs, reasoning_effort, ...standard} = modelInput(settings);
  const request = {
    ...standard, model: model.name, stream: true, messages, ...extra,
    ...(provider.extensions ? {top_k, min_p, repetition_penalty, chat_template_kwargs} : {}),
    ...(provider.extensions || settings.thinkingEnabled ? {reasoning_effort} : {}),
    ...(provider === gateway ? {cache_prompt, reasoning_format, stream_options} : {}),
  };
  try {
    return await completion(provider, request, signal, onText, onReasoning);
  } catch (error) {
    if (error instanceof ContextOverflow && error.contextTokens) {
      await recordLimit(model, error.contextTokens);
      throw new ContextOverflow(model.contextTokens ?? error.contextTokens);
    }
    throw error;
  }
}

async function completion(provider: Connection['provider'], request: JsonObject, signal: AbortSignal,
  onText?: (text: string) => void, onReasoning?: (text: string) => void) {
  const response = await call(provider, 'chat/completions', signal, request);
  const calls = new ToolCallStream();
  let text = '', reason = '';
  let started = false;
  for await (const chunk of chunks(response, signal)) {
    if (chunk.error) {
      const limit = contextLimit(chunk);
      if (limit && !started) throw new ContextOverflow(limit);
      throw new Incomplete('upstream');
    }
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const part = choice.delta ?? choice.message;
    if (choice.finish_reason) reason = choice.finish_reason;
    if (!part) continue;
    const reasoning = part.reasoning_content ?? part.reasoning;
    if (part.content || part.tool_calls?.length || reasoning) started = true;
    if (typeof reasoning === 'string' && reasoning) onReasoning?.(reasoning);
    if (typeof part.content === 'string' && part.content) {
      text += part.content;
      onText?.(part.content);
    }
    calls.push(choice.message ? part.tool_calls?.map((call, index) => ({index, ...call})) : part.tool_calls);
  }
  signal.throwIfAborted();
  if (calls.size && request.tools && isToolCapableFinish(reason, true)) return {text, calls: calls.finish()};
  const finish = mapUpstreamFinishReason(reason);
  if (finish !== 'stop') throw new Incomplete(finish);
  if (calls.size || !text.trim()) throw new Incomplete('empty');
  return {text, calls: []};
}

export async function generateCard(settings: Settings, system: string, input: JsonObject, signal: AbortSignal) {
  const draft = validateCharacterDraft(input.draft);
  const result = await infer(await connection(settings.modelId), DEFAULT_SETTINGS, [
    { role:'system', content: system }, {role:'user', content: JSON.stringify({brief: input.brief, draft})},
  ], signal, {response_format: CHARACTER_RESPONSE_FORMAT});
  let card: JsonObject;
  try { card = generatedCharacterCard(JSON.parse(result.text)); } catch { throw Error('生成的角色卡格式无效，请重试'); }
  const data = card.data as JsonObject;
  for (const key of ['creator','creator_notes','character_version','system_prompt','post_history_instructions'] as const) data[key] = draft[key];
  if (draft.name.trim()) data.name = draft.name;
  return {card};
}
export async function generateImage(settings: Settings, kind: string, prompt: string, signal: AbortSignal) {
  const {provider} = await connection(settings.modelId);
  if (!provider.imageModel) throw Error('请在模型服务中填写生图模型 ID');
  const response = await call(provider, 'images/generations', signal, {
    model: provider.imageModel, prompt, response_format: 'b64_json', size: kind === 'avatar' ? '1024x1024' : '1024x1536',
  });
  const result = await response.json() as {data?: {b64_json?: unknown}[]};
  const encoded = result.data?.[0]?.b64_json;
  if (typeof encoded !== 'string') throw Error('生图服务没有返回 Base64 图片');
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  return new File([bytes], kind, {type: avatarImage(bytes).type});
}
