import type { ImageAsset } from '@hasbai/images';
import type { JsonObject, Session } from '../../shared/types';
import type { PromptTexts } from '../../shared/prompts';
import { list } from '../local/database';
import { discover, downloadCard } from '../local/discovery';
import { generate, stop } from '../local/generation';
import { generateCard, generateImage } from '../local/inference';
import { exportFile, install, library, saveCharacter, worldbooks } from '../local/library';
import { settings, prompts } from '../local/preferences';
import { providers, options } from '../local/providers';
import { changeSession, createSession, detail, exportSession } from '../local/sessions';

export type CharacterImageDrafts = {avatar?: File | ImageAsset; portrait?: File | ImageAsset};

// Preserve the page contract while dispatching locally. Only inference and public discovery use fetch.
async function route(path: string, method: string, data: JsonObject, signal: AbortSignal) {
  const [resource, query] = path.split('?');
  const [table, id, action] = resource.split('/');
  switch (table) {
    case 'settings': return settings(method === 'PUT' ? data : undefined);
    case 'prompts': return prompts(data.texts as PromptTexts | undefined);
    case 'models': return {models: options(await providers())};
    case 'characters':
      if (id === 'generate') return generateCard(await settings(), (await prompts()).texts.character, data, signal);
      return library(id, method);
    case 'worldbooks': return worldbooks(id, method, data);
    case 'discover': return discover(new URLSearchParams(query));
    case 'install': return downloadCard(String(data.source), String(data.id));
    case 'sessions':
      if (!id && method === 'POST') return createSession(String(data.characterId), Number(data.greeting ?? 0));
      if (!id) return {sessions: (await list<Session>('sessions')).sort((a,b) => b.updatedAt - a.updatedAt)};
      if (action === 'stop' || action === 'skip-candidates') return stop(id, data.generationId, data.requestId, action === 'skip-candidates');
      if (method === 'GET') return detail(id);
      return changeSession(id, action, method, data);
    default: throw Error('未知操作');
  }
}
export function createApi() {
  return {
    async request<T>(path: string, method = 'GET', value?: unknown, signal = new AbortController().signal) {
      const data = value === undefined ? {} : JSON.parse(JSON.stringify(value));
      return await route(path, method, data, signal) as T;
    },
    async saveCharacter<T>(raw: unknown, id?: string, images?: CharacterImageDrafts) {
      return await saveCharacter(JSON.parse(JSON.stringify(raw)), id, images) as T;
    },
    async upload<T>(_path: string, file: File) { return await install(file) as T; },
    async imageDraft(kind: 'avatar'|'portrait', prompt: string, signal: AbortSignal): Promise<File | ImageAsset> {
      return generateImage(await settings(), kind, prompt, signal);
    },
    generate,
    async download(path: string, filename: string) {
      const [table, id] = path.split('/');
      const blob = table === 'sessions' ? await exportSession(id, path.endsWith('?format=txt')) : await exportFile(table as 'worldbooks'|'characters', id, path.endsWith('?original=true'));
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
  };
}
export type Api = ReturnType<typeof createApi>;
