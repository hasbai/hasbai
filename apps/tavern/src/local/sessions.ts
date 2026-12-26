import { emptyState, stateContext, storyMessages, type StoryState } from '../../shared/agent';
import { parseBook, parseCard } from '../../shared/cards';
import { ConversationContext, type Summary } from '../../shared/context';
import { macros } from '../../shared/prompt';
import { normalizeSettings } from '../../shared/settings';
import { DEFAULT_SETTINGS, type AgentActivity, type Character, type ContextUsage, type JsonObject, type Message,
  type Session, type Worldbook } from '../../shared/types';
import { commit, list, requireRecord, type Change } from './database';
import { imageKeys, removeImages } from './library';
import { prompts, settings } from './preferences';
import { connection } from './providers';
import { infer } from './inference';

export type Thread = {
  session: Session & { character: JsonObject };
  createdAt: number;
  revision: number;
  messages: Message[];
  activities: AgentActivity[];
  snapshots: Record<string, StoryState>;
  summary: Summary | null;
};
export function message(role: Message['role'], content: string, ordinal: number, requestId: string | null = null): Message {
  return {id: crypto.randomUUID(), role, content, status: 'completed', ordinal, requestId, createdAt: Date.now()};
}
export function exclusive<T>(id: string, run: (thread: Thread) => Promise<T>) {
  return navigator.locks.request('tavern:session:' + id, {ifAvailable: true}, async lock => {
    if (!lock) throw Error('会话正在处理其他操作，请稍后重试');
    return run(await requireRecord<Thread>('history', id));
  });
}
export async function persist(thread: Thread, changes: Change[] = []) {
  thread.revision++;
  thread.session.updatedAt = Date.now();
  const {character, ...entry} = thread.session;
  await commit(['sessions',entry.id,entry], ['history',entry.id,thread], ...changes);
}
export async function createSession(characterId: string, greeting: number) {
  const card = await requireRecord<Character>('characters', characterId);
  const {raw, data} = parseCard(card.card);
  const opening = [data.first_mes, ...data.alternate_greetings][greeting];
  if (opening === undefined) throw Error('开场白无效');
  const prefs = await settings();
  const session: Thread['session'] = {id: crypto.randomUUID(), title: data.name, characterId, characterName: data.name,
    character: raw, settings: prefs, bookIds: [], updatedAt: Date.now()};
  const changes: Change[] = [];
  for (const key of imageKeys) {
    if (!card[key]) continue;
    session[key] = 'local:' + crypto.randomUUID();
    changes.push(['media', session[key], await requireRecord<Blob>('media', card[key])]);
  }
  const messages = opening ? [message('assistant', macros(opening, data.nickname || data.name, prefs.userName), 0)] : [];
  await persist({session, createdAt: session.updatedAt, revision: 0, messages, activities: [], snapshots: {}, summary: null}, changes);
  return session;
}
export function truncate(thread: Thread, target: string, keep = false) {
  const index = thread.messages.findIndex(m => m.id === target);
  if (index < 0) throw Error('消息已变更，请重新打开会话');
  const ordinal = thread.messages[index].ordinal;
  const removed = thread.messages.splice(index + Number(keep));
  for (const m of removed) delete thread.snapshots[m.id];
  thread.activities = thread.activities.filter(a => a.ordinal < ordinal);
  if (removed.some(m => thread.summary?.covered.includes(m.id))) thread.summary = null;
  const last = thread.messages.at(-1);
  if (last) delete last.candidates;
}
export function state(thread: Thread) {
  for (let index = thread.messages.length - 1; index >= 0; index--) {
    const snapshot = thread.snapshots[thread.messages[index].id];
    if (snapshot) return snapshot;
  }
  return emptyState();
}
export async function context(thread: Thread, signal: AbortSignal, current?: Message, model?: Awaited<ReturnType<typeof connection>>) {
  const {session} = thread;
  const selected = model ?? await connection(session.settings.modelId).catch(() => undefined);
  const {texts} = await prompts();
  const available = await list<Worldbook>('worldbooks');
  const books = session.bookIds.flatMap(id => {
    const book = available.find(b => b.id === id && b.enabled);
    return book ? [parseBook(book.raw)] : [];
  });
  const history = storyMessages(thread.messages).filter(m => m.id !== current?.id);
  const conversation = new ConversationContext(history, session.character, books, session.settings,
    selected?.model.contextTokens ?? 32768, {
      protocol: selected?.provider.tools ? texts.tools : '', inputRatio: 1.2, state: stateContext(state(thread)),
      currentInput: current, summaryTask: texts.summaryTask,
    }, async messages => {
      if (!selected) throw Error('请先选择模型');
      return (await infer(selected, DEFAULT_SETTINGS, messages, signal)).text;
    });
  await conversation.restore(JSON.stringify(thread.summary));
  return {conversation, texts, books};
}
export function usage(conversation: ConversationContext): ContextUsage {
  const {estimatedTokens, budget} = conversation.prompt();
  return {estimatedTokens, inputRatio: conversation.options.inputRatio, contextTokens: conversation.contextTokens,
    coveredMessages: conversation.summary?.covered.length ?? 0, includedMessages: budget.includedMessages, summaryTokens: budget.summaryTokens};
}
export async function detail(id: string) {
  const thread = await requireRecord<Thread>('history', id);
  const {conversation} = await context(thread, new AbortController().signal);
  const {session, revision, messages, activities} = thread;
  return {session, revision, messages, activities, context: usage(conversation)};
}
async function command(thread: Thread, content: string) {
  const {conversation} = await context(thread, new AbortController().signal);
  const compress = content === '/compress';
  if (compress) {
    await conversation.compress();
    thread.summary = conversation.summary;
  }
  thread.activities.push({id: crypto.randomUUID(), messageId: null, ordinal: (thread.messages.at(-1)?.ordinal ?? -1) + 1,
    createdAt: Date.now(), kind: compress ? 'compression' : 'status', status: 'completed', title: compress ? '压缩上下文' : '会话状态',
    result: {state: state(thread), context: usage(conversation)}});
}
export function checkRevision(thread: Thread, revision: unknown) {
  if (revision !== undefined && thread.revision !== revision) throw Error('会话已在其他页面更新，请重新打开会话');
}
export async function changeSession(id: string, action: string, method: string, data: JsonObject) {
  return exclusive(id, async thread => {
    const {session} = thread;
    checkRevision(thread, data.revision);
    if (action === 'archive') {
      session.archived = data.archived === true;
    } else if (action === 'messages') {
      const target = String(data.messageId);
      const original = thread.messages.find(m => m.id === target);
      if (!original) throw Error('消息已变更，请重新打开会话');
      truncate(thread, target);
      if (method === 'PATCH') {
        const text = String(data.content ?? '').trim();
        if (!text) throw Error('消息不能为空');
        thread.messages.push(message(original.role, text, original.ordinal));
      }
    } else if (action === 'command') {
      await command(thread, String(data.content));
    } else if (method === 'DELETE') {
      await commit(['history', id], ['sessions', id], ...removeImages(session));
      return;
    } else {
      session.title = String(data.title ?? '').trim() || session.characterName;
      session.settings = normalizeSettings(data.settings);
      session.bookIds = data.bookIds as string[];
    }
    await persist(thread);
    return session;
  });
}
export async function exportSession(id: string, plainText = false) {
  const {session, messages, createdAt, snapshots} = await requireRecord<Thread>('history', id);
  const header = {user_name: session.settings.userName, character_name: session.characterName, create_date: new Date(createdAt).toISOString()};
  if (plainText) {
    const entries = messages.map(m => {
      const name = m.role === 'user' ? header.user_name : header.character_name;
      return name + ' · ' + new Date(m.createdAt).toLocaleString('zh-CN') + '\n' + m.content;
    });
    return new Blob(['\uFEFF', [session.title, ...entries].join('\n\n') + '\n'], {type:'text/plain;charset=utf-8'});
  }
  const lines = messages.map(m => ({name: m.role === 'user' ? header.user_name : header.character_name,
    is_user: m.role === 'user', is_system: false, send_date: new Date(m.createdAt).toISOString(), mes: m.content,
    extra: {tavern_status: m.status, tavern_finish_reason: m.finishReason ?? null, ordinal: m.ordinal, tavern_agent: snapshots[m.id]}}));
  return new Blob([[header, ...lines].map(value => JSON.stringify(value)).join('\n') + '\n'], {type: 'application/x-ndjson'});
}
