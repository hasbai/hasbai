<script lang="ts">
 import LoadingPlaceholder from "../lib/LoadingPlaceholder.svelte";
 import { trackLoading, Spinner } from "@hasbai/ui/progress";
 import { Button } from '@hasbai/ui/button';
 import { ArrowRight, Layers3, MessageSquare, Database, BookOpenText, Braces, Moon, Sun, ArrowLeft, Check } from '@lucide/svelte';
 import { onMount } from 'svelte';
 import { Notice } from '@hasbai/ui/notice';
 import { PROMPT_LABELS, TOOL_PROMPT_KEYS, type PromptKey, type PromptTexts, type PromptConfiguration } from '../../shared/prompts';
 import type { Settings } from '../../shared/types';
 import type { Api } from '../lib/api';
 let {api,dark=false,ontheme=()=>{}}:{api:Api;dark?:boolean;ontheme?:()=>void}=$props();
 let personal=$state<Settings|null>(null),personalPrompt=$state(''),personalSaving=$state(false),personalSaved=$state(false);
 let configuration=$state<PromptConfiguration|null>(null),draft=$state<PromptTexts|null>(null),loading=$state(true),saving=$state(false),error=$state(''),saved=$state(false);
 let dirty=$derived(draft!==null&&configuration!==null&&JSON.stringify(draft)!==JSON.stringify(configuration.texts));
 onMount(()=>{void load();});
 async function load(){loading=true;error='';try{const [p,u]=await Promise.all([api.request<PromptConfiguration>('prompts'),api.request<Settings>('settings')]);configuration=p;draft={...p.texts};personal=u;personalPrompt=u.systemPrompt;}catch(e){error=(e as Error).message;}finally{loading=false;}}
 async function save(){if(!draft)return;saving=true;error='';saved=false;try{configuration=await api.request<PromptConfiguration>('prompts','PUT',{texts:draft});draft={...configuration.texts};saved=true;}catch(e){error=(e as Error).message;}finally{saving=false;}}
 async function savePersonal(){personalSaving=true;error='';personalSaved=false;try{const latest=await api.request<Settings>('settings');personal=await api.request<Settings>('settings','PUT',{...latest,systemPrompt:personalPrompt});personalPrompt=personal.systemPrompt;personalSaved=true;}catch(e){error=(e as Error).message;}finally{personalSaving=false;}}
 type Stage='body'|'tools'|'director'|'summary'|'character';
 let stage=$state<Stage>('body');
 const stages:[Stage,string][]=[['body','正文'],['tools','工具'],['director','候选'],['summary','压缩'],['character','角色卡']];
 const systemParts=['用户系统提示词 + 角色卡 system_prompt','用户 persona','世界书 before_char','角色描述','角色性格','初始场景','世界书 after_char','示例对白','角色卡 post_history_instructions','工具使用指导','历史摘要'];
 const stagePrompts:Record<Stage,PromptKey[]>={character:['character'],body:['systemTemplate'],tools:['tools',...TOOL_PROMPT_KEYS],director:['director'],summary:['summaryTask']};
 const promptRole=(key:PromptKey)=>TOOL_PROMPT_KEYS.includes(key as typeof TOOL_PROMPT_KEYS[number])?'tools':key==='director'||key==='summaryTask'?'user':'system';
 const journey=[{icon:MessageSquare,title:'你的输入',subtitle:'浏览器内组装对话',detail:undefined},{icon:Database,title:'会话与记忆',subtitle:'本机 IndexedDB',detail:undefined},{icon:Layers3,title:'上下文与模型',subtitle:'浏览器直连模型服务',detail:'默认 Cloudflare AI Gateway · dynamic/rp'},{icon:BookOpenText,title:'正文与下一步',subtitle:'执行记录 → 流式正文 → Director',detail:undefined}];
 trackLoading(()=>loading||saving||personalSaving);
</script>

<div class="about">
 <header class="about-head"><a href="#settings" class="back-link"><ArrowLeft size={16} aria-hidden="true"/>设置</a><Button variant="ghost" onclick={ontheme} aria-label={dark?'切换浅色模式':'切换深色模式'}>{#if dark}<Sun size={18} aria-hidden="true"/>{:else}<Moon size={18} aria-hidden="true"/>{/if}主题</Button></header>
 <h1>关于酒馆</h1>

 <section class="journey-section" aria-labelledby="journey-title">
  <div class="about-section-head"><span class="section-number">01</span><h2 id="journey-title">对话流程</h2></div>
  <ol class="journey">{#each journey as item,i}<li><span class="journey-icon"><item.icon size={20} aria-hidden="true"/></span><span class="journey-order">0{i+1}</span><h3>{item.title}</h3><p title={item.detail}>{item.subtitle}</p>{#if i<3}<ArrowRight class="journey-arrow" size={18} aria-hidden="true"/>{/if}</li>{/each}</ol>
  <div class="storage-note"><span><strong>本机</strong>对话可归档、导出或手动加密备份</span><span><strong>离线</strong>查看历史、编辑角色</span><span><strong>联网</strong>向所选服务发送对话上下文</span></div>

 </section>

 <section class="context-section" aria-labelledby="context-title">
  <div class="about-section-head"><span class="section-number">02</span><h2 id="context-title">上下文与提示词</h2></div>
  <div class="stage-selector" role="group" aria-label="查看请求阶段">{#each stages as [id,label]}<Button variant={stage===id?'default':'ghost'} aria-pressed={stage===id} onclick={()=>stage=id}>{label}</Button>{/each}</div>
  <div class="context-layout"><div class="context-diagram">
   <div class="diagram-label"><Braces size={16} aria-hidden="true"/><span>消息顺序</span></div>
   <ol class="message-stack" aria-label="模型请求消息顺序">
    {#if stage==='character'}
     <li><span class="message-dot"></span><div><span class="role-badge">system</span><h3>角色卡创作规则</h3></div></li>
     <li><span class="message-dot"></span><div><span class="role-badge">user</span><h3>生成要求与草稿</h3></div></li>
    {:else if stage==='summary'}
     <li><span class="message-dot"></span><div><span class="role-badge">user / assistant</span><h3>已有记忆与源剧情</h3></div></li>
     <li><span class="message-dot"></span><div><span class="role-badge">user</span><h3>压缩任务</h3></div></li>
    {:else}
     <li><span class="message-dot"></span><div><span class="role-badge">system</span><h3>系统提示词</h3><ol class="system-parts">{#each systemParts as part}<li>{part}</li>{/each}</ol></div></li>
     <li><span class="message-dot"></span><div><span class="role-badge">user / assistant</span><h3>有效历史</h3></div></li>
     <li><span class="message-dot"></span><div><span class="role-badge">user</span><h3>当前状态与目标<span class="optional">非空时</span></h3></div></li>
     <li><span class="message-dot"></span><div><span class="role-badge">user</span><h3>用户输入</h3></div></li>
     {#if stage==='tools'||stage==='director'}
      <li><span class="message-dot"></span><div><span class="role-badge">assistant</span><h3>工具调用<span class="optional">有调用时</span></h3></div></li>
      <li><span class="message-dot"></span><div><span class="role-badge">tool</span><h3>工具结果<span class="optional">有调用时</span></h3></div></li>
     {/if}
     {#if stage==='director'}
      <li><span class="message-dot"></span><div><span class="role-badge">assistant</span><h3>正文</h3></div></li>
      <li><span class="message-dot"></span><div><span class="role-badge">user</span><h3>候选任务 + 最新状态</h3></div></li>
     {/if}
    {/if}
   </ol>
   {#if stage==='summary'}<p class="muted">模型目录缺少容量时先按 32,768 tokens 估算。服务返回明确上限后，酒馆会修正容量，压缩历史后重试。也可用 /compress 手动压缩，原文仍可导出。</p>{/if}
   {#if stage==='director'}<p class="muted">生成候选时可以直接发送下一条消息。酒馆会跳过候选，保留已完成的正文与状态。</p>{/if}

  </div>
  <div class="prompt-editor" aria-labelledby="prompt-title">
   <div class="editor-head"><h3 id="prompt-title">{stages.find(s=>s[0]===stage)?.[1]}提示词</h3></div>
   {#if error}<Notice variant="error">{error}{#if !configuration}<Button variant="outline" onclick={load}>重试</Button>{/if}</Notice>{/if}
   {#if loading}<LoadingPlaceholder/>{:else if draft&&configuration}
    {#if stage==='body'&&personal}
     <form class="personal-prompt" onsubmit={e=>{e.preventDefault();void savePersonal();}} oninput={()=>personalSaved=false}>
      <label for="personal-system">我的系统提示词 · 新会话</label><textarea id="personal-system" bind:value={personalPrompt} rows="6" required disabled={personalSaving}></textarea>
      <div class="editor-actions"><Button type="submit" disabled={personalSaving||personalPrompt===personal.systemPrompt}>{#if personalSaving}<Spinner/>{:else if personalSaved}<Check size={16} aria-hidden="true"/>{/if}保存系统提示词</Button><Button type="button" variant="ghost" disabled={personalSaving} onclick={()=>{personalPrompt=configuration!.texts.systemTemplate;personalSaved=false;}}>使用默认模板</Button>{#if personalSaved}<span class="sr-only" role="status">已保存</span>{/if}</div>
     </form>
    {/if}
    <form onsubmit={e=>{e.preventDefault();void save();}} oninput={()=>saved=false}>
     <div class="editor-head"><h3>应用提示词</h3></div>
     {#each stagePrompts[stage] as key}<div class="prompt-field"><div class="field-head"><label for={`prompt-${key}`}>{PROMPT_LABELS[key]}</label><span class="role-badge">{promptRole(key)}</span></div>
      {#if configuration.admin}<textarea id={`prompt-${key}`} bind:value={draft[key]} rows={key==='tools'||key==='director'?8:TOOL_PROMPT_KEYS.includes(key as typeof TOOL_PROMPT_KEYS[number])?3:5} required disabled={saving}></textarea>{:else}<pre>{draft[key]}</pre>{/if}
     </div>{/each}
     {#if configuration.admin}<div class="editor-actions"><Button type="submit" disabled={saving||!dirty}>{#if saving}<Spinner/>{:else if saved}<Check size={16} aria-hidden="true"/>{/if}保存提示词</Button>{#if saved}<span class="sr-only" role="status">已保存</span>{/if}</div>{/if}
    </form>

   {/if}
  </div>
  </div>
 </section>


</div>

<style>
 .about { max-width: 1040px; margin-inline: auto; }
 .about-head, .editor-head, .field-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
 .about-head, .editor-head { margin-bottom: 20px; }
 .back-link { display: inline-flex; gap: 8px; align-items: center; min-height: 44px; color: var(--muted-foreground); }
 .back-link:is(:hover,:focus-visible) { color: var(--selection-ink); }
 .about section { margin-top: 28px; }
 .about-section-head, .diagram-label { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
 .section-number, .journey-order, .role-badge { font: 12px/1.5 ui-monospace, monospace; font-variant-numeric: tabular-nums; }
 .section-number { color: var(--selection-ink); }
 .journey, .context-diagram, .prompt-editor { border-radius: 12px; background: var(--card); }
 .journey { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); }
 .journey > li { position: relative; padding: 24px 20px; min-width: 0; }
 .journey > li + li { border-left: 1px solid var(--border); }
 .journey-icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 8px; background: var(--selection-paper); color: var(--selection-ink); margin-bottom: 16px; }
 .journey-order { position: absolute; right: 20px; top: 36px; color: var(--muted-foreground); }
 .journey p, .storage-note, .system-parts, .context-diagram p { font-size: 13px; line-height: 1.65; color: var(--muted-foreground); overflow-wrap: anywhere; }
 .journey p { margin-top: 8px; }
 .journey :global(.journey-arrow) { position: absolute; right: -10px; top: 36px; background: var(--card); color: var(--muted-foreground); z-index: 1; }
 .storage-note { display: flex; flex-wrap: wrap; gap: 8px 24px; padding-block: 16px; }
 .storage-note strong { color: var(--foreground); margin-right: 8px; font-weight: 500; }
 .stage-selector { display: flex; gap: 4px; margin-bottom: 16px; padding: 4px; border-radius: 12px; background: var(--card); width: fit-content; }
 .stage-selector :global(button) { min-width: 64px; font-size: 13px; }
 .context-layout { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 24px; align-items: start; }
 .context-diagram, .prompt-editor { padding: 24px; min-width: 0; }
 .diagram-label { font-weight: 600; gap: 8px; }
 .message-stack > li { position: relative; display: grid; grid-template-columns: 12px minmax(0,1fr); gap: 12px; padding-bottom: 20px; }
 .message-stack > li:not(:last-child)::before { content: ''; position: absolute; top: 16px; bottom: 0; left: 5px; border-left: 1px solid var(--border); }
 .message-stack > li:last-child { padding-bottom: 8px; }
 .message-dot { margin-top: 6px; width: 11px; height: 11px; border: 2px solid var(--selection-ink); border-radius: 50%; background: var(--card); }
 .role-badge { display: inline-block; padding: 2px 6px; border-radius: 4px; background: var(--muted); color: var(--muted-foreground); white-space: nowrap; }
 .optional { font-size: 12px; font-weight: 400; color: var(--muted-foreground); margin-left: 8px; }
 .message-stack h3 { margin-top: 8px; }
 .system-parts { margin-top: 8px; padding-left: 20px; }
 .system-parts li { padding-block: 4px; }
 .personal-prompt { padding-bottom: 24px; margin-bottom: 24px; border-bottom: 1px solid var(--border); }
 .personal-prompt > label, .field-head label { font-size: 13px; font-weight: 500; }
 .personal-prompt > label { display: block; margin-bottom: 8px; }
 .prompt-field + .prompt-field { margin-top: 20px; }
 .field-head { margin-bottom: 8px; flex-wrap: wrap; gap: 8px; }
 .prompt-editor textarea { font-size: 14px; line-height: 1.65; min-height: 120px; }
 .editor-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
 pre { white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.7 ui-monospace, "PingFang SC", "Noto Sans CJK SC", monospace; padding: 16px; background: var(--muted); border-radius: 8px; }
 @media (max-width: 1050px) {
   .context-layout { gap: 16px; }
   .journey > li, .context-diagram, .prompt-editor { padding: 16px; }
   .journey-order { right: 16px; top: 28px; }
   .journey :global(.journey-arrow) { top: 28px; }
 }
 @media (max-width: 900px) {
   .context-layout { grid-template-columns: minmax(0,1fr); }
   .journey { grid-template-columns: repeat(2,minmax(0,1fr)); }
   .journey > li:nth-child(3) { border-left: 0; }
   .journey > li:nth-child(n+3) { border-top: 1px solid var(--border); }
   .journey :global(.journey-arrow) { display: none; }
   .journey-icon { margin-bottom: 12px; }
   .about > h1 { font-size: 24px; }
   .stage-selector { display: grid; grid-template-columns: repeat(5,minmax(0,1fr)); width: 100%; }
   .stage-selector :global(button) { min-width: 44px; padding-inline: 4px; }
   .prompt-editor textarea { font-size: 16px; }
 }
</style>
