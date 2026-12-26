import { characterCard, emptyCharacterDraft } from '../shared/character-draft';
import { GENERATION_DEFAULTS, DEFAULT_SYSTEM_PROMPT } from '../shared/types';
import { DEFAULT_PROMPTS } from '../shared/prompts';
import {test,expect,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
const raw={spec:'chara_card_v2',spec_version:'2.0',data:{name:'岚',description:'港城旅店的主人。她守着一盏长明的灯，等待远行的旅人。',personality:'冷静、敏锐，善于倾听。',scenario:'雨夜，北方港城的一间旅店。',first_mes:'门外传来脚步声。岚放下手中的书，望向你。\n「雨很大，进来坐坐吧。」',mes_example:'',system_prompt:'',post_history_instructions:'',alternate_greetings:['清晨，窗外的海风带来潮声。'],tags:['奇幻','旅店'],creator:'测试作者',extensions:{}}};
const character:import('../shared/types').Character={id:'c1',name:'岚',description:raw.data.description,creator:'测试作者',tags:['奇幻','旅店'],format:'V2',hasAvatar:false,source:'',sourceUrl:'',unsupported:[],card:raw};
const settings={userName:'旅人',persona:'一位从北方归来的旅人。',systemPrompt:'保持角色与故事连贯。',...GENERATION_DEFAULTS};
const book={id:'b1',name:'北境港城',enabled:true,count:2,raw:{name:'北境港城',entries:[{keys:['港城'],content:'港城的灯塔每晚亮起。',enabled:true},{keys:[],content:'故事发生在初秋。',constant:true,enabled:true}]},unsupported:[]};
const session={id:'s1',title:'港城的雨夜',characterName:'岚',updatedAt:1790990000000,settings,bookIds:['b1'],character:raw,generationId:null as string|null};
const greeting={id:'m1',role:'assistant',content:raw.data.first_mes,status:'completed',ordinal:0,requestId:null,createdAt:1790990000000};
async function startConversation(page:Page) {
 await page.getByRole('button',{name:'开始对话',exact:true}).click();
 await expect(page.getByRole('button',{name:/随机开场/})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('dialog').getByRole('button',{name:'开始对话',exact:true}).click();
 await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function fixture(page:Page,{empty=false,fail=false,delay=false,streamDelay=false,stopDelay=false,partial=false,long=false,promptAdmin=true,agent=false,telegram=false,media=false}={}) {
 let promptTexts={...DEFAULT_PROMPTS};let activities:Record<string,unknown>[]=[];let estimatedTokens=8250,coveredMessages=0;
 const current={...structuredClone(session),...(media?{characterId:'c1',avatarImageId:'c51f7180-6795-4a3a-8ec6-060ebc3fe98b',portraitImageId:'a51f7180-6795-4a3a-8ec6-060ebc3fe98b'}:{})};
 const cards=empty?[]:[structuredClone(character)],books=empty?[]:[structuredClone(book)],sessions=empty?[]:[structuredClone(current)];let messages:Record<string,unknown>[]=empty?[]:[structuredClone(greeting)];let pending='';let generationCount=0;let savedSettings=structuredClone(settings);if(long)messages=[{...greeting,content:Array.from({length:18},(_,i)=>`第${i+1}段。雨点敲着旅店的窗，岚整理好桌边的书，等待你的回答。`).join('\n\n')}];
 if(telegram)messages=[{...greeting,id:'telegram-input',role:'user',content:'@alice: 绷\n@alice: 骇人\n@bob: deepseek v3？',ordinal:0},{...greeting,id:'telegram-reply',content:'看到啦。你们刚才聊的是模型版本吧？',ordinal:1}];
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname,method=req.method();if(delay)return;
  if(fail){await route.fulfill({status:503,json:{message:'服务暂时不可用'}});return;}
  const multipart=req.headers()['content-type']?.includes('multipart/form-data')?await new Response(Uint8Array.from(req.postDataBuffer()!),{headers:{'Content-Type':req.headers()['content-type']}}).formData():null;
  const body=multipart?{card:JSON.parse(String(multipart.get('card')))}:req.headers()['content-type']?.includes('application/json')?req.postDataJSON()??{}:{};let data:unknown={ok:true};
  if(p==='/api/models')data={models:[{id:'dynamic/rp',provider:'dynamic',name:'RP 动态路由',available:true,contextTokens:16384,parameters:{topK:true,penalties:true,thinking:true,topKMax:1000}},{id:'custom-main/qwen3',name:'qwen3',provider:'main',available:true,contextTokens:32768,parameters:{topK:true,penalties:true,thinking:true,topKMax:1000}},{id:'custom-main/chat-b',name:'chat-b',provider:'main',available:true,contextTokens:null,parameters:{topK:true,penalties:true,thinking:true,topKMax:1000}},{id:'custom-labs/anthropic/claude-x',name:'anthropic/claude-x',provider:'labs',available:true,contextTokens:200000,parameters:{topK:true,penalties:true,thinking:true,topKMax:1000}}]};
  else if(p==='/api/prompts'){if(method==='PUT')promptTexts=body.texts;data={revision:'fixture',texts:promptTexts,admin:promptAdmin};}
  else if(p==='/api/settings'){if(method==='PUT')savedSettings=body;data=savedSettings;}
  else if(p==='/api/characters'&&method==='GET')data={characters:cards};
  else if(p==='/api/characters'&&method==='POST'){const uploaded=multipart?body.card:req.headers()['x-filename']?raw:req.postDataJSON();expect(uploaded).not.toBeNull();cards.push({...character,id:'c2',name:uploaded.data.name,description:uploaded.data.description,card:uploaded,hasAvatar:!!(multipart?.get('avatar')||multipart?.get('avatarImageId')),avatarImageId:String(multipart?.get('avatarImageId')||'')||undefined,portraitImageId:String(multipart?.get('portraitImageId')||'')||undefined});data=cards.at(-1);}
  else if(p==='/api/characters/c1'&&method==='PATCH'){Object.assign(cards[0],{card:body.card,name:body.card.data.name,hasAvatar:!!(multipart?.get('avatar')||multipart?.get('avatarImageId'))||cards[0].hasAvatar,avatarImageId:String(multipart?.get('avatarImageId')||cards[0].avatarImageId||'')||undefined,portraitImageId:String(multipart?.get('portraitImageId')||cards[0].portraitImageId||'')||undefined});data=cards[0];}
  else if(p==='/api/characters/c1'&&method==='DELETE')cards.splice(0,1);
  else if(p==='/api/characters/c1')data=cards[0];
  else if(p==='/api/discover')data={total:13,sort:url.searchParams.get('sort'),source:url.searchParams.get('source'),page:Number(url.searchParams.get('page')),hasMore:Number(url.searchParams.get('page'))===1,results:url.searchParams.get('q')==='无结果'?[]:[{id:'source1',name:'伊莲',description:'一位守护山间书库的学者。',creator:'G-reen',tags:['奇幻'],popularity:1240,createdAt:'2026-10-01T00:00:00Z',source:url.searchParams.get('source'),sourceUrl:'https://chub.ai/characters/test/role'}]};
  else if(p==='/api/install'){cards.push({...character,id:'installed',name:'伊莲'});data=cards.at(-1);}
  else if(p==='/api/worldbooks'&&method==='GET')data={worldbooks:books};
  else if(p==='/api/worldbooks'&&method==='POST'){books.push({...book,id:'b2'});data=books.at(-1);}
  else if(p==='/api/worldbooks/b1'&&method==='PATCH'){Object.assign(books[0],body);data=books[0];}
  else if(p==='/api/worldbooks/b1'&&method==='DELETE')books.splice(0,1);
  else if(p==='/api/sessions'&&method==='GET')data={sessions};
  else if(p==='/api/sessions'&&method==='POST'){data=current;sessions.splice(0,sessions.length,current);messages=[greeting];}
  else if(p==='/api/sessions/s1/generate'){
   pending='pending-'+(++generationCount);current.generationId=pending;const interrupted=partial&&generationCount===1;
   if(body.regenerate){const target=messages.find(m=>m.id===body.messageId)??messages.at(-1)!;messages=messages.filter(m=>Number(m.ordinal)<Number(target.ordinal)||(target.role==='user'&&m.id===target.id));activities=activities.filter(a=>Number(a.ordinal)<Number(target.ordinal));}
   const ordinal=Number(messages.at(-1)?.ordinal??-1)+1;
   if(!body.regenerate)messages.push({id:'user-'+generationCount,role:'user',content:body.content,status:'completed',ordinal,requestId:body.requestId,createdAt:1790990000001});
   const generated={id:pending,role:'assistant',content:(interrupted?'岚轻轻抬起头，':'岚把热茶放在桌上。\n「你从哪里来？」'),candidates:interrupted?[]:['我接过热茶，问她港城今晚有什么消息。','我走到窗边，看看雨中的港口。','我放下行囊，询问有没有安静的房间。'],status:interrupted?'error':'completed',finishReason:interrupted?'length':'stop',ordinal:body.regenerate?ordinal:ordinal+1,requestId:body.requestId,createdAt:1790990000002};messages.push(generated);
   const records:Record<string,unknown>[]=[{id:pending+':body',messageId:pending,ordinal:generated.ordinal,kind:'body',title:'对话生成',status:'completed',result:{characters:generated.content.length},createdAt:1790990000001},{id:pending+':director',messageId:pending,ordinal:generated.ordinal,kind:'director',title:'Director · 下一步',status:'completed',result:{candidates:generated.candidates},createdAt:1790990000002}];
   if(agent)records.splice(1,0,{id:pending+':tool',messageId:pending,ordinal:generated.ordinal,kind:'tool',title:'search_memory',status:'completed',input:{query:'港城'},result:[{text:'灯塔每晚亮起。',source:{bookId:'b1'}}],createdAt:1790990000001},{id:pending+':compression',messageId:pending,ordinal:generated.ordinal,kind:'compression',title:'压缩上下文',status:'completed',result:{summary:{text:'旅人来到雨夜的港城旅店。',covered:['m1']}},createdAt:1790990000001});activities.push(...records);
   const frames=[{type:'start',messageId:pending,requestId:body.requestId},{type:'delta',text:generated.content},...records.map(activity=>({type:'activity',activity}))];
   if(streamDelay){messages[messages.length-1]={...generated,status:'pending'};await route.fulfill({contentType:'text/event-stream',body:frames.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});return;}
   current.generationId=null;if(interrupted)frames.push({type:'error',message:'回复达到长度上限，内容已保存'} as never);frames.push({type:'done',message:generated} as never);await route.fulfill({contentType:'text/event-stream',body:frames.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});return;
  }
  else if(p==='/api/sessions/s1/generation')data={generationId:current.generationId};
  else if(p==='/api/sessions/s1/stop'){messages=messages.map(m=>m.id===pending?{...m,status:'aborted',finishReason:'stopped'}:m);if(stopDelay)setTimeout(()=>current.generationId=null,1700);else current.generationId=null;}
  else if(p==='/api/sessions/s1/messages'){const target=messages.find(m=>m.id===body.messageId)!;messages=messages.filter(m=>Number(m.ordinal)<Number(target.ordinal)||(method==='PATCH'&&m.id===target.id));if(method==='PATCH')Object.assign(target,{content:body.content,candidates:[]});activities=activities.filter(a=>Number(a.ordinal)<Number(target.ordinal));}
  else if(p==='/api/sessions/s1/command'){const compress=body.content==='/compress';if(compress){estimatedTokens=4200;coveredMessages=3;}activities.push({id:body.requestId,messageId:null,ordinal:messages.at(-1)?.ordinal??-1,kind:compress?'compression':'status',title:compress?'压缩上下文':'当前状态',status:'completed',result:compress?{summary:{text:'旅人与岚在旅店交谈。',covered:['m1']}}:{state:{scene:'港城旅店'},context:{estimatedTokens,contextTokens:32768}},createdAt:1790990000003});}
  else if(p==='/api/sessions/s1'&&method==='PATCH'){Object.assign(current,body);data=current;}
  else if(p==='/api/sessions/s1'&&method==='DELETE')sessions.splice(0,sessions.length);
  else if(p==='/api/sessions/s1')data={revision:1,session:current,messages:[...new Map(messages.map(m=>[m.ordinal,m] as const)).values()],activities,context:{estimatedTokens,contextTokens:32768,inputRatio:1.2,summaryTokens:coveredMessages?200:0,coveredMessages,includedMessages:messages.length}};
  else if(p.endsWith('/export')){await route.fulfill({contentType:'application/json',body:JSON.stringify(raw)});return;}
  await route.fulfill({json:data});
 });
 await page.goto('/e2e/index.html');
}
async function nav(page:Page,name:string){if(!await page.getByRole('navigation').isVisible())await page.getByRole('button',{name:'返回会话列表'}).click();await page.getByRole('navigation').getByRole('link',{name,exact:true}).click();}
async function shot(page:Page,name:string,keepFocus=false){const dialog=page.getByRole('dialog');if(await dialog.isVisible()){await expect.poll(()=>dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);await dialog.focus();await expect(dialog).toBeFocused();}await page.mouse.move(0,0);if(!keepFocus)await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});await expect(page).toHaveScreenshot(name,{fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
const pickModel=async(page:Page,name:RegExp)=>{await page.getByRole('option',{name}).click();await expectModel(page,name);};
const expectModel=(page:Page,name:RegExp)=>expect(page.getByRole('option',{name})).toHaveAttribute('aria-checked','true');
test('library and character editor',async({page})=>{
 await fixture(page);await expect(page.getByRole('heading',{name:'岚',exact:true})).toBeVisible();await shot(page,'library.png');
 await page.getByRole('button',{name:/岚.*测试作者/}).click();await expect(page.getByRole('dialog')).toBeFocused();await expect(page.getByLabel('角色名称')).not.toHaveAttribute('readonly','');await expect(page.getByRole('button',{name:'编辑角色',exact:true})).toHaveCount(0);await shot(page,'character-detail.png');const original=page.waitForEvent('download');await page.getByRole('button',{name:'导出原文件'}).click();expect((await original).suggestedFilename()).toMatch(/\.json$/);await page.getByLabel('角色描述',{exact:true}).fill('港城旅店的主人，守着一盏灯。');await page.getByRole('dialog').focus();await page.locator('.creator-scroll').evaluate(el=>{const section=el.querySelector('#character-description')!.closest('section')!;el.scrollTop=Math.round(el.scrollTop+section.getBoundingClientRect().top-el.getBoundingClientRect().top);});await shot(page,'character-edit.png');await page.getByLabel('角色名称',{exact:true}).fill('');await page.getByRole('button',{name:'保存角色',exact:true}).click();await expect(page.getByRole('alert')).toBeVisible();await shot(page,'character-invalid.png');await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'创建角色'}).click();await expect(page.getByRole('dialog')).toBeFocused();await expect(page.getByLabel('角色构想')).not.toBeFocused();expect(await page.locator('.creator-scroll').evaluate(el=>getComputedStyle(el).scrollbarWidth)).toBe('none');expect(await page.locator('.creator-footer').evaluate(el=>getComputedStyle(el).borderTopWidth)).toBe('0px');await page.getByText('作者与高级设定',{exact:true}).click();await expect(page.getByLabel('角色系统提示',{exact:true})).toBeVisible();await page.locator('.creator-scroll').evaluate(el=>el.scrollTop=0);await shot(page,'character-create.png');await page.keyboard.press('Escape');
 const upload=page.getByLabel('导入角色卡',{exact:true});await upload.setInputFiles({name:'character.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))});await expect(page.getByRole('heading',{name:'角色库 2'})).toBeVisible();
});
test('search and install real adapter contract',async({page})=>{
 await fixture(page);await nav(page,'发现');await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();await shot(page,'discover.png');await page.getByLabel('关键词').fill('学者');await page.getByRole('button',{name:'搜索',exact:true}).click();await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();await shot(page,'search-results.png');await page.getByRole('button',{name:'安装',exact:true}).click();await expect(page.getByRole('button',{name:'已安装'})).toBeDisabled();await shot(page,'installed.png');await nav(page,'角色库');await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();
});
test('worldbooks settings and dark mode',async({page})=>{
 await fixture(page);await nav(page,'世界书');await expect(page.getByRole('heading',{name:'北境港城'})).toBeVisible();await shot(page,'worldbooks.png');await page.getByRole('button',{name:'编辑 北境港城'}).click();await shot(page,'worldbook-editor.png');await page.keyboard.press('Escape');await nav(page,'设置');await page.getByLabel('你的名字').fill('远行者');await page.getByRole('button',{name:'保存设置'}).click();await expect(page.getByRole('status')).toHaveText('已保存');await shot(page,'settings.png');await page.getByRole('button',{name:'切换深色模式'}).last().click();await nav(page,'角色库');await shot(page,'library-dark.png');
});
test('chat stream editing export and keyboard',async({page})=>{
 await fixture(page);await startConversation(page);await expect(page.getByText('门外传来脚步声。',{exact:false})).toBeVisible();await shot(page,'chat.png');await page.getByLabel('发送消息',{exact:true}).fill('我是从北方回来的旅人。');await page.getByLabel('发送消息',{exact:true}).press('Enter');await expect(page.getByText('岚把热茶放在桌上。',{exact:false})).toBeVisible();await expect(page.getByRole('button',{name:'会话设置'})).toBeEnabled();await page.getByRole('log',{name:'消息历史'}).evaluate(e=>e.scrollTop=e.scrollHeight);await shot(page,'chat-reply.png');
 await page.getByRole('button',{name:'会话设置'}).click();await expect(page.getByRole('dialog')).toBeVisible();if(page.viewportSize()!.width>639)await expect(page.getByLabel('会话名称')).toBeFocused();else await expect(page.getByRole('dialog')).toBeFocused();await shot(page,'chat-settings.png');await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);const editTrigger=page.getByRole('button',{name:'编辑第 2 条消息'});await editTrigger.focus();await expect(editTrigger).toBeFocused();const messageLog=page.getByRole('log',{name:'消息历史'});await messageLog.evaluate(e=>e.scrollTop=0);await expect.poll(()=>messageLog.evaluate(e=>e.scrollTop)).toBe(0);await editTrigger.click();await expect(page.getByRole('dialog')).toBeVisible();await shot(page,'chat-edit.png');await page.getByLabel('消息内容').fill('新的旅程。');await page.getByRole('button',{name:'保存并删除后续',exact:true}).click();await expect(page.getByText('新的旅程。',{exact:true})).toBeVisible();
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'对话记录'}).click();await page.getByRole('button',{name:'导出 JSONL'}).click();await page.keyboard.press('Escape');expect((await download).suggestedFilename()).toMatch(/\.jsonl$/);
});
test('telegram conversations show formatted stored dialogue instead of transport JSON',async({page})=>{
 await fixture(page,{telegram:true});await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();await expect(page.getByText('@alice: 绷',{exact:false})).toBeVisible();await expect(page.locator('.message-text').first()).not.toContainText('"speaker"');await expect(page.locator('.message-text').first()).toHaveText('@alice: 绷\n@alice: 骇人\n@bob: deepseek v3？');await shot(page,'chat-telegram.png');
});
test('empty error and loading states',async({page})=>{
 await fixture(page,{empty:true});await expect(page.getByRole('heading',{name:'角色库为空'})).toBeVisible();await shot(page,'library-empty.png');await nav(page,'世界书');await shot(page,'worldbooks-empty.png');await nav(page,'对话');await shot(page,'chat-empty.png');
 await page.unroute('**/api/**');await fixture(page,{fail:true});await expect(page.getByRole('alert')).toContainText('服务暂时不可用');await shot(page,'library-error.png');await page.unroute('**/api/**');await fixture(page,{delay:true});await expect(page.getByRole('progressbar',{name:'加载进度'})).toBeVisible();await shot(page,'library-loading.png');
});
test('interrupted stream can be stopped and recovered',async({page})=>{
 await fixture(page,{streamDelay:true,stopDelay:true});await startConversation(page);await page.getByLabel('发送消息',{exact:true}).fill('继续');await page.getByRole('button',{name:'发送',exact:true}).click();await expect(page.getByRole('alert')).toHaveText('连接中断，已保存的内容可刷新恢复');await expect(page.getByRole('alert')).toHaveCount(0);await expect(page.getByText('岚把热茶放在桌上。',{exact:false})).toBeVisible();await expect(page.getByRole('button',{name:'停止',exact:true})).toBeVisible();await shot(page,'chat-interrupted.png');await page.getByRole('button',{name:'停止',exact:true}).click();await expect(page.getByText('已停止生成',{exact:true})).toBeVisible();await expect(page.getByLabel('发送消息',{exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'停止',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'会话设置'})).toBeEnabled();await shot(page,'chat-stopped.png');
});

test('every page dark error loading and keyboard states',async({page})=>{
 await fixture(page);await nav(page,'设置');await page.getByRole('button',{name:'切换深色模式'}).last().click();
 for(const [name,slug] of [['世界书','worldbooks'],['设置','settings'],['发现','discover'],['对话','chat']]){
  await nav(page,name);if(name==='发现'){await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();}
  await shot(page,slug+'-dark.png');
 }
 await page.unroute('**/api/**');await fixture(page,{fail:true});
 for(const [name,slug] of [['世界书','worldbooks'],['设置','settings'],['发现','discover'],['对话','chat']]){
  await nav(page,name);await expect(page.getByRole('alert')).toContainText('服务暂时不可用');await shot(page,slug+'-error.png');
  if(name==='设置')await expect(page.getByRole('button',{name:'保存设置'})).toHaveCount(0);
 }
 await page.unroute('**/api/**');await fixture(page,{delay:true});
 for(const [name,slug] of [['世界书','worldbooks'],['设置','settings'],['发现','discover'],['对话','chat']]){
  await nav(page,name);await expect(page.getByRole('progressbar',{name:'加载进度'})).toBeVisible();await shot(page,slug+'-loading.png');
 }
 await page.unroute('**/api/**');await fixture(page);await page.getByLabel('搜索角色',{exact:true}).focus();await page.keyboard.type('不存在');await expect(page.getByRole('heading',{name:'没有匹配的角色'})).toBeVisible();
 await nav(page,'发现');await expect(page.getByRole('button',{name:'搜索',exact:true})).toBeEnabled();const keyboardSearch=page.waitForRequest(r=>r.url().includes('/api/discover')&&new URL(r.url()).searchParams.get('q')==='学者');await page.getByLabel('关键词').focus();await page.keyboard.type('学者');await page.keyboard.press('Enter');await keyboardSearch;await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();
 await nav(page,'世界书');await page.getByRole('button',{name:'编辑 北境港城'}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
 await nav(page,'设置');await page.getByLabel('你的名字').focus();await page.keyboard.press('Control+A');await page.keyboard.type('键盘旅人');await page.keyboard.press('Enter');await expect(page.getByRole('status')).toHaveText('已保存');
});
test('discovery ranking categories tags and source capabilities',async({page})=>{
 await fixture(page);await nav(page,'发现');await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();await expect(page.getByLabel('排序',{exact:true})).toHaveValue('popular');
 const ranking=page.waitForRequest(r=>r.url().includes('/api/discover')&&new URL(r.url()).searchParams.get('sort')==='newest');await page.getByLabel('排序',{exact:true}).selectOption('newest');await ranking;await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();
 const filtered=page.waitForRequest(r=>r.url().includes('/api/discover')&&new URL(r.url()).searchParams.get('tags')==='Fantasy');await page.getByLabel('分类',{exact:true}).selectOption('Fantasy');await filtered;await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();
 await page.getByText('更多标签',{exact:true}).click();await page.getByLabel('标签',{exact:true}).fill('OC');const tagged=page.waitForRequest(r=>r.url().includes('/api/discover')&&new URL(r.url()).searchParams.get('tags')==='Fantasy,OC');await page.getByRole('button',{name:'搜索',exact:true}).click();await tagged;await expect(page.getByRole('heading',{name:'伊莲'})).toBeVisible();await shot(page,'discover-filtered.png');
 const next=page.waitForRequest(r=>r.url().includes('/api/discover')&&new URL(r.url()).searchParams.get('page')==='2');await page.getByRole('button',{name:'下一页'}).click();await next;await expect(page.getByText('第 2 页')).toBeVisible();
 await page.getByLabel('角色来源').selectOption('theatrelm');await expect(page.getByLabel('排序',{exact:true})).toHaveValue('catalog');await expect(page.getByLabel('分类',{exact:true})).toBeDisabled();await expect(page.getByLabel('标签',{exact:true})).toHaveValue('');
});
test('enter sends shift enter preserves newline and composition does not send',async({page})=>{
 await fixture(page);await startConversation(page);const input=page.getByLabel('发送消息',{exact:true});await expect(input).toHaveAttribute('rows','1');const initialHeight=await input.evaluate(e=>e.getBoundingClientRect().height);await input.fill('长段落\n'.repeat(20));await expect.poll(()=>input.evaluate(e=>e.getBoundingClientRect().height)).toBe(200);await input.fill('');await expect.poll(()=>input.evaluate(e=>e.getBoundingClientRect().height)).toBe(initialHeight);await input.fill('来自北方。');
 let sent=0;page.on('request',r=>{if(r.url().endsWith('/generate'))sent++;});
 await input.dispatchEvent('compositionstart');await input.dispatchEvent('keydown',{key:'Enter',keyCode:229,isComposing:true});await input.dispatchEvent('compositionend');expect(sent).toBe(0);
 await input.press('Shift+Enter');await input.pressSequentially('愿意休息一下。');await expect(input).toHaveValue('来自北方。\n愿意休息一下。');expect(sent).toBe(0);await expect.poll(()=>input.evaluate(e=>e.getBoundingClientRect().height)).toBeGreaterThan(initialHeight);await shot(page,'chat-composer-expanded.png');
 const request=page.waitForRequest(r=>r.url().endsWith('/generate'));await input.press('Enter');expect((await request).postDataJSON().content).toBe('来自北方。\n愿意休息一下。');await expect(page.getByText('岚把热茶放在桌上。',{exact:false})).toBeVisible();expect(sent).toBe(1);await expect.poll(()=>input.evaluate(e=>e.getBoundingClientRect().height)).toBe(initialHeight);await expect(page.locator('.message-avatar,.message-heading')).toHaveCount(0);await expect(page.locator('.composer').getByRole('button',{name:'重新生成',exact:true})).toHaveCount(0);await expect(page.locator('.message').last().getByRole('button',{name:'重新生成',exact:true})).toBeVisible();expect(await page.getByRole('button',{name:'发送',exact:true}).textContent()).toBe('');
});
test('partial reply remains an explicit error with no continuation action',async({page})=>{
 await fixture(page,{partial:true});await startConversation(page);await page.getByLabel('发送消息',{exact:true}).fill('你是谁');await page.getByLabel('发送消息',{exact:true}).press('Enter');await expect(page.getByText('回复达到长度上限，内容已保存',{exact:true})).toBeVisible();await shot(page,'chat-length.png');
 await nav(page,'角色库');await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();await expect(page.getByText('回复达到长度上限，内容已保存',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'继续回复'})).toHaveCount(0);await expect(page.getByRole('button',{name:'调整长度'})).toHaveCount(0);const regen=page.waitForRequest(r=>r.url().endsWith('/generate'));await page.getByRole('button',{name:'重新生成',exact:true}).click();expect((await regen).postDataJSON()).toMatchObject({regenerate:true});expect((await regen).postDataJSON()).not.toHaveProperty('continue');await expect(page.getByText('岚把热茶放在桌上。',{exact:false})).toBeVisible();await expect(page.getByText('岚轻轻抬起头，',{exact:false})).toHaveCount(0);await expect(page.getByText('回复达到长度上限，内容已保存',{exact:true})).toHaveCount(0);
});
test('long chat reading width and scroll position',async({page})=>{
 await fixture(page,{long:true});await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();const log=page.getByRole('log',{name:'消息历史'});await expect(log.getByText('第18段。',{exact:false})).toBeVisible();await expect.poll(()=>log.evaluate(e=>e.scrollTop>0)).toBe(true);await log.evaluate(e=>e.scrollTop=0);await expect.poll(()=>log.evaluate(e=>e.scrollTop)).toBe(0);await shot(page,'chat-long.png');
 await page.evaluate(()=>{const original=window.fetch;window.fetch=async(...args)=>{const response=await original(...args);if(!String(args[0]).endsWith('/generate'))return response;const frames=(await response.text()).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));let index=0;const encoder=new TextEncoder();return new Response(new ReadableStream({start(controller){Object.assign(window,{nextReadingFrame:(until?:string)=>{do{const frame=frames[index++];controller.enqueue(encoder.encode('data: '+JSON.stringify(frame)+'\n\n'));if(!until||frame.type===until)break;}while(index<frames.length);if(index===frames.length)controller.close();}});}}),{headers:response.headers});};});
 const advance=(until?:string)=>page.evaluate(until=>{(window as typeof window & {nextReadingFrame:(until?:string)=>void}).nextReadingFrame(until);},until);
 const input=page.getByLabel('发送消息',{exact:true});await input.fill('继续写');await input.press('Enter');await expect(page.getByRole('button',{name:'停止',exact:true})).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>typeof (window as typeof window & {nextReadingFrame?:unknown}).nextReadingFrame)).toBe('function');
 await advance();await expect(page.locator('.message .status')).toHaveCount(0);await expect(page.getByText('对话生成',{exact:true})).toHaveCount(0);await expect.poll(()=>log.evaluate(e=>e.scrollTop)).toBe(0);
 await log.evaluate(e=>e.scrollTop=200);await log.focus();await page.keyboard.press('Home');await expect.poll(()=>log.evaluate(e=>e.scrollTop)).toBe(0);await log.evaluate(e=>e.scrollTop=100);await expect.poll(()=>log.evaluate(e=>e.scrollTop)).toBe(100);const readingTop=100;
 await advance();await expect(page.getByText('岚把热茶放在桌上。',{exact:false})).toBeAttached();await expect.poll(()=>log.evaluate(e=>e.scrollTop)).toBe(readingTop);
 await input.fill('等候中的草稿\n第二行\n第三行');await expect.poll(()=>log.evaluate(e=>e.scrollTop)).toBe(readingTop);
 await advance('done');await expect(page.locator('.candidate-button')).toHaveCount(3);await expect(page.getByRole('button',{name:'会话设置'})).toBeEnabled();await expect.poll(()=>log.evaluate(e=>e.scrollTop)).toBe(readingTop);
 await log.evaluate(e=>e.scrollTop=e.scrollHeight);await expect(log.getByRole('button',{name:'我走到窗边，看看雨中的港口。'})).toBeInViewport();
 expect(await page.locator('.reading-column').evaluate(e=>e.getBoundingClientRect().width)).toBeLessThanOrEqual(741);
});

test('model controls compact prompt defaults persistence and reset preserve persona',async({page})=>{
 await fixture(page);await nav(page,'设置');const thinking=page.getByRole('switch',{name:'启用思考'});await expect(thinking).toHaveAttribute('aria-checked','false');const effort=page.getByLabel('思考强度',{exact:true});await expect(effort).toHaveValue('low');await expect(effort).toBeDisabled();await expectModel(page,/RP 动态路由/);await expect(page.getByLabel('Top K',{exact:false})).toBeEnabled();await page.getByLabel('Top K',{exact:false}).fill('20');
 await page.getByLabel('你的角色设定',{exact:true}).fill('保留这份角色设定');await thinking.click();await expect(effort).toBeEnabled();await expect(page.getByLabel('温度',{exact:true})).toHaveValue('1');await expect(page.getByLabel('Top P',{exact:true})).toHaveValue('0.95');await expect(page.getByLabel('存在惩罚',{exact:false})).toHaveValue('0');await expect(page.getByLabel('Min P',{exact:true})).toHaveValue('0');await expect(page.getByLabel('重复惩罚',{exact:true})).toHaveValue('1');await effort.selectOption('high');await page.getByLabel('Top P',{exact:true}).fill('0.85');await page.getByLabel('频率惩罚',{exact:false}).fill('0.2');
 await page.getByLabel('System Prompt',{exact:true}).fill('用详细的对白和动作继续，每次写四段。');
 // Mobile input focus scrolls the page; pin the fixed navigation before the full-page screenshot.
 if(page.viewportSize()!.width<=639){await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();window.scrollTo(0,0);});await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBe(0);}await shot(page,'settings-thinking-high.png');
 await pickModel(page,/qwen3/);const put=page.waitForRequest(r=>r.url().endsWith('/settings')&&r.method()==='PUT');await page.getByRole('button',{name:'保存设置'}).click();expect((await put).postDataJSON()).toMatchObject({modelId:'custom-main/qwen3',thinkingEnabled:true,reasoningEffort:'high',topP:0.85,topK:20,frequencyPenalty:0.2,systemPrompt:'用详细的对白和动作继续，每次写四段。'});await expect(page.getByRole('status')).toHaveText('已保存');
 await nav(page,'角色库');await nav(page,'设置');await expectModel(page,/qwen3/);await expect(page.getByRole('option',{name:/qwen3/})).toHaveAttribute('aria-selected','true');await page.getByRole('option',{name:/qwen3/}).focus();await pickModel(page,/RP 动态路由/);await expect(thinking).toHaveAttribute('aria-checked','true');await expect(effort).toHaveValue('high');await thinking.click();await expect(effort).toBeDisabled();await expect(effort).toHaveValue('high');await expect(page.getByLabel('温度',{exact:true})).toHaveValue('0.7');await expect(page.getByLabel('Top P',{exact:true})).toHaveValue('0.8');await expect(page.getByLabel('存在惩罚',{exact:false})).toHaveValue('1.5');await thinking.click();await expect(page.getByLabel('System Prompt',{exact:true})).toHaveValue('用详细的对白和动作继续，每次写四段。');await page.getByRole('button',{name:'恢复默认',exact:true}).click();await expect(thinking).toHaveAttribute('aria-checked','true');await expect(effort).toHaveValue('high');await expect(effort).toBeEnabled();await expect(page.getByLabel('Top P',{exact:true})).toHaveValue('0.95');await expect(page.getByLabel('你的角色设定',{exact:true})).toHaveValue('保留这份角色设定');await page.getByRole('button',{name:'恢复默认提示',exact:true}).click();await expect(page.getByLabel('System Prompt',{exact:true})).toHaveValue(DEFAULT_SYSTEM_PROMPT);await shot(page,'settings-reset.png');
 await page.getByRole('button',{name:'保存设置'}).click();await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();await page.getByRole('button',{name:'会话设置'}).click();await expect(page.getByRole('switch',{name:'启用思考'})).toHaveAttribute('aria-checked','false');await page.getByRole('switch',{name:'启用思考'}).click();await page.getByLabel('思考强度',{exact:true}).selectOption('medium');await shot(page,'chat-thinking-medium.png');await pickModel(page,/qwen3/);const patch=page.waitForRequest(r=>r.url().endsWith('/sessions/s1')&&r.method()==='PATCH');await page.getByRole('button',{name:'保存',exact:true}).click();expect((await patch).postDataJSON().settings).toMatchObject({modelId:'custom-main/qwen3',thinkingEnabled:true,reasoningEffort:'medium'});await page.getByRole('button',{name:'会话设置'}).click();await expect(page.getByRole('switch',{name:'启用思考'})).toHaveAttribute('aria-checked','true');await expect(page.getByLabel('思考强度',{exact:true})).toHaveValue('medium');await expectModel(page,/qwen3/);
});
test('candidate click sends exact text once and preserves the free draft after reopening',async({page})=>{
 await fixture(page);await startConversation(page);const input=page.getByLabel('发送消息',{exact:true});await input.fill('我想休息一下。');await input.press('Enter');await expect(page.getByRole('button',{name:'我接过热茶，问她港城今晚有什么消息。'})).toBeVisible();await expect(page.locator('.candidate-button')).toHaveCount(3);
 await nav(page,'角色库');await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();await expect(page.locator('.candidate-button')).toHaveCount(3);await input.fill('这是一份尚未发送的草稿。');await shot(page,'chat-candidates.png');
 let sent=0;page.on('request',r=>{if(r.url().endsWith('/generate'))sent++;});const request=page.waitForRequest(r=>r.url().endsWith('/generate'));await page.getByRole('button',{name:'我走到窗边，看看雨中的港口。'}).focus();await page.keyboard.press('Enter');expect((await request).postDataJSON().content).toBe('我走到窗边，看看雨中的港口。');await expect(page.getByRole('button',{name:'会话设置'})).toBeEnabled();expect(sent).toBe(1);await expect(input).toHaveValue('这是一份尚未发送的草稿。');
 await nav(page,'设置');await page.getByRole('button',{name:'切换深色模式'}).last().click();await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();await shot(page,'chat-candidates-dark.png');
});
test('candidate tail keeps draft editable until the same generation finishes',async({page})=>{
 await fixture(page);
 await page.evaluate(()=>{const original=window.fetch;window.fetch=async(...args)=>{const response=await original(...args);if(!String(args[0]).endsWith('/generate'))return response;const wire=await response.text();const at=wire.indexOf('data: {"type":"done"');const before=wire.slice(0,at).replace('"type":"start"','"type":"start","previousRevision":1'),after=wire.slice(at);return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode(before+'data: {"type":"candidates_pending","messageId":"pending-1"}\n\n'));Object.assign(window,{finishCandidateTest:()=>{controller.enqueue(new TextEncoder().encode(after));controller.close();}});}}),{headers:response.headers});};});
 await startConversation(page);const input=page.getByLabel('发送消息',{exact:true});await input.fill('你好');await input.press('Enter');await expect(page.locator('.candidate-wait')).toBeVisible();await expect(input).toBeEnabled();await input.fill('等候时写下的下一句');await expect(page.locator('.candidate-button')).toHaveCount(0);await expect(page.getByRole('button',{name:'发送',exact:true})).toBeEnabled();await shot(page,'chat-candidates-waiting.png');await page.evaluate(()=>{(window as typeof window & {finishCandidateTest:()=>void}).finishCandidateTest();});await expect(page.locator('.candidate-button')).toHaveCount(3);await expect(input).toHaveValue('等候时写下的下一句');
});

test('sends during Director once, reconciles real IDs and avoids full reloads',async({page})=>{
 await fixture(page);await startConversation(page);
 const input=page.getByLabel('发送消息',{exact:true});
 let reloads=0,skips=0;
 const sent:string[]=[];
 page.on('request',req=>{if(req.method()==='GET'&&/\/api\/sessions(\/s1)?$/.test(req.url()))reloads++;});
 await page.route('**/api/sessions/s1/skip-candidates',async route=>{
  expect(route.request().postDataJSON()).toEqual({generationId:'reply1'});skips++;
  await route.fulfill({json:{ok:true}});
  await page.evaluate(()=> (window as typeof window&{finishTurn:()=>void}).finishTurn());
 });
 await page.route('**/api/sessions/s1/generate',async route=>{
  const {requestId,content}=route.request().postDataJSON();sent.push(content);
  const n=sent.length,messageId='reply'+n;
  const user={id:'user'+n,role:'user',content,status:'completed',ordinal:2*n-1,requestId,createdAt:Date.now()};
  const events=[{type:'start',requestId,messageId,user,previousRevision:n},
   {type:'delta',text:'上半'},{type:'delta',text:'下半'},{type:'candidates_pending',messageId},
   {type:'done',revision:n+1,updatedAt:Date.now(),message:{...user,id:messageId,role:'assistant',content:'上半下半',ordinal:2*n,finishReason:'stop'}}];
  await route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});
 });
 await page.evaluate(()=>{
  const original=window.fetch;let first=true;
  window.fetch=async(...args)=>{
   const response=await original(...args);if(!first||!String(args[0]).endsWith('/generate'))return response;
   first=false;const wire=await response.text(),at=wire.indexOf('data: {"type":"done"');
   return new Response(new ReadableStream({start(controller){
    controller.enqueue(new TextEncoder().encode(wire.slice(0,at)));
    Object.assign(window,{finishTurn:()=>{controller.enqueue(new TextEncoder().encode(wire.slice(at)));controller.close();}});
   }}),{headers:response.headers});
  };
 });
 await input.fill('第一句');await input.press('Enter');await expect(page.locator('.candidate-wait')).toBeVisible();
 await expect(page.getByText('上半下半')).toBeVisible();await input.fill('第二句');await input.press('Enter');
 await expect(page.getByText('上半下半')).toHaveCount(2);await expect(page.getByRole('button',{name:'会话设置'})).toBeEnabled();
 expect(sent).toEqual(['第一句','第二句']);expect(skips).toBe(1);expect(reloads).toBe(0);
});

test('reloads history when another tab edited the last message without changing its ID',async({page})=>{
 await fixture(page);await startConversation(page);
 const input=page.getByLabel('发送消息',{exact:true});await expect(input).toBeEnabled();
 const edited={...greeting,content:'另一个标签页改过的开场白'};
 const user={...greeting,id:'user',role:'user',ordinal:1,content:'继续'};
 const reply={...greeting,id:'reply',ordinal:2,content:'新的正文',finishReason:'stop'};
 await page.route('**/api/sessions/s1',route=>route.fulfill({json:{revision:4,session,messages:[edited,user,reply],activities:[]}}));
 await page.route('**/api/sessions/s1/generate',route=>{
  const {requestId}=route.request().postDataJSON();
  const events=[{type:'start',messageId:reply.id,requestId,user,previousRevision:2},{type:'done',revision:4,updatedAt:Date.now(),message:reply}];
  return route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});
 });
 await input.fill(user.content);await input.press('Enter');
 await expect(page.getByText(edited.content)).toBeVisible();await expect(page.getByText(reply.content)).toBeVisible();
});

test('character creation generates from input then edits and saves with recoverable failures',async({page})=>{
 await fixture(page);let attempts=0,release:(()=>void)|undefined;
 const generated=characterCard({...emptyCharacterDraft(),name:'岚',description:'港城旅店的主人，守着长明的灯。',personality:'沉稳而温柔，善于倾听旅人的故事。',scenario:'雨夜的北方港城，你来到她的旅店。',first_mes:'岚放下书，推开旅店的门。\n「雨很大，进来坐吧。」',mes_example:'<START>\n{{user}}: 还有空房吗？\n{{char}}: 有，先喝杯热茶吧。',tags:['奇幻','旅店'],alternate_greetings:['清晨，岚为你打开临海的窗。']});
 await page.route('**/api/characters/generate',async route=>{const input=route.request().postDataJSON();expect(input.draft.name).toBe('岚');expect(input.draft.description).toBe('港城旅店的主人');expect(input.brief).toBe('温暖的奇幻故事');attempts++;if(attempts===1){await new Promise<void>(resolve=>release=resolve);await route.fulfill({status:502,json:{message:'生成未完成，请重试'}});}else await route.fulfill({json:{card:generated}});});
 await page.getByRole('button',{name:'创建角色'}).click();await page.getByLabel('角色名称').fill('岚');await page.getByLabel('角色描述',{exact:true}).fill('港城旅店的主人');await page.getByLabel('角色构想').fill('温暖的奇幻故事');await page.getByRole('button',{name:'AI 生成',exact:true}).click();await expect(page.getByRole('button',{name:'AI 生成',exact:true})).toBeDisabled();await expect(page.getByLabel('角色名称')).toBeDisabled();await expect.poll(()=>!!release).toBe(true);await page.getByRole('dialog').focus();await shot(page,'character-generating.png');release!();
 await expect(page.getByRole('alert')).toContainText('生成未完成');await expect(page.getByLabel('角色描述',{exact:true})).toHaveValue('港城旅店的主人');await page.getByRole('dialog').focus();await shot(page,'character-generation-error.png');await page.getByRole('button',{name:'AI 生成',exact:true}).click();await expect(page.getByLabel('性格与习惯')).toHaveValue((generated.data as {personality:string}).personality);await expect(page.getByLabel('备选开场白 1',{exact:true})).toHaveValue('清晨，岚为你打开临海的窗。');await page.getByRole('dialog').focus();await shot(page,'character-generated.png');
 await page.getByRole('button',{name:'撤销生成'}).click();await expect(page.getByLabel('角色描述',{exact:true})).toHaveValue('港城旅店的主人');await page.getByRole('button',{name:'AI 生成',exact:true}).click();await expect(page.getByLabel('性格与习惯')).not.toHaveValue('');await page.getByLabel('角色名称').fill('岚 · 灯火守望者');await page.getByLabel('开场白',{exact:true}).fill('欢迎回来，旅人。');
 await page.evaluate(()=>document.documentElement.classList.add('dark'));await page.locator('.creator-scroll').evaluate(el=>el.scrollTop=0);await page.getByRole('dialog').focus();await shot(page,'character-create-dark.png');
 let saveAttempts=0,saved:unknown;await page.route('**/api/characters',async route=>{if(route.request().method()!=='POST'){await route.fallback();return;}saved=route.request().postDataJSON();if(++saveAttempts===1)await route.fulfill({status:503,json:{message:'保存失败，请重试'}});else await route.fallback();});
 await page.getByRole('button',{name:'保存角色',exact:true}).click();await expect(page.getByRole('alert')).toContainText('保存失败');await expect(page.getByLabel('角色名称')).toHaveValue('岚 · 灯火守望者');await page.getByRole('button',{name:'保存角色',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);expect(saved).toMatchObject({spec:'chara_card_v2',data:{name:'岚 · 灯火守望者',first_mes:'欢迎回来，旅人。',personality:'沉稳而温柔，善于倾听旅人的故事。',tags:['奇幻','旅店']}});await expect(page.getByRole('heading',{name:'岚 · 灯火守望者',exact:true})).toBeVisible();
});
test('manual character creation and closing a generation preserve isolation',async({page})=>{
 await fixture(page);let started=false,release:(()=>void)|undefined;
 await page.route('**/api/characters/generate',async route=>{started=true;await new Promise<void>(resolve=>release=resolve);await route.fulfill({json:{card:characterCard({...emptyCharacterDraft(),name:'迟到结果',description:'描述',personality:'性格',scenario:'场景',first_mes:'开场',mes_example:'对白'})}}).catch(()=>{});});
 await page.getByRole('button',{name:'创建角色'}).click();await page.getByLabel('角色名称').fill('旧草稿');await page.getByRole('button',{name:'AI 生成',exact:true}).click();await expect.poll(()=>started).toBe(true);await page.getByRole('button',{name:'取消生成并关闭'}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await page.getByRole('button',{name:'创建角色'}).click();await expect(page.getByLabel('角色名称')).toHaveValue('');release!();await page.getByLabel('角色名称').fill('手写角色');await page.getByRole('button',{name:'保存角色',exact:true}).click();await expect(page.getByRole('heading',{name:'手写角色',exact:true})).toBeVisible();
});

test('about visualizes the dialogue context and exposes the same application prompts',async({page})=>{
 const capture=async(name:string)=>{await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();window.scrollTo(0,0);});await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBe(0);await shot(page,name);};
 await fixture(page);await nav(page,'设置');await page.getByRole('link',{name:'关于',exact:true}).click();await expect(page).toHaveURL(/#about$/);await expect(page.getByRole('heading',{name:'关于酒馆',exact:true})).toBeVisible();await expect(page.getByText('浏览器直连模型服务',{exact:true})).toBeVisible();await expect(page.getByText('固定行为规则',{exact:true})).toHaveCount(0);await expect(page.getByText('Cloudflare KV',{exact:true})).toHaveCount(0);await expect(page.locator('.agent-guide')).toHaveCount(0);
 const stages=page.getByRole('group',{name:'查看请求阶段'});await expect(stages.getByRole('button',{name:'正文',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.getByLabel('正文协议',{exact:true})).toHaveCount(0);await expect(page.getByText('跨轮上下文',{exact:true})).toHaveCount(0);await expect(page.getByLabel('默认系统提示词模板',{exact:true})).toHaveValue(DEFAULT_PROMPTS.systemTemplate);await expect(page.getByLabel('我的系统提示词 · 新会话',{exact:true})).toHaveValue(settings.systemPrompt);await capture('about.png');
 await stages.getByRole('button',{name:'工具',exact:true}).click();await expect(page.getByLabel('工具使用指导',{exact:true})).toHaveValue(DEFAULT_PROMPTS.tools);await expect(page.getByLabel('search_memory · 检索说明',{exact:true})).toHaveValue(DEFAULT_PROMPTS.searchDescription);await capture('about-tools.png');
 await stages.getByRole('button',{name:'候选',exact:true}).click();await expect(page.getByRole('heading',{name:'候选任务 + 最新状态'})).toBeVisible();await expect(page.getByLabel('候选规则',{exact:true})).toHaveValue(DEFAULT_PROMPTS.director);await expect(page.getByLabel('正文协议',{exact:true})).toHaveCount(0);await expect(page.getByRole('heading',{name:'系统提示词',exact:true})).toBeVisible();await expect(page.getByText('用户系统提示词 + 角色卡 system_prompt',{exact:true})).toBeVisible();await expect(page.getByText('展开 system 组成',{exact:true})).toHaveCount(0);await capture('about-context.png');
 await page.getByLabel('候选规则',{exact:true}).fill(DEFAULT_PROMPTS.director+'保留玩家决定。');await page.getByRole('button',{name:'保存提示词'}).click();await expect(page.getByRole('status')).toHaveText('已保存');
 await page.getByRole('button',{name:'切换深色模式'}).last().click();await capture('about-dark.png');
 await stages.getByRole('button',{name:'压缩',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('heading',{name:'压缩任务',exact:true})).toBeVisible();await expect(page.locator('.message-stack>li')).toHaveCount(2);await expect(page.getByLabel('压缩任务',{exact:true})).toHaveValue(DEFAULT_PROMPTS.summaryTask);await capture('about-summary.png');
 await page.reload();await expect(page.getByRole('heading',{name:'关于酒馆',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'切换浅色模式'}).last()).toBeVisible();await page.locator('.about-head').getByRole('link',{name:'设置',exact:true}).click();await expect(page.getByRole('heading',{name:'对话设置'})).toBeVisible();
});

test('about prompts are read only for ordinary users and preserve drafts after save failures',async({page})=>{
 await fixture(page,{promptAdmin:false});await page.goto('/e2e/index.html#about');await expect(page.getByText(DEFAULT_PROMPTS.systemTemplate,{exact:true})).toBeVisible();await expect(page.getByText('固定行为规则',{exact:true})).toHaveCount(0);await expect(page.getByText('Cloudflare KV',{exact:true})).toHaveCount(0);await expect(page.locator('.agent-guide')).toHaveCount(0);await expect(page.getByRole('button',{name:'保存提示词'})).toHaveCount(0);await expect(page.locator('.prompt-field textarea')).toHaveCount(0);
 await page.getByLabel('我的系统提示词 · 新会话',{exact:true}).fill('自己的系统提示');const put=page.waitForRequest(r=>r.url().endsWith('/settings')&&r.method()==='PUT');await page.getByRole('button',{name:'保存系统提示词'}).click();expect((await put).postDataJSON()).toEqual({...settings,systemPrompt:'自己的系统提示'});await expect(page.getByRole('status')).toHaveText('已保存');await page.unroute('**/api/**');await fixture(page);await page.goto('/e2e/index.html#about');await expect(page.getByLabel('正文协议',{exact:true})).toHaveCount(0);
 await page.route('**/api/prompts',async route=>{if(route.request().method()==='PUT')await route.fulfill({status:503,json:{message:'保存失败'}});else await route.fallback();});
 await page.getByLabel('默认系统提示词模板',{exact:true}).fill('保留的编辑草稿');await page.getByRole('button',{name:'保存提示词'}).click();await expect(page.getByRole('alert')).toContainText('保存失败');await expect(page.getByLabel('默认系统提示词模板',{exact:true})).toHaveValue('保留的编辑草稿');await expect(page.getByRole('button',{name:'保存提示词'})).toBeEnabled();
 await page.getByRole('button',{name:'候选',exact:true}).click();await page.getByRole('button',{name:'正文',exact:true}).click();await expect(page.getByLabel('默认系统提示词模板',{exact:true})).toHaveValue('保留的编辑草稿');
});


test('agent commands context and expandable results preserve a linear history',async({page})=>{
 await fixture(page,{agent:true});await startConversation(page);const input=page.getByLabel('发送消息',{exact:true});
 await input.click();await expect(page.getByRole('listbox',{name:'可用命令'})).toBeVisible();await shot(page,'chat-commands.png',true);
 await input.click();await page.getByRole('option',{name:'/ooc',exact:false}).click();await input.fill('/ooc 放慢节奏，不跳时。\n我把行囊放在桌边。');const sent=page.waitForRequest(r=>r.url().endsWith('/generate'));await input.press('Enter');expect((await sent).postDataJSON().content).toBe('/ooc 放慢节奏，不跳时。\n我把行囊放在桌边。');
 await expect(page.getByText('岚把热茶放在桌上。',{exact:false})).toBeVisible();await page.locator('.agent-activity summary').filter({hasText:'search_memory'}).click();await expect(page.getByText('灯塔每晚亮起。',{exact:false})).toBeVisible();await expect(page.locator('[data-kind="compression"]')).toHaveText('压缩上下文已完成');await expect(page.getByText('对话生成',{exact:true})).toHaveCount(0);await expect(page.getByText('covered',{exact:false})).toHaveCount(0);await shot(page,'chat-agent-results.png');
 await page.getByRole('button',{name:'上下文占用',exact:true}).click();await expect(page.getByRole('heading',{name:'上下文占用',exact:true})).toBeVisible();await shot(page,'chat-context.png');
 await input.click();await input.fill('保留草稿');await expect(input).toHaveValue('保留草稿');await expect(input).toBeFocused();await input.click();await page.getByRole('option',{name:'/compress',exact:false}).click();await expect(input).toHaveValue('保留草稿');await expect(page.locator('[data-kind="compression"]')).toHaveCount(2);await expect(page.locator('[data-kind="compression"] details')).toHaveCount(0);await expect(page.getByText('旅人与岚在旅店交谈。',{exact:false})).toHaveCount(0);
 await input.fill('/status');await input.press('Enter');await page.locator('.agent-activity summary').filter({hasText:'当前状态'}).click();await expect(page.locator('.agent-activity').filter({has:page.locator('summary').filter({hasText:'当前状态'})}).getByText('港城旅店',{exact:false})).toBeVisible();
 const command=page.locator('.reading-column > .agent-activities').filter({has:page.locator('summary').filter({hasText:'当前状态'})});
 await input.fill('命令后继续对话');await input.press('Enter');await expect(page.getByRole('article')).toHaveCount(5);
 const checkOrder=()=>page.evaluate(()=>{const column=document.querySelector('.reading-column');if(!column)return false;const children=[...column.children];const command=children.findIndex(e=>e.classList.contains('agent-activities')&&e.textContent?.includes('当前状态'));const next=children.findIndex(e=>e.classList.contains('message')&&e.textContent?.includes('命令后继续对话'));return command>=0&&command<next;});
 await expect.poll(checkOrder).toBe(true);await expect(command).toHaveCount(1);
 await nav(page,'角色库');await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();await expect.poll(checkOrder).toBe(true);
 await page.getByRole('button',{name:'上下文占用',exact:true}).click();await command.scrollIntoViewIfNeeded();await shot(page,'chat-command-history.png');
 await page.getByRole('button',{name:'编辑第 2 条消息'}).click();await page.getByLabel('消息内容').fill('编辑后的行动');await page.getByRole('button',{name:'保存并删除后续'}).click();await expect(page.getByRole('article')).toHaveCount(2);await expect(page.getByText('岚把热茶放在桌上。',{exact:false})).toHaveCount(0);
 await page.getByRole('button',{name:'重新生成',exact:true}).click();await expect(page.getByRole('article')).toHaveCount(3);await page.getByRole('button',{name:'重新生成第 1 条消息'}).click();await expect(page.getByRole('article')).toHaveCount(1);
 await page.getByRole('button',{name:'删除第 1 条消息'}).click();await page.getByRole('button',{name:'确认',exact:true}).click();await expect(page.getByRole('article')).toHaveCount(0);
});

test('character avatars upload generate retry and persist through the shared editor',async({page})=>{
 await fixture(page);await page.route('https://media.hasbai.xyz/**',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPoWDDzPwAGNgLBEfPgRwAAAABJRU5ErkJggg==','base64')}));const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPoWDDzPwAGNgLBEfPgRwAAAABJRU5ErkJggg==','base64');let attempts=0;
 await page.route('**/api/characters/c1/avatar',route=>route.fulfill({contentType:'image/png',body:image}));
 await page.route('**/api/characters/avatar/generate',async route=>{expect(route.request().postDataJSON().prompt).toBe('银发的旅店主人');if(++attempts===1)await route.fulfill({status:502,json:{message:'头像生成失败，请重试'}});else await route.fulfill({json:{id:'c51f7180-6795-4a3a-8ec6-060ebc3fe98b',name:'头像',url:'https://images.hasbai.xyz/images/avatar',content_type:'image/png',size:image.length}});});
 await page.getByRole('button',{name:/岚.*测试作者/}).click();await expect(page.getByLabel('角色名称')).not.toHaveAttribute('readonly','');await expect(page.getByText('上传头像',{exact:true})).toBeVisible();
 await page.getByLabel('上传头像',{exact:true}).setInputFiles({name:'avatar.png',mimeType:'image/png',buffer:image});await expect(page.getByAltText('角色头像',{exact:true})).toBeVisible();await page.getByLabel('图片描述').fill('银发的旅店主人');await page.getByRole('button',{name:'AI 生成头像',exact:true}).click();await expect(page.getByRole('alert')).toContainText('头像生成失败');await expect(page.getByAltText('角色头像',{exact:true})).toBeVisible();await page.getByRole('dialog').focus();await shot(page,'character-avatar-error.png');
 await page.getByRole('button',{name:'AI 生成头像',exact:true}).click();await expect(page.getByRole('button',{name:'AI 生成头像',exact:true})).toBeEnabled();await expect(page.getByRole('alert')).toHaveCount(0);await page.getByRole('dialog').focus();await shot(page,'character-avatar.png');
 const saved=page.waitForRequest(r=>r.url().endsWith('/characters/c1')&&r.method()==='PATCH');await page.getByRole('button',{name:'保存角色'}).click();expect((await saved).headers()['content-type']).toContain('multipart/form-data');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.card-main img')).toBeVisible();await page.getByRole('button',{name:/岚.*测试作者/}).click();await expect(page.getByRole('dialog').getByAltText('岚',{exact:true})).toBeVisible();await expect(page.getByLabel('角色描述',{exact:true})).toHaveValue(raw.data.description);
});
test('avatar generation can be closed without saving or leaking its result',async({page})=>{
 await fixture(page);let release:(()=>void)|undefined;let writes=0;
 page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/characters'))writes++;});
 await page.route('**/api/characters/avatar/generate',async route=>{await new Promise<void>(resolve=>release=resolve);await route.fulfill({status:502,json:{message:'迟到的错误'}}).catch(()=>{});});
 await page.getByRole('button',{name:'创建角色'}).click();await page.getByLabel('角色名称').fill('未保存');await page.getByRole('button',{name:'AI 生成头像',exact:true}).click();await expect(page.getByRole('button',{name:'AI 生成头像',exact:true})).toBeDisabled();await expect.poll(()=>!!release).toBe(true);await page.getByRole('button',{name:'取消生成并关闭'}).click();await page.getByRole('button',{name:'创建角色'}).click();release!();await expect(page.getByLabel('角色名称')).toHaveValue('');await expect(page.getByRole('alert')).toHaveCount(0);expect(writes).toBe(0);
});

test('opening a character edits saves and starts with the selected greeting in one form',async({page})=>{
 await fixture(page);
 await page.getByRole('button',{name:/岚.*测试作者/}).click();await expect(page.getByRole('dialog')).toBeFocused();await page.getByLabel('角色名称',{exact:true}).fill('未保存的名称');await page.getByRole('button',{name:'取消',exact:true}).click();await page.getByRole('button',{name:/岚.*测试作者/}).click();await expect(page.getByLabel('角色名称',{exact:true})).toHaveValue('岚');
 await page.getByLabel('角色名称',{exact:true}).fill('岚 · 新设定');await page.getByLabel('角色描述',{exact:true}).fill('修改后的角色描述');
 let writes=0;await page.route('**/api/characters/c1',async route=>{if(route.request().method()!=='PATCH'){await route.fallback();return;}writes++;expect(route.request().postDataJSON().card.data).toMatchObject({name:'岚 · 新设定',description:'修改后的角色描述'});if(writes===1)await route.fulfill({status:503,json:{message:'保存失败，请重试'}});else await route.fallback();});
 await page.getByRole('dialog').getByRole('button',{name:'开始对话',exact:true}).click();await expect(page.getByRole('alert')).toContainText('保存失败');await expect(page.getByLabel('角色名称')).toHaveValue('岚 · 新设定');
 let sessions=0;await page.route('**/api/sessions',async route=>{if(route.request().method()!=='POST'){await route.fallback();return;}if(++sessions===1)await route.fulfill({status:503,json:{message:'会话服务暂时不可用'}});else await route.fallback();});
 await page.getByRole('dialog').getByRole('button',{name:'开始对话',exact:true}).click();await expect(page.getByRole('button',{name:/随机开场/})).toHaveAttribute('aria-pressed','true');await page.getByRole('button',{name:/开场白 2/}).click();await page.getByRole('dialog').getByRole('button',{name:'开始对话',exact:true}).click();await expect(page.getByRole('dialog').getByRole('alert')).toContainText('对话创建失败');await expect(page.getByRole('button',{name:/开场白 2/})).toHaveAttribute('aria-pressed','true');
 const started=page.waitForRequest(r=>r.url().endsWith('/api/sessions')&&r.method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'开始对话',exact:true}).click();expect((await started).postDataJSON()).toEqual({characterId:'c1',greeting:1});await expect(page.getByRole('dialog')).toHaveCount(0);expect(writes).toBe(2);expect(sessions).toBe(2);
});

test('character portrait has independent upload generation and shared image reference',async({page})=>{
 await fixture(page);const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPoWDDzPwAGNgLBEfPgRwAAAABJRU5ErkJggg==','base64');
 await page.route('https://media.hasbai.xyz/**',route=>route.fulfill({contentType:'image/png',body:png}));await page.route('**/api/characters/portrait/generate',route=>route.fulfill({json:{id:'c51f7180-6795-4a3a-8ec6-060ebc3fe98b',name:'立绘',url:'https://images.hasbai.xyz/images/portrait',content_type:'image/png',size:png.length}}));
 await page.getByRole('button',{name:'创建角色',exact:true}).click();await page.getByLabel('角色名称',{exact:true}).fill('测试角色');await page.getByLabel('上传头像',{exact:true}).setInputFiles({name:'avatar.png',mimeType:'image/png',buffer:png});await page.getByRole('button',{name:'AI 生成立绘',exact:true}).click();await expect(page.getByAltText('角色立绘',{exact:true})).toBeVisible();await expect(page.getByAltText('角色头像',{exact:true})).toBeVisible();await page.getByRole('dialog').focus();await shot(page,'character-portrait.png');
 const saved=page.waitForRequest(r=>r.url().endsWith('/api/characters')&&r.method()==='POST');await page.getByRole('button',{name:'保存角色',exact:true}).click();const wire=(await saved).postData()!;expect(wire).toContain('name="avatar"');expect(wire).toContain('name="portraitImageId"');await expect(page.getByRole('dialog')).toHaveCount(0);
});


test('desktop navigation collapses both rails without losing the conversation',async({page})=>{
 test.skip(page.viewportSize()!.width<641,'Desktop navigation');
 await page.setViewportSize({width:2048,height:1100});
 await fixture(page);await startConversation(page);
 await expect(page.getByRole('log',{name:'消息历史'})).toBeVisible();
 const draft=page.getByLabel('发送消息',{exact:true});await draft.fill('保留的草稿');
 const bounds=await page.locator('.shell').boundingBox();expect(bounds!.x).toBe(0);expect(bounds!.width).toBe(2048);
 await page.emulateMedia({reducedMotion:'no-preference'});
 await page.locator('.shell').evaluate(el=>el.addEventListener('transitionrun',e=>{if(e.target===el&&(e as TransitionEvent).propertyName==='grid-template-columns')el.setAttribute('data-animated','true');}));
 await page.getByRole('button',{name:'收起侧栏'}).click();
 await expect(page.getByRole('button',{name:'展开侧栏'})).toHaveAttribute('aria-expanded','false');
 await expect(page.locator('.shell')).toHaveAttribute('data-animated','true');
 await expect(page.locator('#primary-navigation')).not.toHaveAttribute('inert','');
 await expect(page.locator('#primary-navigation').getByRole('button',{name:'展开侧栏'})).toBeVisible();
 await expect(page.locator('#conversation-navigation')).toHaveAttribute('inert','');
 await expect(draft).toHaveValue('保留的草稿');
 await expect.poll(async()=>Math.round((await page.locator('.chat-main').boundingBox())!.x)).toBe(68);
 await shot(page,'chat-collapsed-wide.png');
 await page.getByRole('button',{name:'展开侧栏'}).click();
 await expect(page.getByRole('navigation',{name:'主要导航'})).toBeVisible();
 await expect(page.getByRole('button',{name:'港城的雨夜 岚'})).toBeVisible();
 await expect(draft).toHaveValue('保留的草稿');
 await page.getByRole('button',{name:'切换深色模式'}).click();await shot(page,'chat-wide-dark.png');
 await page.setViewportSize({width:768,height:600});
 const brand=await page.locator('.navigation-heading .brand').boundingBox();const toggle=await page.getByRole('button',{name:'收起侧栏'}).boundingBox();expect(brand!.x+brand!.width).toBeLessThanOrEqual(toggle!.x);
 await shot(page,'chat-tablet-navigation.png');
 await page.setViewportSize({width:1024,height:320});await page.getByRole('button',{name:'切换浅色模式',exact:true}).scrollIntoViewIfNeeded();await expect(page.getByRole('button',{name:'切换浅色模式',exact:true})).toBeInViewport();await expect(draft).toBeInViewport();await shot(page,'chat-short-desktop.png');
 await page.getByRole('button',{name:'收起侧栏'}).click();
 await page.setViewportSize({width:390,height:844});
 await expect(page.getByRole('link',{name:'角色库',exact:true})).toBeHidden();
 await page.getByRole('button',{name:'返回会话列表'}).click();
 await expect(page.getByRole('link',{name:'角色库',exact:true})).toBeVisible();
 await expect(page.locator('#primary-navigation')).not.toHaveAttribute('inert','');
});

test('one progress bar survives concurrent loading and releases on navigation',async({page})=>{
 await fixture(page);await expect(page.getByRole('heading',{name:'岚',exact:true})).toBeVisible();
 const release: (()=>void)[]=[];
 await page.route('**/api/models',async route=>{await new Promise<void>(resolve=>release.push(resolve));await route.fallback();});
 await page.route('**/api/settings',async route=>{await new Promise<void>(resolve=>release.push(resolve));await route.fallback();});
 await nav(page,'设置');await expect.poll(()=>release.length).toBe(2);
 await expect(page.getByRole('progressbar')).toHaveCount(1);
 await expect(page.getByText(/正在加载|加载中/)).toHaveCount(0);
 release[0]();await expect(page.getByRole('progressbar')).toHaveCount(1);
 await nav(page,'角色库');await expect(page.getByRole('heading',{name:'岚',exact:true})).toBeVisible();
 await expect(page.getByRole('progressbar')).toHaveCount(0);release[1]();
});


test('chat viewport keeps one reading scroll and composer above the keyboard',async({page})=>{
 await page.addInitScript(()=>{
  const native=window.visualViewport!;
  let height:number|undefined,top:number|undefined;
  const viewport=new EventTarget();
  Object.defineProperties(viewport,{
   height:{get:()=>height??native.height,set:(value:number)=>height=value},
   offsetTop:{get:()=>top??native.offsetTop,set:(value:number)=>top=value},
   width:{get:()=>native.width},offsetLeft:{get:()=>native.offsetLeft},
   pageTop:{get:()=>native.pageTop},pageLeft:{get:()=>native.pageLeft},scale:{get:()=>native.scale},
  });
  native.addEventListener('resize',()=>viewport.dispatchEvent(new Event('resize')));
  native.addEventListener('scroll',()=>viewport.dispatchEvent(new Event('scroll')));
  Object.defineProperty(window,'visualViewport',{configurable:true,value:viewport});
 });
 await fixture(page,{long:true});
 await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();
 const input=page.getByLabel('发送消息',{exact:true});await input.fill('键盘中的草稿');
 const noOuterScroll=()=>page.evaluate(()=>document.documentElement.scrollHeight<=window.innerHeight+1&&document.body.scrollHeight<=window.innerHeight+1&&window.scrollY===0);
 await expect.poll(noOuterScroll).toBe(true);
 await expect(page.locator('.composer-footer,.workspace-toolbar')).toHaveCount(0);
 await expect(page.getByText(/Shift \+ Enter|输入约|（估算）|摘要约|已压缩 \d|包含角色设定/)).toHaveCount(0);
 const trigger=page.getByRole('button',{name:'上下文占用',exact:true});
 expect(await trigger.evaluate(e=>!!e.closest('.composer-inner'))).toBe(true);
 await expect(trigger).toHaveText(/^\d+%$/);
 const composer=page.locator('.composer');const before=await composer.boundingBox();await trigger.click();
 await expect(page.getByRole('heading',{name:'上下文占用',exact:true})).toBeVisible();
 await expect(page.locator('.context-details')).toContainText(/\d[\d,]* \/ 32,768 tokens/);
 expect(await composer.boundingBox()).toEqual(before);await page.keyboard.press('Escape');await input.focus();
 await page.evaluate(()=>{Object.assign(window.visualViewport!,{height:420,offsetTop:40});window.visualViewport!.dispatchEvent(new Event('resize'));window.visualViewport!.dispatchEvent(new Event('scroll'));});
 await expect.poll(()=>page.locator('.shell').evaluate(e=>Math.round(e.getBoundingClientRect().height))).toBe(420);
 await expect.poll(()=>page.locator('.shell').evaluate(e=>Math.round(e.getBoundingClientRect().top))).toBe(40);
 if(page.viewportSize()!.width<641)await expect(page.getByRole('navigation',{name:'主要导航'})).toBeHidden();
 const bounds=await composer.boundingBox();expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(461);
 await expect(input).toHaveValue('键盘中的草稿');await expect.poll(noOuterScroll).toBe(true);
 await expect.poll(()=>page.getByRole('log').evaluate(e=>e.scrollHeight>e.clientHeight)).toBe(true);
 await page.getByRole('log').evaluate(e=>e.scrollTop=0);await expect.poll(()=>page.getByRole('log').evaluate(e=>e.scrollTop)).toBe(0);
 await expect(page.locator('.shell')).toHaveScreenshot('chat-keyboard-viewport.png',{animations:'disabled',caret:'hide'});
 await page.evaluate(()=>{Object.assign(window.visualViewport!,{height:window.innerHeight,offsetTop:0});window.visualViewport!.dispatchEvent(new Event('resize'));});
 if(page.viewportSize()!.width<641)await expect(page.getByRole('navigation',{name:'主要导航'})).toBeHidden();else await expect(page.getByRole('navigation',{name:'主要导航'})).toBeVisible();await expect.poll(noOuterScroll).toBe(true);
 await input.fill('多行草稿\n'.repeat(20));await expect.poll(noOuterScroll).toBe(true);
 await expect(input).toBeInViewport();await shot(page,'chat-viewport-restored.png');
 await nav(page,'设置');await expect(page.getByRole('heading',{name:'对话设置',exact:true})).toBeVisible();
 expect(await page.locator('.shell').evaluate(e=>getComputedStyle(e).position)).not.toBe('fixed');
});


test('mobile conversations hide navigation and restore it in the session list',async({page})=>{
 test.skip(page.viewportSize()!.width>=641,'Mobile conversation navigation');
 await fixture(page);const navigation=page.getByRole('navigation',{name:'主要导航'});
 await expect(navigation).toBeVisible();await startConversation(page);
 await expect(navigation).toBeHidden();const input=page.getByLabel('发送消息',{exact:true});await input.fill('返回后保留的草稿');
 const composer=await page.locator('.composer').boundingBox();expect(Math.round(composer!.y+composer!.height)).toBe(page.viewportSize()!.height);
 await shot(page,'chat-mobile-immersive.png');
 await page.getByRole('button',{name:'返回会话列表'}).click();await expect(navigation).toBeVisible();await shot(page,'chat-mobile-session-list.png');
 await page.getByRole('button',{name:'港城的雨夜 岚'}).click();await expect(navigation).toBeHidden();await expect(input).toHaveValue('返回后保留的草稿');
 await page.getByRole('button',{name:'删除会话',exact:true}).click();await page.getByRole('button',{name:'确认',exact:true}).click();await expect(navigation).toBeVisible();await expect(input).toHaveCount(0);
});

test('model phases share expandable streaming reasoning without a system loading bar',async({page})=>{
 await fixture(page);await startConversation(page);
 await expect(page.getByRole('progressbar',{name:'加载进度'})).toHaveCount(0);
 await page.evaluate(()=>{const original=window.fetch;window.fetch=async(...args)=>{
  const response=await original(...args);if(!String(args[0]).endsWith('/generate'))return response;
  const frames=(await response.text()).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
  const start=frames.find(e=>e.type==='start');
  return new Response(new ReadableStream({start(controller){const send=(e:unknown)=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(e)+'\n\n'));
   send(start);send({type:'progress',messageId:start.messageId,target:'body',phase:'prefill'});
   Object.assign(window,{advanceModelPhase:(phase:string,text?:string)=>{
    if(phase==='done'){for(const event of frames.filter(e=>e.type!=='start'))send(event);controller.close();return;}
    if(phase==='generation')send({type:'delta',text:'岚把热茶放在桌上。'});
    send({type:'progress',messageId:start.messageId,target:'body',phase,text});
   }});
  }}),{headers:response.headers});
 };});
 const advance=(phase:string,text?:string)=>page.evaluate(({phase,text})=>{(window as typeof window&{advanceModelPhase:(phase:string,text?:string)=>void}).advanceModelPhase(phase,text);},{phase,text});
 const input=page.getByLabel('发送消息',{exact:true});await input.fill('今晚发生了什么？');await input.press('Enter');
 const progress=page.locator('.agent-activity[data-phase]');await expect(progress).toHaveAttribute('data-phase','prefill');await expect(progress.getByRole('status')).toHaveText('处理中');await expect(progress.locator('summary')).toHaveCount(0);await expect(progress.locator('.activity-result')).toHaveCount(0);await expect(page.getByRole('progressbar')).toHaveCount(0);await shot(page,'chat-prefill.png');
 await advance('reasoning','先确认旅人刚才的问题。');await expect(progress.getByRole('status')).toHaveText('思考中');await progress.locator('summary').focus();await page.keyboard.press('Enter');await expect(progress.getByLabel('思考过程')).toHaveText('先确认旅人刚才的问题。');
 await advance('reasoning','再结合旅店里已经发生的事。');await expect(progress.getByLabel('思考过程')).toContainText('再结合旅店里已经发生的事。');
 const [sBox,rBox]=await Promise.all([progress.locator('summary').boundingBox(),progress.locator('.activity-result').boundingBox()]);expect(rBox!.y).toBeGreaterThan(sBox!.y+sBox!.height+3);await shot(page,'chat-reasoning.png');
 await advance('generation');expect(await progress.evaluate(el=>Boolean(el.compareDocumentPosition(el.closest('.message-body')!.querySelector('.message-text')!)&Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);await expect(progress.getByRole('status')).toHaveText('生成中');await expect(progress).toHaveAttribute('open','');await expect(progress.getByLabel('思考过程')).toBeVisible();await expect(page.locator('.message-text').last()).not.toContainText('先确认');await expect(page.getByRole('progressbar')).toHaveCount(0);await shot(page,'chat-generating.png');
 await page.evaluate(()=>document.documentElement.classList.add('dark'));await shot(page,'chat-reasoning-dark.png');
 if(page.viewportSize()!.width>639){await page.setViewportSize({width:1280,height:600});await expect(page.getByRole('button',{name:'停止',exact:true})).toBeInViewport();await shot(page,'chat-reasoning-short.png');}
 await advance('done');await expect(progress).toHaveCount(0);await expect(page.getByRole('button',{name:'会话设置'})).toBeEnabled();await expect(page.getByRole('progressbar')).toHaveCount(0);
});

test('greeting picker defaults to random and allows choosing before creation',async({page})=>{
 await fixture(page);let creations=0;page.on('request',r=>{if(r.url().endsWith('/api/sessions')&&r.method()==='POST')creations++;});
 await page.getByRole('button',{name:'开始对话',exact:true}).click();
 await expect(page.getByRole('button',{name:/随机开场/})).toHaveAttribute('aria-pressed','true');await shot(page,'greeting-picker.png');
 await page.getByRole('button',{name:/开场白 2/}).click();await expect(page.getByRole('button',{name:/开场白 2/})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('button',{name:'取消',exact:true}).click();expect(creations).toBe(0);
 await nav(page,'设置');await page.getByRole('button',{name:'切换深色模式'}).last().click();await nav(page,'角色库');await page.getByRole('button',{name:'开始对话',exact:true}).click();await expect(page.getByRole('button',{name:/随机开场/})).toHaveAttribute('aria-pressed','true');await shot(page,'greeting-picker-dark.png');
 const started=page.waitForRequest(r=>r.url().endsWith('/api/sessions')&&r.method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'开始对话',exact:true}).click();expect([0,1]).toContain((await started).postDataJSON().greeting);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('greeting selection remains reachable on short screens and submits the chosen opening',async({page})=>{
 await page.setViewportSize({width:page.viewportSize()!.width,height:500});
 await fixture(page);
 let creations=0;page.on('request',request=>{if(request.url().endsWith('/api/sessions')&&request.method()==='POST')creations++;});
 await page.getByRole('button',{name:'开始对话',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByRole('button',{name:/随机开场/})).toHaveAttribute('aria-pressed','true');
 const chosen=dialog.getByRole('button',{name:/开场白 2/});await chosen.click();
 await expect(chosen).toHaveAttribute('aria-pressed','true');expect(creations).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const confirm=dialog.getByRole('button',{name:'开始对话',exact:true});await confirm.scrollIntoViewIfNeeded();await expect(confirm).toBeInViewport();
 const started=page.waitForRequest(request=>request.url().endsWith('/api/sessions')&&request.method()==='POST');
 await confirm.click();expect((await started).postDataJSON()).toEqual({characterId:'c1',greeting:1});
 await expect(dialog).toHaveCount(0);await expect(page.getByLabel('发送消息',{exact:true})).toBeVisible();expect(creations).toBe(1);
});


test('character images load directly under the production CSP without authenticated image requests',async({page})=>{
 const csp=readFileSync(new URL('../public/_headers',import.meta.url),'utf8').split('Content-Security-Policy: ')[1].trim();
 await page.route('**/e2e/index.html',async route=>{const response=await route.fetch();await route.fulfill({response,headers:{...response.headers(),'Content-Security-Policy':csp}});});
 const avatarId='c51f7180-6795-4a3a-8ec6-060ebc3fe98b',portraitId='a51f7180-6795-4a3a-8ec6-060ebc3fe98b';
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPoWDDzPwAGNgLBEfPgRwAAAABJRU5ErkJggg==','base64');
 const images:string[]=[],proxy:string[]=[];
 page.on('request',request=>{if(/\/api\/characters\/[^/]+\/(avatar|portrait)$/.test(new URL(request.url()).pathname))proxy.push(request.url());});
 await page.route('https://media.hasbai.xyz/**',async route=>{images.push(route.request().url());expect(route.request().headers().authorization).toBeUndefined();await route.fulfill({contentType:'image/png',body:png});});
 await fixture(page);
 const asset={...character,hasAvatar:true,hasPortrait:true,avatarImageId:avatarId,portraitImageId:portraitId};
 await page.route('**/api/characters',route=>route.fulfill({json:{characters:[asset]}}));
 await page.route('**/api/characters/c1',route=>route.fulfill({json:asset}));
 await page.reload();
 await expect.poll(()=>page.locator('.avatar img').evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBe(1);
 await page.getByRole('button',{name:/岚.*测试作者/}).click();
 await expect.poll(()=>page.getByAltText('角色立绘',{exact:true}).evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBe(1);
 expect(images.some(url=>url.includes('format=webp/'+avatarId))).toBe(true);
 expect(images.some(url=>url.includes('format=webp/'+portraitId))).toBe(true);
 expect(proxy).toEqual([]);
});

test('greeting options and form fields keep hover feedback without focus borders',async({page})=>{
 await fixture(page);
 const search=page.getByLabel('搜索角色',{exact:true});
 const before=await search.evaluate(el=>({border:getComputedStyle(el).borderColor,shadow:getComputedStyle(el).boxShadow}));
 await search.focus();
 expect(await search.evaluate(el=>({border:getComputedStyle(el).borderColor,shadow:getComputedStyle(el).boxShadow}))).toEqual(before);
 expect(await search.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('none');
 await page.getByRole('button',{name:'开始对话',exact:true}).click();
 // bits-ui moves initial focus one frame after mount; wait for it so option.focus() is not overwritten.
 const picker=page.getByRole('dialog');await expect.poll(()=>picker.evaluate(el=>el.contains(document.activeElement))).toBe(true);
 const option=page.getByRole('button',{name:'开场白 2',exact:true});
 await option.focus();expect(await option.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('none');
 await page.keyboard.press('Enter');await expect(option).toHaveAttribute('aria-pressed','true');
 await expect(page.getByLabel('开场白预览',{exact:true})).toContainText(raw.data.alternate_greetings[0]);
 if(page.viewportSize()!.width>640){const background=await option.evaluate(el=>getComputedStyle(el).backgroundColor);await option.hover();await expect.poll(()=>option.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(background);}
});

test('single and long greetings keep the preview and actions usable on short screens',async({page})=>{
 await fixture(page);
 const single=structuredClone(raw);single.data.alternate_greetings=[];
 await page.route('**/api/characters/c1',route=>route.fulfill({json:{...character,card:single}}));
 await page.getByRole('button',{name:'开始对话',exact:true}).click();
 await expect(page.getByRole('button',{name:/随机开场/})).toHaveCount(0);
 await expect(page.getByLabel('开场白预览',{exact:true})).toContainText(raw.data.first_mes);
 await page.getByRole('button',{name:'取消',exact:true}).click();
 const many=structuredClone(raw);many.data.first_mes='长篇开场白。'.repeat(600);many.data.alternate_greetings=Array.from({length:20},(_,i)=>'第 '+(i+2)+' 个开场。'.repeat(400));
 await page.route('**/api/characters/c1',route=>route.fulfill({json:{...character,card:many}}));
 await page.setViewportSize({width:page.viewportSize()!.width,height:500});
 await page.getByRole('button',{name:'开始对话',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByRole('button',{name:'开始对话',exact:true})).toBeInViewport();
 const last=dialog.getByRole('button',{name:'开场白 21',exact:true});await last.focus();await page.keyboard.press('Enter');
 await expect(last).toHaveAttribute('aria-pressed','true');
 await expect(page.getByLabel('开场白预览',{exact:true})).toContainText('第 21 个开场。');
 await expect(dialog.getByRole('button',{name:'开始对话',exact:true})).toBeInViewport();
 const copy=page.locator('.greeting-copy');expect(await copy.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
 await copy.evaluate(el=>el.scrollTop=el.scrollHeight);expect(await copy.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
 await shot(page,'greeting-picker-short.png');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('settings actions align and highlighting a model preserves the checked row', async ({ page }) => {
  await fixture(page);
  await nav(page, '设置');
  const about = page.getByRole('link', { name: '关于', exact: true });
  const theme = page.locator('.page-head').getByRole('button', { name: '切换深色模式' });
  await expect(page.locator('.settings-form')).toBeVisible();
  const aboutBox = (await about.boundingBox())!;
  const themeBox = (await theme.boundingBox())!;
  const form = (await page.locator('.settings-form').boundingBox())!;
  expect(aboutBox.height).toBeGreaterThanOrEqual(44);
  expect(aboutBox.height).toBe(themeBox.height);
  expect(aboutBox.y).toBeCloseTo(themeBox.y, 0);
  expect(themeBox.x + themeBox.width).toBeCloseTo(form.x + form.width, 0);
  await expect(about).toHaveCSS('border-top-width', '0px');

  const checked = page.getByRole('option', { name: /qwen3/ });
  const adjacent = page.getByRole('option', { name: /chat-b/ });
  await checked.click();
  await adjacent.hover();
  await expect(adjacent).toHaveAttribute('aria-selected', 'true');
  await expect(checked).toHaveAttribute('aria-checked', 'true');
  const previous = (await adjacent.boundingBox())!;
  expect((await checked.boundingBox())!.y).toBeGreaterThan(previous.y + previous.height);
  const highlight = await adjacent.evaluate(el => getComputedStyle(el).backgroundColor);
  await expect(checked).not.toHaveCSS('background-color', highlight);
});

test('platform model selection remains usable in light dark and short settings',async({page})=>{
 await fixture(page);await nav(page,'设置');
 const model=page.getByRole('combobox',{name:'对话模型'});await expect(model).toBeVisible();
 await expect(page.getByRole('listbox').getByRole('option')).toHaveText([/RP 动态路由/,/claude-x/,/chat-b/,/qwen3/]);
 await expect(page.getByText('/ anthropic',{exact:true})).toBeVisible();await expect(page.getByText('main',{exact:true})).toBeVisible();
 await model.fill('claude');await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);await model.fill('');await expect(page.getByRole('listbox').getByRole('option')).toHaveText([/RP 动态路由/,/claude-x/,/chat-b/,/qwen3/]);await model.fill('main');await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(2);await model.fill('');await expect(page.getByRole('listbox').getByRole('option')).toHaveText([/RP 动态路由/,/claude-x/,/chat-b/,/qwen3/]);
 await pickModel(page,/qwen3/);await shot(page,'model-selection.png');
 await page.getByRole('button',{name:'保存设置'}).click();await nav(page,'角色库');await nav(page,'设置');await expectModel(page,/qwen3/);
 await page.getByRole('button',{name:'切换深色模式'}).last().click();await shot(page,'model-selection-dark.png');
 await page.setViewportSize({width:page.viewportSize()!.width,height:568});await shot(page,'model-selection-short.png');
 await page.route('**/api/settings',route=>route.fulfill({json:{...settings,modelId:'retired-model'}}));await page.reload();
 await expect(page.getByRole('option',{name:/retired-model/})).toHaveAttribute('aria-checked','true');await expect(page.getByRole('option',{name:/retired-model/})).toHaveAttribute('aria-disabled','true');
 await pickModel(page,/RP 动态路由/);
 await page.route('**/api/models',route=>route.fulfill({status:502,json:{message:'AI 平台模型列表暂时不可用，请重试'}}));await page.reload();
 await expect(page.getByRole('alert')).toContainText('AI 平台模型列表暂时不可用');await expect(model).toHaveCount(0);
 await page.unroute('**/api/models');await page.getByRole('button',{name:'重试',exact:true}).click();await expect(model).toBeVisible();
});

test('chat avatar and adjustable portrait background persist with session settings',async({page})=>{
 const artwork='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600"><rect width="400" height="600" rx="30" fill="#adc9bd"/><circle cx="200" cy="165" r="70" fill="#344f55"/><path d="M70 600V390Q70 270 200 270Q330 270 330 390V600Z" fill="#497c72"/></svg>';
 let broken=false;
 await page.route('https://media.hasbai.xyz/**',route=>broken?route.fulfill({status:404}):route.fulfill({contentType:'image/svg+xml',body:artwork}));
 await fixture(page,{media:true});await startConversation(page);
 const avatar=page.locator('.chat-character-avatar img'),background=page.locator('.chat-portrait-background');
 await expect(avatar).toBeVisible();await expect.poll(()=>avatar.evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBe(400);await expect(background).toHaveCount(0);
 await page.getByRole('button',{name:'会话设置'}).click();await page.getByLabel('使用角色立绘',{exact:true}).check();
 const opacity=page.getByLabel('背景不透明度');await opacity.evaluate((el:HTMLInputElement)=>{el.value='35';el.dispatchEvent(new Event('input',{bubbles:true}));});
 await expect(page.getByText('35%',{exact:true})).toBeVisible();await shot(page,'chat-background-settings.png');
 await page.getByRole('button',{name:'保存',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
 await expect(background).toHaveCSS('opacity','0.35');await expect.poll(()=>background.evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBe(400);
 await page.getByLabel('发送消息',{exact:true}).fill('立绘背景下的草稿');await shot(page,'chat-background.png');
 await page.evaluate(()=>document.documentElement.classList.add('dark'));await shot(page,'chat-background-dark.png');
 await page.getByRole('button',{name:'会话设置'}).click();await expect(page.getByLabel('使用角色立绘',{exact:true})).toBeChecked();await expect(opacity).toHaveValue('35');
 await opacity.evaluate((el:HTMLInputElement)=>{el.value='0';el.dispatchEvent(new Event('input',{bubbles:true}));});await page.getByRole('button',{name:'保存',exact:true}).click();await expect(background).toHaveCSS('opacity','0');
 await page.getByRole('button',{name:'会话设置'}).click();await page.getByLabel('使用角色立绘',{exact:true}).uncheck();await page.getByRole('button',{name:'保存',exact:true}).click();await expect(background).toHaveCount(0);
 await expect(page.getByLabel('发送消息',{exact:true})).toHaveValue('立绘背景下的草稿');
 await nav(page,'设置');await page.getByLabel('使用角色立绘',{exact:true}).check();await page.getByRole('button',{name:'保存设置',exact:true}).click();await expect(page.getByRole('status')).toHaveText('已保存');
 await nav(page,'角色库');await nav(page,'设置');await expect(page.getByLabel('使用角色立绘',{exact:true})).toBeChecked();
 broken=true;
 await page.route('**/api/sessions/s1',route=>route.fulfill({json:{session:{...session,settings:{...settings,characterBackground:true,backgroundOpacity:35},avatarImageId:'b51f7180-6795-4a3a-8ec6-060ebc3fe98b',portraitImageId:'d51f7180-6795-4a3a-8ec6-060ebc3fe98b'},messages:[greeting],activities:[]}}));
 await nav(page,'对话');await page.getByRole('button',{name:/港城的雨夜/}).click();
 await expect(page.locator('.chat-character-avatar img')).toHaveCount(0);await expect(page.locator('.chat-character-avatar')).toHaveText('岚');await expect(background).toHaveCount(0);
});

test('PWA reloads online and offline when the host redirects index.html to root', async ({page, context}) => {
  await context.route('**/index.html', route => route.fulfill({status: 307, headers: {location: '/'}}));
  await page.goto('/#settings');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  expect(await page.evaluate(async () => (await caches.match('/'))?.redirected)).toBe(false);
  for (const offline of [false, true]) {
    await context.setOffline(offline);
    const response = await page.reload();
    expect(response?.fromServiceWorker()).toBe(true);
    await expect(page.getByRole('button', {name: '添加服务'})).toBeVisible();
  }
});

test('local provider configuration', async ({page, context}) => {
  const endpoint = 'https://example.test/v1';
  let calls = 0;
  const serverRequests: string[] = [];
  page.on('request', req => {if (new URL(req.url()).pathname.startsWith('/api/')) serverRequests.push(req.url());});
  await page.route(endpoint + '/models', route => route.fulfill({json: {data:[{id:'demo', context_length:8192}]}}));
  await page.route(endpoint + '/chat/completions', async route => {
    const request = route.request();
    expect(request.headers().authorization).toBe('Bearer test-value');
    const payload = request.postDataJSON();
    expect(payload.model).toBe('demo');
    expect(payload.top_k).toBe(20);
    expect(payload.reasoning_effort).toBe('none');
    expect(payload.chat_template_kwargs.enable_thinking).toBe(false);
    expect(payload.messages[0].content).toContain(raw.data.description);
    calls++;
    if (calls === 1) {
      const tool = {index:0, id:'search', type:'function', function:{name:'search_memory', arguments:JSON.stringify({query:'地图'})}};
      const chunk = {choices:[{delta:{content:'岚打开抽屉。',tool_calls:[tool]},finish_reason:'tool_calls'}]};
      await route.fulfill({contentType:'text/event-stream', body:'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n'});
      return;
    }
    if (payload.response_format) {
      expect(payload.messages.slice(-4, -1)).toMatchObject([
        {role:'assistant',content:'岚打开抽屉。'}, {role:'tool',tool_call_id:'search'}, {role:'assistant',content:'岚递来一张地图。'},
      ]);
    }
    const content = payload.response_format ? JSON.stringify({choices:['打开窗户','喝一口热茶','拿起地图']}) : '岚递来一张地图。';
    const chunk = {choices:[{delta:{content}, finish_reason:'stop'}]};
    await route.fulfill({contentType:'text/event-stream', body:'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n'});
  });
  await page.goto('/#settings');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.getByRole('button',{name:'添加服务'}).click();
  await page.getByLabel('服务名称').fill('本地测试');
  await page.getByLabel('API 地址').fill(endpoint);
  await page.getByLabel('API Key').fill('test-value');
  await page.getByRole('button',{name:'获取模型'}).click();
  await expect(page.getByLabel('选择服务模型')).toHaveText('demo');
  await page.getByLabel('扩展采样参数',{exact:true}).check();
  await page.locator('#provider-name').focus();
  await shot(page,'provider.png');
  await page.getByRole('button',{name:'保存服务'}).click();
  const editProvider = page.getByRole('button', { name: '编辑服务 本地测试' });
  await expect(editProvider).toBeVisible();
  await expect(editProvider).toHaveCSS('border-top-width', '0px');
  const iconBox = (await editProvider.boundingBox())!;
  expect(iconBox.width).toBeGreaterThanOrEqual(44);
  expect(iconBox.width).toBe(iconBox.height);
  await page.getByRole('button',{name:'保存设置'}).click();
  await expect(page.getByRole('status')).toHaveText('已保存');
  await nav(page,'角色库');
  await page.getByLabel('导入角色卡',{exact:true}).setInputFiles({name:'card.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))});
  await startConversation(page);
  const input = page.getByLabel('发送消息',{exact:true});
  await input.fill('有地图吗？');
  await input.press('Enter');
  await expect(page.locator('.candidate-button')).toHaveCount(3);
  expect(calls).toBe(3);
  const download = page.waitForEvent('download');
  await page.getByRole('button',{name:'对话记录'}).click();await page.getByRole('button',{name:'导出 JSONL'}).click();await page.keyboard.press('Escape');
  const transcript = readFileSync(await (await download).path(), 'utf8');
  expect(transcript).toContain('岚递来一张地图。');
  expect(transcript).not.toContain('test-value');
  await context.setOffline(true);
  await page.reload();
  await page.locator('.conversation-list button').filter({hasText:'岚'}).first().click();
  await expect(page.getByText('岚打开抽屉。岚递来一张地图。',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'删除会话'}).click();
  await page.getByRole('button',{name:'确认'}).click();
  await expect(page.locator('.conversation-list button').filter({hasText:'岚'})).toHaveCount(0);
  expect(serverRequests).toEqual([]);
});

test('standard provider compresses history for the complete candidate request', async ({page}) => {
  const endpoint = 'https://standard.test/v1';
  const opening = '山'.repeat(1550);
  const reply = '水'.repeat(1450);
  const stages: string[] = [];
  await page.route(endpoint + '/models', route => route.fulfill({json:{data:[{id:'strict',context_length:4096}]}}));
  await page.route(endpoint + '/chat/completions', async route => {
    const body = route.request().postDataJSON();
    for (const key of ['min_p','repetition_penalty','chat_template_kwargs','top_k','reasoning_effort']) {
      expect(body).not.toHaveProperty(key);
    }
    let content = reply;
    if (body.response_format) {
      stages.push('director');
      expect(body.messages[0].content).toContain('在山中');
      expect(body.messages.at(-2).content).toBe(reply);
      content = JSON.stringify({choices:['休息','继续','返回']});
    } else if (body.messages.at(-1).content === DEFAULT_PROMPTS.summaryTask) {
      stages.push('summary');
      expect(body.messages[0].content).toBe(opening);
      content = '在山中';
    } else {
      stages.push('body');
      expect(body.messages.at(-2).content).toBe(opening);
    }
    await route.fulfill({json:{choices:[{message:{content},finish_reason:'stop'}]}});
  });
  await page.goto('/#settings');
  await page.getByRole('button',{name:'添加服务'}).click();
  await page.getByLabel('API 地址').fill(endpoint);
  await page.getByRole('button',{name:'获取模型'}).click();
  await expect(page.getByLabel('选择服务模型')).toHaveText('strict');
  await page.getByRole('button',{name:'保存服务'}).click();
  await page.getByRole('button',{name:'保存设置'}).click();
  await expect(page.getByRole('status')).toHaveText('已保存');
  await nav(page,'角色库');
  const card = {name:'岚', first_mes:opening, alternate_greetings:[opening]};
  await page.getByLabel('导入角色卡',{exact:true}).setInputFiles({name:'card.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(card))});
  await startConversation(page);
  const input = page.getByLabel('发送消息',{exact:true});
  await input.fill('接下来呢？');
  await input.press('Enter');
  await expect(page.locator('.candidate-button')).toHaveCount(3);
  expect(stages).toEqual(['body','summary','director']);
});

test('manual model learns the upstream limit and retries only after compression', async ({page}) => {
  const endpoint = 'https://manual.test/v1';
  const stages: string[] = [];
  await page.route(endpoint + '/chat/completions', async route => {
    const body = route.request().postDataJSON();
    expect(body.model).toBe('manual');
    if (!stages.length) {
      stages.push('rejected');
      expect(body.messages.at(-2).content).toMatch(/雨很大|海风/);
      await route.fulfill({status:400, json:{error:{message:'Maximum context length is 4096 tokens.'}}});
      return;
    }
    let content: string;
    if (body.messages.at(-1).content === DEFAULT_PROMPTS.summaryTask) {
      stages.push('summary');
      content = '岚在旅店。';
    } else {
      expect(body.messages[0].content).toContain('岚在旅店。');
      if (body.response_format) {
        stages.push('director');
        content = JSON.stringify({choices:['坐下','喝茶','看地图']});
      } else {
        stages.push('retry');
        expect(body.messages.at(-1).content).toContain('有空房吗');
        content = '岚取下柜台上的钥匙。';
      }
    }
    await route.fulfill({json:{choices:[{message:{content},finish_reason:'stop'}]}});
  });
  await page.goto('/#settings');
  await page.getByRole('button',{name:'添加服务'}).click();
  await page.getByLabel('API 地址').fill(endpoint);
  await page.getByLabel('模型 ID',{exact:true}).fill('manual');
  await page.getByRole('button',{name:'保存服务'}).click();
  await page.getByRole('button',{name:'保存设置'}).click();
  await expect(page.getByRole('status')).toHaveText('已保存');
  await nav(page,'角色库');
  await page.getByLabel('导入角色卡',{exact:true}).setInputFiles({name:'card.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))});
  await startConversation(page);
  const input = page.getByLabel('发送消息',{exact:true});
  await input.fill('有空房吗？');
  await input.press('Enter');
  await expect(page.locator('.candidate-button')).toHaveCount(3);
  expect(stages).toEqual(['rejected','summary','retry','director']);
  await page.reload();
  await page.locator('.conversation-list button').filter({hasText:'岚'}).first().click();
  await page.getByRole('button',{name:'上下文占用',exact:true}).click();
  await expect(page.locator('.context-details')).toContainText('/ 4,096 tokens');
});
