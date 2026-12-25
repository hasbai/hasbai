import { importCard, MAX_FILE_BYTES, parseBook, parseCard } from '../../shared/cards';
import type { Character, Worldbook } from '../../shared/types';
import type { CharacterImageDrafts } from '../lib/api';
import { commit, list, read, requireRecord, type Change } from './database';

export const imageKeys = ['avatarImageId', 'portraitImageId'] as const;
export function removeImages(record: Pick<Character, typeof imageKeys[number]>): Change[] {
  return imageKeys.flatMap(key => record[key] ? [['media', record[key]] as Change] : []);
}
export async function saveCharacter(raw: unknown, id?: string, images: CharacterImageDrafts = {},
  imported?: {file: File; source: string; sourceUrl: string; hash: string}) {
  const card = parseCard(raw);
  const { name, description, creator, tags } = card.data;
  const previous = id ? await requireRecord<Character>('characters', id) : undefined;
  const character = {
    source: imported?.source ?? 'local', sourceUrl: imported?.sourceUrl ?? '',
    originalFilename: imported?.file.name, hash: imported?.hash,
    ...previous, id: id ?? crypto.randomUUID(), name, description, creator, tags,
    format: card.format, unsupported: card.unsupported, card: card.raw, hasAvatar: false, hasPortrait: false,
  };
  const changes: Change[] = [['characters', character.id, character]];
  if (imported) changes.push(['originals', character.id, imported.file]);
  for (const kind of ['avatar','portrait'] as const) {
    const file = images[kind];
    if (!(file instanceof File)) continue;
    const key = kind === 'avatar' ? 'avatarImageId' : 'portraitImageId';
    if (character[key]) changes.push(['media', character[key]]);
    character[key] = 'local:' + crypto.randomUUID();
    changes.push(['media', character[key], file]);
  }
  character.hasAvatar = !!character.avatarImageId;
  character.hasPortrait = !!character.portraitImageId;
  await commit(...changes);
  return character;
}
export async function install(file: File, source = 'local', sourceUrl = '') {
  if (file.size > MAX_FILE_BYTES) throw Error('文件超过 12 MB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const {card, avatar, avatarType} = importCard(bytes, file.name);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest)).join('-');
  return navigator.locks.request('tavern:import', async () => {
    const existing = (await list<Character & {hash?: string}>('characters')).find(item => item.hash === hash);
    if (existing) return existing;
    const images = avatar ? { avatar: new File([avatar.slice()], 'avatar', {type: avatarType}) } : {};
    return saveCharacter(card.raw, undefined, images, {file, source, sourceUrl, hash});
  });
}
export async function library(id: string, method: string) {
  if (!id) return {characters: await list<Character>('characters')};
  const character = await requireRecord<Character>('characters', id);
  if (method === 'DELETE') await commit(['characters', id], ['originals', id], ...removeImages(character));
  return character;
}
export async function worldbooks(id: string, method: string, data: {raw?: unknown; enabled?: boolean}) {
  if (method === 'GET') return {worldbooks: await list<Worldbook>('worldbooks')};
  if (method === 'DELETE') return commit(['worldbooks', id]);
  const previous = id ? await requireRecord<Worldbook>('worldbooks', id) : undefined;
  const parsed = parseBook(data.raw ?? previous?.raw);
  const value: Worldbook = {id: id || crypto.randomUUID(), raw: parsed.raw, name: parsed.name,
    count: parsed.entries.length, unsupported: parsed.unsupported, enabled: data.enabled ?? previous?.enabled ?? true};
  await commit(['worldbooks', value.id, value]);
  return value;
}
export async function exportFile(table: 'worldbooks'|'characters', id: string, original: boolean) {
  if (original) {
    const file = await read<Blob>('originals', id);
    if (file) return file;
  }
  const data = table === 'characters' ? (await requireRecord<Character>(table, id)).card : (await requireRecord<Worldbook>(table, id)).raw;
  return new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'});
}
