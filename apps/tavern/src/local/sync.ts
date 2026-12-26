import { parseBook, parseCard } from '../../shared/cards';
import { DEFAULT_PROMPTS, type PromptTexts } from '../../shared/prompts';
import { normalizeSettings } from '../../shared/settings';
import type { Character, Settings, Worldbook } from '../../shared/types';
import { openDatabase, read } from './database';
import { imageKeys } from './library';
import { baseUrl, gateway, type Provider } from './providers';

const stores = ['characters', 'worldbooks', 'providers', 'preferences', 'originals', 'media'];
type Configuration = {
  version: 1;
  characters: Character[];
  worldbooks: Worldbook[];
  providers: Provider[];
  settings?: Settings;
  prompts?: PromptTexts;
  theme: 'dark' | 'light';
};

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Read a consistent snapshot. Session images share the media store, so never enumerate it.
export async function packConfiguration() {
  const tx = (await openDatabase()).transaction(stores);
  const prefs = tx.objectStore('preferences');
  const [characters, worldbooks, providers, settings, prompts] = await Promise.all([
    result<Character[]>(tx.objectStore('characters').getAll()),
    result<Worldbook[]>(tx.objectStore('worldbooks').getAll()),
    result(tx.objectStore('providers').get('custom')),
    result(prefs.get('settings')), result(prefs.get('prompts')),
  ]);
  const config: Configuration = {version: 1, characters, worldbooks, providers: providers ?? [], settings, prompts,
    theme: localStorage.getItem('tavern-theme') === 'dark' ? 'dark' : 'light'};
  const form = new FormData();
  form.set('config', new Blob([JSON.stringify(config)], {type:'application/json'}), 'config.json');
  const files: Promise<void>[] = [];
  function attach(store: string, key: string) {
    files.push(result(tx.objectStore(store).get(key)).then(file => {
      if (!(file instanceof Blob)) throw Error('本机角色文件缺失，已取消上传');
      form.set(key, file, 'asset');
    }));
  }
  for (const card of characters) {
    if (card.originalFilename !== undefined) attach('originals', card.id);
    for (const key of imageKeys) if (card[key]) attach('media', card[key]);
  }
  await Promise.all(files);
  return form;
}

function validate(config: Configuration) {
  const invalid = Error('云端配置不完整或版本不兼容');
  if (config.version !== 1 || !['dark','light'].includes(config.theme)) throw invalid;
  for (const items of [config.characters, config.worldbooks, config.providers]) {
    if (!Array.isArray(items) || items.some(item => typeof item.id !== 'string' || !item.id)
      || new Set(items.map(item => item.id)).size !== items.length) throw invalid;
  }
  for (const card of config.characters) {
    parseCard(card.card);
    if (!Array.isArray(card.tags) || !Array.isArray(card.unsupported) || typeof card.name !== 'string') throw invalid;
  }
  for (const book of config.worldbooks) {
    parseBook(book.raw);
    if (typeof book.enabled !== 'boolean' || !Array.isArray(book.unsupported) || typeof book.name !== 'string') throw invalid;
  }
  for (const provider of config.providers) {
    provider.url = baseUrl(provider.url);
    if (provider.id === gateway.id || typeof provider.name !== 'string' || typeof provider.key !== 'string'
      || typeof provider.imageModel !== 'string' || !Array.isArray(provider.models) || !provider.models.length
      || provider.models.some(model => typeof model.id !== 'string' || typeof model.name !== 'string')) throw invalid;
  }
  if (config.settings !== undefined) config.settings = normalizeSettings(config.settings);
  if (config.prompts !== undefined) {
    for (const key of Object.keys(DEFAULT_PROMPTS) as (keyof PromptTexts)[]) {
      if (!config.prompts[key]?.trim()) throw invalid;
    }
  }
}

export async function localVersion() {
  return {revision: await read<string>('preferences','configRevision'), theme: localStorage.getItem('tavern-theme')};
}

export async function restoreConfiguration(form: FormData, expected: Awaited<ReturnType<typeof localVersion>>) {
  function file(key: string) {
    const value = form.get(key);
    if (!(value instanceof File)) throw Error('云端配置缺少文件');
    return value;
  }
  const config: Configuration = JSON.parse(await file('config').text());
  validate(config);
  const originals = new Map<string, Blob>(), images = new Map<string, Blob>();
  for (const card of config.characters) {
    if (card.originalFilename !== undefined) originals.set(card.id, file(card.id));
    for (const key of imageKeys) {
      if (!card[key]) continue;
      const image = file(card[key]);
      // Fresh keys prevent a restored image from overwriting a local conversation image.
      card[key] = 'local:' + crypto.randomUUID();
      images.set(card[key], image);
    }
  }
  const tx = (await openDatabase()).transaction(stores, 'readwrite');
  const prefs = tx.objectStore('preferences'), cards = tx.objectStore('characters');
  const media = tx.objectStore('media'), books = tx.objectStore('worldbooks');
  const [revision, previous] = await Promise.all([result(prefs.get('configRevision')), result<Character[]>(cards.getAll())]);
  if (revision !== expected.revision || localStorage.getItem('tavern-theme') !== expected.theme)
    throw Error('本机配置已变化，请重新确认');
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(Error('无法恢复，请检查本机存储空间。原配置已保留'));
    try {
      for (const card of previous) for (const key of imageKeys) if (card[key]) media.delete(card[key]);
      cards.clear();
      books.clear();
      tx.objectStore('originals').clear();
      for (const card of config.characters) cards.put(card, card.id);
      for (const book of config.worldbooks) books.put(book, book.id);
      for (const [id, blob] of originals) tx.objectStore('originals').put(blob, id);
      for (const [id, blob] of images) media.put(blob, id);
      tx.objectStore('providers').put(config.providers, 'custom');
      for (const key of ['settings','prompts'] as const) {
        if (config[key]) prefs.put(config[key], key);
        else prefs.delete(key);
      }
      prefs.put(crypto.randomUUID(), 'configRevision');
    } catch (error) { tx.abort(); reject(error); }
  });
  localStorage.setItem('tavern-theme', config.theme);
}
