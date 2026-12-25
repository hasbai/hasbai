import { AgentTurn, memoryPage, searchMemory, type MemoryHit, type ToolCall } from '../../shared/agent';
import { parseBook, parseCard } from '../../shared/cards';
import { directorChoices, directorTask, DIRECTOR_RESPONSE_FORMAT } from '../../shared/director';
import { agentTools } from '../../shared/instructions';
import { draftProblems, recallRequested } from '../../shared/narrative';
import type { PromptMessage } from '../../shared/prompt';
import type { AgentActivity, Book, StreamEvent } from '../../shared/types';
import { Incomplete, infer } from './inference';
import { connection, ContextOverflow } from './providers';
import { checkRevision, context, exclusive, message, persist, state, truncate, usage, type Thread } from './sessions';

type Input = {revision?: number; requestId: string; content: string; messageId?: string; regenerate?: boolean};
type Emit = (event: StreamEvent) => void;
const running = new Map<string, {id: string; requestId: string; abort: AbortController; skip: AbortController}>();
export function stop(sessionId: string, generationId: unknown, requestId: unknown, skip: boolean) {
  const task = running.get(sessionId);
  if (!task || (generationId !== task.id && requestId !== task.requestId)) return;
  (skip ? task.skip : task.abort).abort();
}
function loreSearch(books: Book[]) {
  const entries = books.flatMap((book, index) => book.entries
    .filter(entry => entry.enabled && !entry.regex && entry.content && !/^\s*@@/m.test(entry.content))
    .map(entry => ({bookId: String(index), entryId: entry.id, content: entry.content})));
  const sources = entries.map((entry, i) => ({...message('assistant', entry.content, i), id: 'book:' + i}));
  return {
    read(hit: MemoryHit, offset: number) {
      const entry = sources.find(m => m.id === hit.id);
      if (!entry) throw Error('原文来源已失效');
      return memoryPage(hit, entry.content, offset);
    },
    search(calls: ToolCall[]) {
      const matches = new Map<string, MemoryHit[]>();
      for (const call of calls) {
        if (call.function.name !== 'search_memory') continue;
        const {query} = JSON.parse(call.function.arguments);
        matches.set(query, searchMemory(sources, query).map(hit => {
          const {bookId, entryId} = entries[hit.source.ordinal!];
          return {...hit, source: {bookId, entryId}};
        }));
      }
      return matches;
    },
  };
}
function begin(thread: Thread, input: Input) {
  if (input.regenerate) {
    const target = input.messageId ? thread.messages.find(m => m.id === input.messageId) : thread.messages.at(-1);
    if (!target) throw Error('找不到要重新生成的消息');
    truncate(thread, target.id, target.role === 'user');
  } else {
    const last = thread.messages.at(-1);
    if (last) delete last.candidates;
    thread.messages.push(message('user', input.content.trim(), (last?.ordinal ?? -1) + 1, input.requestId));
  }
  const last = thread.messages.at(-1);
  const reply = message('assistant', '', (last?.ordinal ?? -1) + 1, input.requestId);
  // A closed page leaves a retryable interruption, never a permanent busy flag.
  reply.status = 'error';
  reply.finishReason = 'interrupted';
  thread.messages.push(reply);
  return {reply, user: last?.role === 'user' ? last : undefined};
}
export async function generate(id: string, input: Input, emit: Emit, signal: AbortSignal) {
  await exclusive(id, async thread => {
    const {session, revision: previousRevision} = thread;
    const replay = thread.messages.find(m => m.role === 'assistant' && m.requestId === input.requestId);
    if (replay) { emit({type:'done', message: replay}); return; }
    checkRevision(thread, input.revision);
    const selected = await connection(session.settings.modelId);
    const {reply, user} = begin(thread, input);
    const abort = new AbortController(), skip = new AbortController();
    const bodySignal = AbortSignal.any([signal, abort.signal]);
    const directorSignal = AbortSignal.any([bodySignal, skip.signal]);
    const messageId = reply.id;
    const activity = (kind: AgentActivity['kind'], title: string, fields: Partial<AgentActivity>) => {
      const item: AgentActivity = {id: crypto.randomUUID(), createdAt: Date.now(), messageId, ordinal: reply.ordinal,
        kind, title, status: 'completed', ...fields};
      thread.activities.push(item);
      emit({type: 'activity', activity: item});
    };
    const {conversation, texts, books} = await context(thread, directorSignal, user, selected);
    thread.summary = conversation.summary;
    async function inferTurn(tail: PromptMessage[], request: (messages: PromptMessage[]) => ReturnType<typeof infer>) {
      async function fit() {
        const prompt = await conversation.fit(conversation.options, tail);
        directorSignal.throwIfAborted();
        if (conversation.summary !== thread.summary) {
          thread.summary = conversation.summary;
          activity('compression','压缩上下文',{});
        }
        return prompt.messages;
      }
      const messages = await fit();
      try {
        return await request(messages);
      } catch (error) {
        if (!(error instanceof ContextOverflow) || !error.contextTokens) throw error;
        directorSignal.throwIfAborted();
        conversation.contextTokens = error.contextTokens;
        // Even a prompt that fits our estimate must shrink before we retry it.
        await conversation.compress();
        return request(await fit());
      }
    }
    const embedded = parseCard(session.character).data.character_book;
    const lore = loreSearch(embedded ? [parseBook(embedded), ...books] : books);
    const agent = new AgentTurn(state(thread), conversation.history, user, lore.read);
    const suffix: PromptMessage[] = [];
    const tools = selected.provider.tools ? {tools: agentTools(texts)} : {};
    let finalRound = '';
    bodySignal.throwIfAborted();
    await persist(thread);
    running.set(id, {id: messageId, requestId: input.requestId, abort, skip});
    try {
      emit({type:'start', messageId, requestId: input.requestId, previousRevision, user});
      try {
        for (let step = 0; ; step++) {
          if (step >= 12) throw Error('工具调用次数过多');
          emit({type:'progress', target:'body', messageId, phase:'prefill'});
          const result = await inferTurn(suffix, messages => infer(selected, session.settings, messages, bodySignal, tools, text => {
            if (!reply.content) emit({type:'progress', target:'body', messageId, phase:'generation'});
            reply.content += text;
            emit({type:'delta', text});
          }, text => emit({type:'progress', target:'body', messageId, phase:'reasoning', text})));
          if (!result.calls.length) {
            finalRound = result.text;
            break;
          }
          agent.observeOutput(reply.content);
          const results = agent.execute(result.calls, lore.search(result.calls));
          suffix.push({role:'assistant', content: result.text, tool_calls: result.calls}, ...results);
          result.calls.forEach((call, index) => activity('tool', call.function.name, {
            input: JSON.parse(call.function.arguments), result:results[index].content,
          }));
        }
        bodySignal.throwIfAborted();
        const previous = conversation.history.filter(m => m.role === 'assistant').map(m => m.content);
        if (draftProblems(reply.content, previous, recallRequested(user?.content ?? '')).length) throw new Incomplete('invalid_output');
        reply.status = 'completed';
        reply.finishReason = 'stop';
        thread.snapshots[messageId] = agent.state;
      } catch (e) {
        reply.status = bodySignal.aborted ? 'aborted' : 'error';
        reply.finishReason = bodySignal.aborted ? 'stopped' : e instanceof Incomplete ? e.reason : 'upstream';
        if (!bodySignal.aborted) emit({type:'error',message:(e as Error).message});
      }
      await persist(thread);
      if (reply.status === 'completed' && selected.provider.director && !directorSignal.aborted) {
        emit({type:'candidates_pending',messageId});
        emit({type:'progress', target:'director', messageId, phase:'prefill'});
        try {
          const tail: PromptMessage[] = [...suffix, {role:'assistant',content:finalRound}, directorTask(agent.state,texts.director)];
          const result = await inferTurn(tail, messages => infer(selected, session.settings, messages, directorSignal, {
            ...(selected.provider.tools ? {...tools,tool_choice:'none'} : {}), response_format:DIRECTOR_RESPONSE_FORMAT,
          }, () => emit({type:'progress', target:'director', messageId, phase:'generation'}),
          text => emit({type:'progress', target:'director', messageId, phase:'reasoning', text})));
          reply.candidates = directorChoices(result.text);
          activity('director','续聊候选',{result: reply.candidates});
        } catch (e) {
          if (!directorSignal.aborted) activity('director','续聊候选',{status:'error',error:(e as Error).message});
        }
        await persist(thread);
      }
      const updated = await context(thread, signal, undefined, selected);
      emit({type:'context',context:usage(updated.conversation)});
      emit({type:'done',message:reply,revision:thread.revision,updatedAt:session.updatedAt});
    } finally { running.delete(id); }
  });
}
