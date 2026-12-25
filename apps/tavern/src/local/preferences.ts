import { normalizeSettings } from '../../shared/settings';
import { DEFAULT_SETTINGS, type Settings } from '../../shared/types';
import { DEFAULT_PROMPTS, type PromptConfiguration, type PromptTexts } from '../../shared/prompts';
import { read, commit } from './database';

export async function prompts(value?: PromptTexts): Promise<PromptConfiguration> {
  if (value) {
    for (const key of Object.keys(DEFAULT_PROMPTS) as (keyof PromptTexts)[]) {
      if (!value[key]?.trim()) throw Error('提示词不能为空');
    }
    await commit(['preferences','prompts',value]);
  }
  const texts = value ?? await read<PromptTexts>('preferences','prompts');
  return {admin: true, revision: 'local', texts: {...DEFAULT_PROMPTS, ...texts}};
}
export async function settings(value?: unknown): Promise<Settings> {
  if (value) {
    const result = normalizeSettings(value);
    await commit(['preferences','settings',result]);
    return result;
  }
  const saved = await read<Settings>('preferences','settings');
  return saved ? normalizeSettings(saved) : {...DEFAULT_SETTINGS, systemPrompt: (await prompts()).texts.systemTemplate};
}
