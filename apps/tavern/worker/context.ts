import { contextLimit, SummaryRetry } from '../shared/context';
export * from '../shared/context';
import { mapUpstreamFinishReason } from '../shared/outcomes';
import { type PromptMessage } from '../shared/prompt';
import { SAMPLING_TEMPLATES, type Settings } from '../shared/types';
import { inferRoleplay, InferenceError } from './inference';
import { modelInput } from './models';

export async function summarizeWithModel(env: Env, username: string, requestId: string, settings: Settings, messages: PromptMessage[], signal: AbortSignal, observe?:(event:Parameters<import('./metrics').InferenceMetrics['observe']>[0],logId:string|null)=>void) {
 let text = '', finish = '';
 try {
  for await (const event of inferRoleplay(env,username,requestId,{messages,...modelInput({...settings,...SAMPLING_TEMPLATES.instruct,thinkingEnabled:false})},signal)) {
   if(event.type==='observation')observe?.(event.value,event.logId);
   else if(event.type==='text')text+=event.text;
   else if(event.type==='finish'){if(event.calls.length)throw new Error('会话压缩失败');finish=event.reason;}
  }
 } catch(error) {
  if(error instanceof InferenceError){const limit=contextLimit(error.value);if(limit)throw new SummaryRetry(limit);}
  throw error;
 }
 if (signal.aborted) throw new Error('会话压缩已停止');
 const mapped = mapUpstreamFinishReason(finish);
 if (mapped === 'length') throw new Error('会话压缩达到长度上限');
 if (mapped !== 'stop') throw new Error('会话压缩未完成');
 return text;
}
