import { catalogIssue } from '../../shared/catalog';
import { searchChub } from '../../shared/chub';
import type { Discovery } from '../../shared/types';
import { boundedBody, sourceFetch } from '../../shared/http';
import { install } from './library';

const dataset = 'G-reen/TheatreLM-v2.1-Characters';
const revision = 'eb8597aec4e3e114b2d28b86c3e2496dd48c5af3';
const root = 'https://huggingface.co/datasets/' + dataset;
const sourceUrl = root + '/blob/' + revision + '/worlds.json';
type Row = Record<string, string>;
let catalog: Promise<Row[]> | undefined;
async function loadCatalog() {
  const response = await fetch(root + '/resolve/' + revision + '/worlds.json', {credentials:'omit'});
  if (!response.ok) throw Error('无法读取 TheatreLM 目录');
  const bytes = await boundedBody(response, 256 * 1024 * 1024);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()));
  if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== '6acddc549996246cca97a3bda0560b9fbafe188920703815adeb33d3459b165a') throw Error('TheatreLM 目录校验失败');
  return Object.values<Row>(JSON.parse(new TextDecoder().decode(bytes)));
}
function theatre() {
  return catalog ??= loadCatalog().catch(error => { catalog = undefined; throw error; });
}
export async function discover(params: URLSearchParams): Promise<Discovery> {
  const page = Number(params.get('page') || 1), query = params.get('q') ?? '';
  if (params.get('source') === 'chub') return searchChub(query, page, params.get('sort') ?? 'popular', (params.get('tags') || '').split(',').filter(Boolean));
  const source = 'theatrelm';
  const items = (await theatre()).flatMap((row, index) => {
    const name = row.character_name;
    if (catalogIssue(name, row.character_card)) return [];
    const description = (row.character_summary || row.character_card).slice(0, 350);
    if (!(name + ' ' + description).toLowerCase().includes(query.toLowerCase())) return [];
    return [{id: String(index), name, description, creator: 'G-reen', source, sourceUrl, tags: []}];
  });
  return {page, source, results: items.slice((page-1)*12, page*12), total: items.length, hasMore: items.length > page*12};
}
export async function downloadCard(source: string, id: string) {
  if (source === 'chub' && /^[\w.-]+\/[\w.-]+$/.test(id) && !id.split('/').some(p => p === '..' || p === '.')) {
    const file = await sourceFetch(new URL('https://avatars.charhub.io/avatars/' + id + '/chara_card_v2.png'));
    return install(new File([file.slice()], id.split('/')[1] + '.png'), source, 'https://chub.ai/characters/' + id);
  }
  if (source !== 'theatrelm' || !/^\d+$/.test(id)) throw Error('角色 ID 无效');
  const row = (await theatre())[Number(id)];
  if (!row || catalogIssue(row.character_name, row.character_card)) throw Error('角色来源数据异常');
  const card = {spec:'chara_card_v2', spec_version:'2.0', data: {
    name:row.character_name, description:row.character || row.character_card, personality:row.character_card,
    scenario:row.setting_summarized || '', first_mes:row.story_introduction || '', mes_example:'', creator_notes:row.story_outline || '',
    system_prompt:'', post_history_instructions:'', alternate_greetings:[], tags:[], creator:'G-reen', character_version:'',
    extensions:{tavern:{dataset,revision,row:Number(id),license:'CC-BY-2.0',converted:true}},
    character_book:{name:row.character_name+' · 世界书',entries:row.lorebook ? [{id:0,keys:[],content:row.lorebook,enabled:true,constant:true,insertion_order:0,extensions:{}}] : [],extensions:{}},
  }};
  return install(new File([JSON.stringify(card)], row.character_name+'.json'), source, sourceUrl);
}
