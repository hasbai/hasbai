<script lang="ts">
 import ConversationRecords from '../lib/ConversationRecords.svelte';
 import Avatar from '../lib/Avatar.svelte';
 import AppearanceSettings from '../lib/AppearanceSettings.svelte';
 import { useImage } from '../local/media.svelte';
 import { messageActivities } from '../../shared/activity-order';
 import LoadingPlaceholder from "../lib/LoadingPlaceholder.svelte";
 import { MediaQuery } from "svelte/reactivity";
 const desktop=new MediaQuery("(min-width: 641px)");
 import { trackLoading } from "@hasbai/ui/progress";
 import { Notice } from '@hasbai/ui/notice';
 import { onMount, onDestroy, tick } from 'svelte';import { Button } from '@hasbai/ui/button';import * as Dialog from '@hasbai/ui/dialog';
 import { MessageCircle, ArrowUp, Copy, Check, Square, RefreshCw, Pencil, Archive, Cloud, Trash2, SlidersHorizontal, ChevronLeft, ArrowUpRight } from '@lucide/svelte';
 import * as Popover from '@hasbai/ui/popover';
 import { generationNotice } from '../../shared/outcomes';
 import type { Api } from '../lib/api';import type { Message, Session, Worldbook, ModelOption } from '../../shared/types';import Confirm from '../lib/Confirm.svelte';import GenerationSettings from '../lib/GenerationSettings.svelte';
 import AgentActivities from '../lib/AgentActivities.svelte';
 import { directCommand, userPrompt } from '../../shared/commands';
 import { estimateTokens } from '../../shared/prompt';
 import type { AgentActivity, ContextUsage, SessionDetail, GenerationProgress } from '../../shared/types';
 import { DEFAULT_SETTINGS } from '../../shared/types';
 let {api,initialId='',collapsed=false,onlibrary}:{api:Api;initialId?:string;collapsed?:boolean;onlibrary:()=>void}=$props();
 let text=$state('');
 let modelProgress=$state<GenerationProgress>();
 let commandRunning=$state(false);
 let activities=$state<AgentActivity[]>([]),context=$state<ContextUsage>(),commandOpen=$state(false),commandIndex=$state(-1),deleteMessage=$state<Message>(),messageDeleteOpen=$state(false);
 const commands=[{id:'compress',label:'/compress',description:'压缩全部对话上下文'},{id:'ooc',label:'/ooc',description:'本行写系统指令，换行写对白'},{id:'status',label:'/status',description:'查看状态与上下文'}] as const;
 let availableCommands=$derived(commands.filter(c=>!text.trim().startsWith('/')||c.label.startsWith(text.trim())));
 let usedTokens=$derived((context?.estimatedTokens??0)+Math.ceil(estimateTokens(userPrompt(text))*(context?.inputRatio??1.2))+(text.trim()?8:0));
 let percent=$derived(context?.contextTokens?Math.round(usedTokens/context.contextTokens*100):null);
 let byMessage=$derived.by(()=>{
  const groups=new Map<string|null,AgentActivity[]>();
  for(const activity of activities){
   const group=groups.get(activity.messageId);
   if(group)group.push(activity);else groups.set(activity.messageId,[activity]);
  }
  return groups;
 });
 let commandRecords=$derived(byMessage.get(null)??[]);
 let systemTemplate=$state(DEFAULT_SETTINGS.systemPrompt);
 let models=$state<ModelOption[]>([]),candidatePending=$state(''),copied=$state('');
 let input=$state<HTMLTextAreaElement>();
 $effect(()=>{text;if(input){input.style.height='0px';input.style.height=Math.min(input.scrollHeight,200)+'px';}});
 let copyTimer:ReturnType<typeof setTimeout>|undefined;
 async function copyMessage(m:Message){try{await navigator.clipboard.writeText(m.content);copied=m.id;if(copyTimer)clearTimeout(copyTimer);copyTimer=setTimeout(()=>{if(alive&&copied===m.id)copied='';},2000);}catch{error='复制失败，请重试';}}
 let backgroundFailed=$state('');
 let backgroundRefresh=$state(false);
 let sessions=$state<Session[]>([]),active=$state<Session>(),messages=$state<Message[]>([]),loading=$state(true),error=$state(''),busy=$state(false),generating=$state(false),mobileList=$state(true),config=$state(false),configDraft=$state<Session>(),books=$state<Worldbook[]>([]),edit=$state(false),editMessage=$state<Message>(),editText=$state(''),deleteOpen=$state(false);let abort:AbortController|undefined;let log=$state<HTMLDivElement>();let alive=true;let revision=$state<number>();let selectionVersion=0;let generationId='';let composing=false;let poll:ReturnType<typeof setTimeout>|undefined;
 let records=$state<'local'|'cloud'>(), showArchive=$state(false);
 let archivedCount=$derived(sessions.filter(s=>s.archived).length);
 let visible=$derived(sessions.filter(s=>!!s.archived===(showArchive && archivedCount>0)));
 async function archived(entry:Session){
  records=undefined;
  sessions=[entry,...sessions.filter(s=>s.id!==entry.id)];
  showArchive=!!entry.archived;
  await select(entry.id);
 }
 async function restored(entry:Session){
  records=undefined;
  sessions=[entry,...sessions];
  showArchive=false;
  if(!text)await select(entry.id);
 }
 const portrait=useImage(() => active?.portraitImageId, 'portrait');
 const portraitUrl=$derived(portrait.url);
 onMount(()=>{void load();});onDestroy(()=>{alive=false;selectionVersion++;abort?.abort();if(poll)clearTimeout(poll);if(copyTimer)clearTimeout(copyTimer);});
 async function load(){loading=true;error='';try{sessions=(await api.request<{sessions:Session[]}>('sessions')).sessions;if(initialId && visible.some(s=>s.id===initialId))await select(initialId);}catch(e){error=(e as Error).message;}finally{loading=false;}}
 function pollGeneration(id:string,version:number){
  poll=setTimeout(async()=>{
   if(!alive||active?.id!==id||version!==selectionVersion)return;
   const state=await api.request<{generationId:string|null}>('sessions/'+id+'/generation').catch(()=>null);
   if(!alive||active?.id!==id||version!==selectionVersion)return;
   if(state?.generationId===generationId){
    error='';
    pollGeneration(id,version);
   }
   else await select(id,true);
  },1200);
 }
 async function select(id:string,silent=false){
  if(generating)return;
  const changed=active?.id!==id,version=++selectionVersion;
  busy=true;backgroundRefresh=silent;
  if(changed){modelProgress=undefined;copied='';if(copyTimer){clearTimeout(copyTimer);copyTimer=undefined;}}
  candidatePending='';error='';
  try{
   const d=await api.request<SessionDetail>('sessions/'+id);
   if(!alive||version!==selectionVersion)return;
   const readingTop=log?.scrollTop??0;
   active={...d.session,settings:{...DEFAULT_SETTINGS,...d.session.settings}};
   revision=d.revision;messages=d.messages;activities=d.activities??[];context=d.context;generationId=d.session.generationId??'';
   if(poll)clearTimeout(poll);
   if(generationId&&!generating)pollGeneration(id,version);
   mobileList=false;await tick();
   if(alive&&version===selectionVersion&&log)log.scrollTop=changed?log.scrollHeight:readingTop;
  }catch(e){if(alive&&version===selectionVersion)error=(e as Error).message;}
  finally{if(alive&&version===selectionVersion){busy=false;backgroundRefresh=false;}}
 }
 function keydown(e:KeyboardEvent){
  if(e.isComposing||composing||e.keyCode===229)return;
  if(e.key==='Escape'){commandOpen=false;commandIndex=-1;return;}
  if(commandOpen&&availableCommands.length&&(e.key==='ArrowDown'||e.key==='ArrowUp')){e.preventDefault();commandIndex=(commandIndex+(e.key==='ArrowDown'?1:-1)+availableCommands.length)%availableCommands.length;return;}
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();if(commandOpen&&commandIndex>=0){void chooseCommand(availableCommands[commandIndex].id);return;}void send();}
 }
 async function chooseCommand(command:'compress'|'status'|'ooc'){
  commandOpen=false;commandIndex=-1;
  if(command==='ooc'){text='/ooc '+(text.startsWith('/')?'':'\n'+text);await tick();input?.focus();input?.setSelectionRange(5,5);return;}
  await runCommand(command,false);
 }
 async function runCommand(command:'compress'|'status',fromText=true){
  if(!active||busy||generating||active.generationId)return;
  const sessionId=active.id,original=text;busy=true;commandRunning=true;commandOpen=false;error='';if(fromText)text='';
  try{await api.request('sessions/'+sessionId+'/command','POST',{requestId:crypto.randomUUID(),content:'/'+command});await select(sessionId);}
  catch(e){error=(e as Error).message;if(fromText)text=original;}finally{busy=false;commandRunning=false;}
 }
 let sendingId='',canSkip=$state(false),queued=$state('');
 let canSendNext=$derived(!!candidatePending&&canSkip&&!!text.trim()&&!queued&&!directCommand(text));
 async function send(regenerate=false,candidate?:{messageId:string;content:string},target?:Message){
  if(!active||busy)return;
  if(generating&&canSendNext&&!regenerate&&!candidate){
   const current=generationId;
   queued=text;text='';
   try{await api.request('sessions/'+active.id+'/skip-candidates','POST',{generationId:current});}
   catch(e){if(alive&&generationId===current){text=queued;queued='';error=(e as Error).message;}}
   return;
  }
  const content=candidate?.content??text;
  if(generating||active.generationId||(!regenerate&&!content.trim()))return;
  const last=messages.at(-1);
  if(candidate&&(last?.id!==candidate.messageId||!last.candidates?.includes(candidate.content)))return;
  const command=!regenerate&&!candidate?directCommand(text):null;
  if(command){await runCommand(command);return;}
  commandOpen=false;commandIndex=-1;error='';modelProgress=undefined;generating=true;canSkip=false;
  const controller=new AbortController();abort=controller;
  const requestId=crypto.randomUUID(),sessionId=active.id;
  sendingId=requestId;candidatePending='';
  let pending='',aligned=false,completed=false;
  if(!regenerate){
   if(!candidate)text='';
   messages.push({id:requestId,role:'user',content:content.trim(),status:'pending',ordinal:(last?.ordinal??-1)+1,requestId,createdAt:Date.now()});
  }
  try{await api.generate(sessionId,{revision,requestId,content,regenerate,...(target?{messageId:target.id}:{})},e=>{
   if(!alive||active?.id!==sessionId)return;
   if(e.type==='start'){
    pending=e.messageId;generationId=pending;active.generationId=pending;
    canSkip=e.previousRevision!==undefined;
    aligned=canSkip&&e.previousRevision===revision&&(regenerate||!!e.user);
    if(!regenerate){
     const index=messages.length-1;
     messages[index]=e.user??{...messages[index],status:'completed'};
    }else{
     const selected=target??last;
     if(selected){messages=messages.filter(m=>m.ordinal<selected.ordinal||(selected.role==='user'&&m.id===selected.id));activities=activities.filter(a=>a.ordinal<selected.ordinal);}
    }
    messages.push({id:pending,role:'assistant',content:'',status:'pending',ordinal:(messages.at(-1)?.ordinal??-1)+1,requestId,createdAt:Date.now()});
   }
   if(e.type==='activity'){
    const index=activities.findIndex(a=>a.id===e.activity.id);
    if(index<0)activities.push(e.activity);else activities[index]=e.activity;
   }
   if(e.type==='context')context=e.context;
   if(e.type==='progress')modelProgress=e.phase===null?undefined:{messageId:e.messageId,target:e.target,phase:e.phase,reasoning:(e.phase==='prefill'?'':modelProgress?.reasoning??'')+(e.text??'')};
   if(e.type==='delta'){
    const reply=messages.at(-1);
    if(reply?.id===pending)reply.content+=e.text;
   }
   if(e.type==='candidates_pending'){candidatePending=e.messageId;modelProgress=undefined;}
   if(e.type==='error')error=e.message;
   if(e.type==='done'&&e.message.id===pending){
    messages[messages.length-1]=e.message;
    if(e.message.status==='completed'||error===generationNotice(e.message.finishReason))error='';
    completed=e.message.status==='completed'&&e.message.finishReason==='stop';
    if(completed&&aligned&&e.updatedAt!==undefined&&e.revision!==undefined){
     revision=e.revision;active.updatedAt=e.updatedAt;
     sessions=[{...active,generationId:null},...sessions.filter(s=>s.id!==sessionId)];
    }else aligned=false;
   }
  },controller.signal);}catch(e){
   if(alive&&!controller.signal.aborted){error=(e as Error).message;if(!pending&&!regenerate&&!candidate)text=text?content+'\n'+text:content;}
  }finally{
   if(alive&&active?.id===sessionId){
    generating=false;modelProgress=undefined;candidatePending='';generationId='';sendingId='';active.generationId=null;
    if(!pending&&!regenerate&&messages.at(-1)?.id===requestId)messages.pop();
    const next=queued;queued='';if(next)text=next;
    if(!completed||!aligned){
     const failure=error;await select(sessionId,true);
     if(alive&&active?.id===sessionId&&failure)error=failure;
    }
    if(alive&&active?.id===sessionId&&next&&completed&&text===next&&!error)void send();
   }
  }
 }
 async function stop(){
  if(!active||(!generationId&&!sendingId))return;
  const controller=abort,id=active.id,requestId=sendingId;
  error='';
  try{
   await api.request('sessions/'+id+'/stop','POST',generationId?{generationId}:{requestId});
   if(!alive||active?.id!==id||requestId!==sendingId)return;
   if(generating)controller?.abort();else await select(id);
  }catch(e){if(alive&&active?.id===id&&requestId===sendingId)error=(e as Error).message;}
 }
 async function openConfig(){if(!active)return;busy=true;error='';try{const [b,m,p]=await Promise.all([api.request<{worldbooks:Worldbook[]}>('worldbooks'),api.request<{models:ModelOption[]}>('models'),api.request<{texts:{systemTemplate:string}}>('prompts')]);books=b.worldbooks;models=m.models;systemTemplate=p.texts.systemTemplate;configDraft=structuredClone($state.snapshot(active));config=true;}catch(e){error=(e as Error).message;}finally{busy=false;}}
 async function saveConfig(){if(!active||!configDraft)return;busy=true;error='';try{const updated=await api.request<Session>('sessions/'+active.id,'PATCH',{revision,title:configDraft.title,settings:configDraft.settings,bookIds:configDraft.bookIds});sessions=sessions.map(s=>s.id===updated.id?updated:s);active={...active,...updated,avatarImageId:updated.avatarImageId??active.avatarImageId,portraitImageId:updated.portraitImageId??active.portraitImageId};config=false;await select(active.id);}catch(e){error=(e as Error).message;}finally{busy=false;}}
 async function saveEdit(){if(!active||!editMessage)return;busy=true;error='';try{await api.request('sessions/'+active.id+'/messages','PATCH',{revision,messageId:editMessage.id,content:editText});edit=false;await select(active.id);}catch(e){error=(e as Error).message;}finally{busy=false;}}
 async function removeMessage(){if(!active||!deleteMessage)return;busy=true;error='';try{await api.request('sessions/'+active.id+'/messages','DELETE',{revision,messageId:deleteMessage.id});deleteMessage=undefined;messageDeleteOpen=false;await select(active.id);}catch(e){error=(e as Error).message;}finally{busy=false;}}
 async function remove(){if(!active)return;busy=true;error='';try{await api.request('sessions/'+active.id,'DELETE',{revision});sessions=sessions.filter(s=>s.id!==active!.id);active=undefined;messages=[];deleteOpen=false;mobileList=true;}catch(e){error=(e as Error).message;}finally{busy=false;}}
 function toggleBook(id:string,checked:boolean){if(configDraft)configDraft.bookIds=checked?[...configDraft.bookIds,id]:configDraft.bookIds.filter(i=>i!==id);}
 trackLoading(()=>loading||busy&&!backgroundRefresh&&!commandRunning);
</script>
<div class="chat-workspace" class:show-list={mobileList} class:nav-collapsed={collapsed}>
 <aside id="conversation-navigation" class="conversation-list" inert={collapsed&&desktop.current}>
  <div class="list-heading">
    <h1>{showArchive && archivedCount ? '已归档' : '对话'} <span class="count">{visible.length}</span></h1>
    <div class="record-actions">
      <Button variant="ghost" size="icon" title="云端备份" aria-label="云端备份" disabled={loading||busy||generating} onclick={()=>records='cloud'}><Cloud size={18}/></Button>
      <Button variant="ghost" size="icon" aria-label="新建对话" onclick={onlibrary}><MessageCircle size={18}/></Button>
    </div>
  </div>
  {#if archivedCount}
    <Button class="archive-toggle" variant={showArchive?'secondary':'ghost'} disabled={busy||generating} onclick={()=>showArchive=!showArchive}>
      {#if showArchive}<ChevronLeft size={16}/>返回对话{:else}<Archive size={16}/>已归档（{archivedCount}）{/if}
    </Button>
  {/if}
  {#if error&&!active}<Notice variant="error">{error}<Button variant="outline" onclick={load}>重试</Button></Notice>{/if}{#if loading}<LoadingPlaceholder layout="list"/>{/if}{#each visible as s(s.id)}<button class="conversation" aria-current={active?.id===s.id?'page':undefined} disabled={generating||busy} onclick={()=>select(s.id)}><strong>{s.title}</strong><span>{s.characterName}</span></button>{/each}{#if !loading&&!sessions.length}<div class="conversation-empty"><Button variant="outline" onclick={onlibrary}>选择角色</Button></div>{/if}</aside>
 <section class="chat-main" aria-label="角色对话">
  {#if active}<header class="chat-header"><div class="chat-header-identity"><Button class="mobile-back" variant="ghost" size="icon" aria-label="返回会话列表" disabled={generating} onclick={()=>mobileList=true}><ChevronLeft size={18}/></Button><span class="chat-character-avatar"><Avatar imageId={active.avatarImageId} name={active.characterName}/></span><div class="chat-header-title"><h2>{active.title}</h2>{#if active.title!==active.characterName}<span class="muted">{active.characterName}</span>{/if}</div></div><div class="chat-header-actions"><Button variant="ghost" size="icon" aria-label="会话设置" disabled={generating||busy||!!active.generationId} onclick={openConfig}><SlidersHorizontal size={18}/></Button><Button variant="ghost" size="icon" title="对话记录" aria-label="对话记录" disabled={generating||busy||!!active.generationId} onclick={()=>records='local'}><Archive size={18}/></Button><Button variant="ghost" size="icon" aria-label="删除会话" disabled={generating||busy||!!active.generationId} onclick={()=>deleteOpen=true}><Trash2 size={18}/></Button></div></header>
   {#if error}<Notice variant="error">{error}</Notice>{/if}
   <div class="chat-reading-area">
   {#if active.settings.characterBackground&&portraitUrl&&backgroundFailed!==portraitUrl}<img class="chat-portrait-background" src={portraitUrl} onerror={()=>backgroundFailed=portraitUrl} alt="" aria-hidden="true" style:opacity={active.settings.backgroundOpacity/100}/>{/if}
   <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll the reading region.) -->
   <div class="message-log" bind:this={log} role="log" tabindex="0" aria-label="消息历史" aria-live="off">
    <div class="reading-column">
     <AgentActivities activities={commandRecords.filter(a=>a.ordinal<(messages[0]?.ordinal??Infinity))}/>
     {#each messages as m,i(m.id)}
      {@const records=messageActivities(byMessage.get(m.id)??[],m.id)}
      <article class="message" class:from-user={m.role==='user'} aria-label={`${m.role==='user'?'你的消息':'角色回复'}，第 ${m.ordinal+1} 条`}>
       <div class="message-body">
        <AgentActivities activities={records.before} progress={m.status==='pending'&&modelProgress?.messageId===m.id&&modelProgress.target==='body'?modelProgress:undefined}/>
        {#if m.content}<p class="message-text">{m.content}</p>{/if}
        <AgentActivities activities={records.after} progress={m.status==='pending'&&modelProgress?.messageId===m.id&&modelProgress.target==='director'?modelProgress:undefined}/>
        {#if m.status==='error'||m.status==='aborted'}
         <div class="message-outcome" role="status"><span>{m.finishReason?generationNotice(m.finishReason):m.status==='aborted'?'已停止生成':'生成失败，请重试'}</span>
         </div>
        {/if}
        {#if m.status!=='pending'}
         <div class="message-tools" class:user-tools={m.role==='user'}>
          {#if m.role==='assistant'&&m.content}<Button variant="ghost" size="icon" aria-label={copied===m.id?'已复制回复':'复制回复'} onclick={()=>copyMessage(m)}>{#if copied===m.id}<Check size={16} aria-hidden="true"/>{:else}<Copy size={16} aria-hidden="true"/>{/if}</Button>{/if}
          <Button class="message-edit" variant="ghost" size="icon" aria-label={`编辑第 ${m.ordinal+1} 条消息`} disabled={generating||busy||!!active.generationId} onclick={()=>{editMessage=m;editText=m.content;edit=true;}}><Pencil size={16} aria-hidden="true"/></Button>
          <Button variant="ghost" size="icon" aria-label={`删除第 ${m.ordinal+1} 条消息`} disabled={generating||busy||!!active.generationId} onclick={()=>{deleteMessage=m;messageDeleteOpen=true;}}><Trash2 size={16} aria-hidden="true"/></Button>
          {#if m.role==='user'||m.role==='assistant'}
           <Button variant="ghost" size="icon" aria-label={m.id===messages.at(-1)?.id?'重新生成':`重新生成第 ${m.ordinal+1} 条消息`} disabled={generating||busy||!!active.generationId} onclick={()=>send(true,undefined,m)}><RefreshCw size={16} aria-hidden="true"/></Button>
          {/if}
         </div>
        {/if}
        {#if m.role==='assistant'&&m.id===messages.at(-1)?.id}
         {#if candidatePending===m.id&&m.status==='pending'}<div class="candidate-wait" role="status"><span class="sr-only">Director · 正在生成下一步</span><div class="candidate-skeleton"></div></div>
         {:else if m.status==='completed'&&m.candidates?.length&&!generating&&!active.generationId}
          <section class="next-directions" aria-label="接下来"><h3>接下来</h3><div class="candidate-list">{#each m.candidates.slice(0,3) as candidate}<button type="button" class="candidate-button" disabled={busy} onclick={()=>send(false,{messageId:m.id,content:candidate})}><span>{candidate}</span><ArrowUpRight size={16} aria-hidden="true"/></button>{/each}</div></section>
         {/if}
        {/if}
       </div>
      </article>
      <AgentActivities activities={commandRecords.filter(a=>a.ordinal>=m.ordinal&&a.ordinal<(messages[i+1]?.ordinal??Infinity))}/>
     {/each}
    </div>
   </div>
   </div>
   <form class="composer" onsubmit={e=>{e.preventDefault();void send();}}>
    <div class="composer-wrap">
    {#if commandOpen&&availableCommands.length&&!generating&&!active.generationId}<div class="command-menu" id="composer-commands" role="listbox" aria-label="可用命令">{#each availableCommands as command,i}<button id={`command-${command.id}`} role="option" aria-selected={commandIndex===i} type="button" onpointerdown={e=>e.preventDefault()} onclick={()=>chooseCommand(command.id)}><strong>{command.label}</strong><span>{command.description}</span></button>{/each}</div>{/if}
    <div class="composer-inner">
     <label class="sr-only" for="message-input">发送消息</label>
     <textarea id="message-input" bind:this={input} bind:value={text} placeholder="写下你的行动或对白…" rows="1" maxlength={24000} disabled={(busy&&!generating)||!!queued} role="combobox" aria-expanded={commandOpen&&availableCommands.length>0} aria-controls="composer-commands" aria-autocomplete="list" aria-activedescendant={commandIndex>=0&&availableCommands[commandIndex]?`command-${availableCommands[commandIndex].id}`:undefined} onfocus={()=>{commandOpen=true;commandIndex=-1;}} onclick={()=>commandOpen=true} oninput={()=>{commandOpen=text.trim().startsWith('/')||!text.trim();commandIndex=-1;}} onblur={e=>{if(!(e.relatedTarget instanceof HTMLElement)||!e.relatedTarget.closest('.command-menu'))commandOpen=false;}} oncompositionstart={()=>composing=true} oncompositionend={()=>composing=false} onkeydown={keydown}></textarea>
     {#if context}<Popover.Root><Popover.Trigger class={percent!==null&&percent>=90?'context-trigger context-warn':'context-trigger'} aria-label="上下文占用"><span class="context-ring" aria-hidden="true" style={`--usage:${Math.min(100,percent??0)}%`}></span><span>{percent===null?'—':percent+'%'}</span></Popover.Trigger><Popover.Content trapFocus={false} side="top" align="end" class="context-details" onOpenAutoFocus={e=>e.preventDefault()} onCloseAutoFocus={e=>{if(document.activeElement===input)e.preventDefault();}}><Popover.Title role="heading" aria-level={2}>上下文占用</Popover.Title><p class="context-count">{usedTokens.toLocaleString()} / {context.contextTokens?.toLocaleString()??'—'} tokens</p></Popover.Content></Popover.Root>{/if}
     {#if canSendNext}<Button class="composer-submit" type="submit" aria-label="发送"><ArrowUp class="size-5" size={20} aria-hidden="true"/></Button>{/if}
     {#if generating||active.generationId}<Button class="composer-submit" type="button" aria-label="停止" onclick={stop}><Square size={18} fill="currentColor" aria-hidden="true"/></Button>
     {:else}<Button class="composer-submit" type="submit" aria-label="发送" disabled={!text.trim()||busy}><ArrowUp class="size-5" size={20} aria-hidden="true"/></Button>{/if}
    </div>

    </div>
   </form>
  {:else}<div class="empty chat-empty"><MessageCircle size={36}/><h2>暂无对话</h2><Button onclick={onlibrary}>选择角色</Button></div>{/if}
 </section>
</div>
<Dialog.Root bind:open={config}><Dialog.Content class="session-settings-dialog"><Dialog.Header><Dialog.Title>会话设置</Dialog.Title></Dialog.Header>{#if configDraft}<div class="stack detail-body"><div class="field"><label for="session-title">会话名称</label><input id="session-title" bind:value={configDraft.title} maxlength="120"/></div><AppearanceSettings bind:settings={configDraft.settings} disabled={busy} scope="当前会话" id="session-appearance" hasPortrait={!!active?.portraitImageId}/><GenerationSettings bind:settings={configDraft.settings} {models} disabled={busy} scope="当前会话" id="session"/><section class="settings-section" aria-labelledby="session-identity-heading"><div class="section-heading"><div><h2 id="session-identity-heading">角色设定</h2></div><span class="scope-badge">当前会话</span></div><div class="field"><label for="session-name">你的名字</label><input id="session-name" bind:value={configDraft.settings.userName} maxlength="80"/></div><div class="field"><label for="session-persona">你的角色设定</label><textarea id="session-persona" bind:value={configDraft.settings.persona} rows="4" maxlength="12000"></textarea></div><div class="field"><div class="field-heading"><label for="session-system-prompt">System Prompt</label><Button type="button" variant="ghost" disabled={busy} onclick={()=>{if(configDraft)configDraft.settings.systemPrompt=systemTemplate;}}>恢复默认提示</Button></div><textarea id="session-system-prompt" bind:value={configDraft.settings.systemPrompt} rows="4"></textarea></div></section><section class="settings-section" aria-labelledby="session-books-heading"><div class="section-heading"><div><h2 id="session-books-heading">世界书</h2></div><span class="scope-badge">当前会话</span></div>{#each books as b}<label class="checkbox-row"><input type="checkbox" disabled={!b.enabled} checked={configDraft.bookIds.includes(b.id)} onchange={e=>toggleBook(b.id,e.currentTarget.checked)}/>{b.name}<span class="muted">{b.enabled?`${b.count} 条`:'已停用'}</span></label>{/each}{#if !books.length}<p class="muted">暂无可用世界书</p>{/if}</section></div>{/if}{#if error}<Notice variant="error">{error}</Notice>{/if}<Dialog.Footer><Button variant="outline" disabled={busy} onclick={()=>config=false}>取消</Button><Button disabled={busy} onclick={saveConfig}>保存</Button></Dialog.Footer></Dialog.Content></Dialog.Root>
<Dialog.Root bind:open={edit}><Dialog.Content><Dialog.Header><Dialog.Title>编辑消息</Dialog.Title></Dialog.Header><label for="edit-message">消息内容</label><textarea id="edit-message" bind:value={editText} rows="10" maxlength="24000"></textarea>{#if error}<Notice variant="error">{error}</Notice>{/if}<Dialog.Footer><Button variant="outline" disabled={busy} onclick={()=>edit=false}>取消</Button><Button disabled={busy||!editText.trim()} onclick={saveEdit}>保存并删除后续</Button></Dialog.Footer></Dialog.Content></Dialog.Root>
{#if records}
 <ConversationRecords {api} session={records==='local'?active:undefined} {revision} count={messages.length}
   onclose={()=>records=undefined} onarchive={archived} onrestore={restored}/>
{/if}
<Confirm bind:open={deleteOpen} title={`删除本机会话「${active?.title??''}」？云端备份会保留。`} {busy} onconfirm={remove}/>

<Confirm bind:open={messageDeleteOpen} title="删除此消息及后续全部消息？" {busy} onconfirm={removeMessage}/>

<style>
 .record-actions {display:flex;align-items:center;gap:4px;}
 .conversation-list :global(.archive-toggle) {width:100%;justify-content:flex-start;margin-bottom:8px;}
</style>
