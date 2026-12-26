import { emptyState, patchState } from '../../shared/agent';
import { parseCard } from '../../shared/cards';
import { normalizeSettings } from '../../shared/settings';
import { requireRecord, type Change } from './database';
import { imageKeys } from './library';
import { checkRevision, exclusive, persist, type Thread } from './sessions';

// Only the selected thread and its own image copies. No provider or global settings stores.
export function packConversation(id: string, revision: number) {
  return exclusive(id, async thread => {
    checkRevision(thread, revision);
    const form = new FormData();
    form.set('conversation', new Blob([JSON.stringify({version:1, thread})], {type:'application/json'}), 'conversation.json');
    for (const key of imageKeys) {
      const ref = thread.session[key];
      if (ref) form.set(key, await requireRecord<Blob>('media', ref), 'image');
    }
    return form;
  });
}

function validate(thread: Thread) {
  const {session, messages, activities, snapshots, summary} = thread;
  const invalid = Error('对话备份不完整');
  if (!Number.isFinite(thread.createdAt) || !session.title.trim() || !session.characterName.trim()
    || !Array.isArray(session.bookIds) || session.bookIds.some(id => typeof id !== 'string')) throw invalid;
  parseCard(session.character);
  session.settings = normalizeSettings(session.settings);
  if (!Array.isArray(messages) || !Array.isArray(activities) || !snapshots || typeof snapshots !== 'object'
    || Array.isArray(snapshots) || new Set(messages.map(m => m.id)).size !== messages.length
    || new Set(activities.map(a => a.id)).size !== activities.length) throw invalid;
  for (const m of messages) {
    if (typeof m.id !== 'string' || !m.id || m.id in Object.prototype || !['assistant','user'].includes(m.role)
      || typeof m.content !== 'string' || !Number.isSafeInteger(m.ordinal) || !Number.isFinite(new Date(m.createdAt).getTime())
      || !['completed','aborted','error'].includes(m.status)
      || (m.candidates !== undefined && (!Array.isArray(m.candidates) || m.candidates.some(text => typeof text !== 'string')))) throw invalid;
  }
  for (const activity of activities) {
    if (typeof activity.id !== 'string' || typeof activity.title !== 'string' || !Number.isSafeInteger(activity.ordinal)
      || !['body','director','tool','compression','status'].includes(activity.kind)
      || !['completed','error','stopped'].includes(activity.status)) throw invalid;
  }
  for (const [id, snapshot] of Object.entries(snapshots)) snapshots[id] = patchState(emptyState(), snapshot);
  if (summary !== null && (typeof summary.text !== 'string' || !Array.isArray(summary.covered))) throw invalid;
}

export async function restoreConversation(form: FormData) {
  const file = form.get('conversation');
  if (!(file instanceof File)) throw Error('找不到对话记录');
  let thread: Thread;
  try {
    const backup = JSON.parse(await file.text());
    if (backup.version !== 1) throw Error();
    thread = backup.thread;
    validate(thread);
  } catch { throw Error('对话备份损坏或版本不兼容'); }
  const {session} = thread;
  const changes: Change[] = [];
  for (const key of imageKeys) {
    if (session[key] === undefined) continue;
    const image = form.get(key);
    if (!(image instanceof File)) throw Error('备份缺少角色图片');
    session[key] = 'local:' + crypto.randomUUID();
    changes.push(['media', session[key], image]);
  }
  // Message IDs are scoped to a thread and must survive for summaries and state snapshots.
  session.id = crypto.randomUUID();
  session.title = session.title.slice(0, 114).replace(/[\uD800-\uDFFF]/gu, '�') + '（已恢复）';
  session.archived = false;
  session.generationId = null;
  thread.revision = 0;
  await persist(thread, changes);
  return session;
}
