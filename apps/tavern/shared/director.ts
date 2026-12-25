import type { PromptMessage } from './prompt';
import { stateContext, type StoryState } from './agent';
import { DIRECTOR_RULE, STATE_PREFIX } from './instructions';
export const DIRECTOR_RESPONSE_FORMAT = {
 type: 'json_schema',
 json_schema: { name: 'director_choices', strict: true, schema: {
  type: 'object', properties: { choices: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 120 } } }, required: ['choices'], additionalProperties: false,
 } },
};
export function directorChoices(text:string):string[] {
 const v:unknown=JSON.parse(text);
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==1||!('choices' in v)||!Array.isArray(v.choices)||v.choices.length!==3)throw Error('Director JSON无效');
 const choices=v.choices.map((item:unknown)=>{
  if(typeof item!=='string'||[...item].length>120||!item.trim()||/[\u0000-\u001f\u007f]/u.test(item))throw Error('Director候选无效');return item.trim();
 });
 if(new Set(choices).size!==3)throw Error('Director候选重复');return choices;
}
// llama.cpp's Qwen template accepts system messages only at the beginning.
// Keep the body prefix intact and append this disposable task as a user turn.
export function directorTask(state:StoryState,rule=DIRECTOR_RULE):PromptMessage{return {role:'user',content:rule+(stateContext(state)?'\n'+STATE_PREFIX+stateContext(state):'')};}
