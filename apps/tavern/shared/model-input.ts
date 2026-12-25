import type { Settings } from './types';
export function modelInput(settings: Settings) {
 return { model: settings.modelId, min_p: settings.minP, repetition_penalty: settings.repetitionPenalty, temperature: settings.temperature, top_p: settings.topP, cache_prompt: true, chat_template_kwargs: { enable_thinking: settings.thinkingEnabled }, reasoning_effort: settings.thinkingEnabled ? settings.reasoningEffort : 'none', reasoning_format: 'deepseek', ...(settings.topK ? { top_k: settings.topK } : {}), frequency_penalty: settings.frequencyPenalty, presence_penalty: settings.presencePenalty, stream_options: { include_usage: true } };
}
