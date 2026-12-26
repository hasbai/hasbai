import { backups } from './backups';
import { syncConfiguration } from './sync';
import { observeRequest } from '@hasbai/observability';
import { identity, authenticatedUsername, AuthError } from './auth';
import { body, boundedBody, HttpError, json } from './http';
import { discover, download } from './discovery';
import { modelInput, modelOptions, validateModel } from './models';
import { callSession, sessionStub } from './session-object';
export { TavernSession } from './session-object';
export { MessageInbox } from './message-inbox';
import { telegramWebhook } from './telegram-webhook';
import { channelApi } from './channels';
import { character, installCard, jsonFile, ownedBooks, session, settings, userSettings, worldbook, type BookRow, type CharacterRow } from './store';
import { MAX_FILE_BYTES, object, parseBook, parseCard, string } from '../shared/cards';
import { generateCharacter } from './character-generation';
import { characterForm, characterImages, generateCharacterImage } from './character-avatar';
import { readPrompts, savePrompts } from './prompts';
import { characterImageUrl } from '../shared/character-images';
export default {
 async fetch(request:Request,env:Env,ctx:Pick<ExecutionContext,'waitUntil'>):Promise<Response> {
  return observeRequest(request,'tavern',env.VERSION?.id,async()=>{
  const url=new URL(request.url),p=url.pathname,method=request.method;
  try {
   if(p==='/health')return json({ok:true,service:'tavern',version:env.VERSION.id});
   if(p==='/api/messaging/telegram/webhook'&&method==='POST')return await telegramWebhook(request,env);
   if(!p.startsWith('/api/'))return env.ASSETS.fetch(request);
   const user=await identity(request,env),owner=user.sub;
   if(method!=='GET' && request.headers.has('Origin') && request.headers.get('Origin')!==url.origin)throw new HttpError(403,'请求来源无效');
   const backup=p.match(/^\/api\/sync\/backups(?:\/([^/]+))?$/);
   if(backup)return await backups(request,env,owner,backup[1]);
   if(p==='/api/sync')return await syncConfiguration(request,env,owner);
   if(p.startsWith('/api/messaging/')){const response=await channelApi(request,env,user,p,()=>body(request));if(response)return response;}
   if(p==='/api/models' && method==='GET')return json({models:await modelOptions(env,ctx)});
   if(p==='/api/prompts'){
    if(method==='GET')return json({...await readPrompts(env),admin:user.admin});
    if(method==='PUT'){
     if(!user.admin)throw new HttpError(403,'需要酒馆管理权限');
     return json({...await savePrompts(env,(await body(request)).texts),admin:true});
    }
   }
   if(p==='/api/settings'){
    if(method==='GET')return json(await userSettings(env,owner));
    if(method==='PUT'){const data=settings(await body(request));modelInput(data);await validateModel(env,ctx,data.modelId);await env.DB.prepare('INSERT INTO settings(owner,settings_json) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET settings_json=excluded.settings_json').bind(owner,JSON.stringify(data)).run();return json(data);}
   }
   if(p==='/api/discover' && method==='GET'){
    const query=(url.searchParams.get('q')??'').trim();const page=Number(url.searchParams.get('page')??'1');
    if(query.length>150 || !Number.isInteger(page) || page<1 || page>10000)throw new HttpError(400,'搜索条件无效');
    const source=url.searchParams.get('source')??'chub',sort=url.searchParams.get('sort')??(source==='theatrelm'?'catalog':'popular');
    const tags=(url.searchParams.get('tags')??'').split(',').map(t=>t.trim()).filter(Boolean);
    if(tags.length>6||tags.some(t=>t.length>60))throw new HttpError(400,'分类条件无效');
    return json(await discover(env,source,query,page,sort,tags));
   }
   if(p==='/api/install' && method==='POST'){
    const d=await body(request),source=string(d.source),id=string(d.id),card=await download(env,source,id);
    return json(await installCard(env,owner,card.bytes,card.filename,source,card.sourceUrl,id,{},request),201);
   }
   if(p==='/api/characters'){
    if(method==='GET'){const rows=await env.DB.prepare('SELECT * FROM characters WHERE owner=? ORDER BY created_at DESC').bind(owner).all<CharacterRow>();return json({characters:rows.results.map(r=>character(r))});}
    if(method==='POST'){
     if(request.headers.get('Content-Type')?.startsWith('multipart/form-data')){
      const {card,images}=await characterForm(request,env);
      return json(await installCard(env,owner,new TextEncoder().encode(JSON.stringify(card)),'character.json','','','',images,request),201);
     }
     const bytes=await boundedBody(request,MAX_FILE_BYTES),filename=decodeURIComponent(request.headers.get('X-Filename')??'character.json');
     return json(await installCard(env,owner,bytes,filename,'','','',{},request),201);
    }
   }
   if(p==='/api/characters/generate'&&method==='POST')return json({card:await generateCharacter(request,env,authenticatedUsername(user))});
   const imageGeneration=p.match(/^\/api\/characters\/(avatar|portrait)\/generate$/);
   if(imageGeneration&&method==='POST')return await generateCharacterImage(request,env,imageGeneration[1] as 'avatar'|'portrait');
   const char=p.match(/^\/api\/characters\/([^/]+)(?:\/(export|avatar|portrait))?$/);
   if(char){
    const row=await env.DB.prepare('SELECT * FROM characters WHERE owner=? AND id=?').bind(owner,char[1]).first<CharacterRow>();if(!row)throw new HttpError(404,'角色不存在');
    if(method==='GET'&&char[2]==='export'){
     if(url.searchParams.get('original')==='true'){const file=await env.FILES.get(row.original_key);if(!file)throw new HttpError(404,'原卡不存在');return new Response(file.body,{headers:{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(row.original_filename)}`,'Cache-Control':'no-store'}});}
     return jsonFile(JSON.parse(row.card_json),row.name+'.json');
    }
    if(method==='GET'&&(char[2]==='avatar'||char[2]==='portrait')){
     const kind=char[2] as 'avatar'|'portrait',imageId=kind==='avatar'?row.avatar_image_id:row.portrait_image_id;
     if(imageId)return new Response(null,{status:302,headers:{Location:characterImageUrl(imageId,kind),'Cache-Control':'no-store'}});
     throw new HttpError(404,kind==='portrait'?'立绘不存在':'头像不存在');
    }
    if(!char[2]&&method==='GET')return json(character(row,true));
    if(!char[2]&&method==='PATCH'){
     const value=request.headers.get('Content-Type')?.startsWith('multipart/form-data')?await characterForm(request,env):await (async()=>{const data=await body(request);return {card:object(data.card),images:await characterImages(request,env,data)};})();
     const raw=value.card,c=parseCard(raw);const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(raw))))).map(n=>n.toString(16).padStart(2,'0')).join('');
     const avatarId=value.images.avatarImageId??row.avatar_image_id,portraitId=value.images.portraitImageId??row.portrait_image_id;
     await env.DB.prepare('UPDATE characters SET name=?,description=?,creator=?,tags_json=?,card_json=?,format=?,content_hash=?,avatar_image_id=?,portrait_image_id=? WHERE owner=? AND id=?').bind(c.data.name,c.data.description.slice(0,350),c.data.creator,JSON.stringify(c.data.tags),JSON.stringify(raw),c.format,hash,avatarId,portraitId,owner,row.id).run();
     return json(character({...row,name:c.data.name,description:c.data.description.slice(0,350),creator:c.data.creator,tags_json:JSON.stringify(c.data.tags),card_json:JSON.stringify(raw),format:c.format,avatar_image_id:avatarId,portrait_image_id:portraitId},true));
    }
    if(!char[2]&&method==='DELETE'){await env.DB.prepare('DELETE FROM characters WHERE owner=? AND id=?').bind(owner,row.id).run();await env.FILES.delete([row.original_key,...(row.avatar_key?[row.avatar_key]:[])]);return json({ok:true});}
   }
   if(p==='/api/worldbooks'){
    if(method==='GET'){const rows=await env.DB.prepare('SELECT * FROM worldbooks WHERE owner=? ORDER BY created_at DESC').bind(owner).all<BookRow>();return json({worldbooks:rows.results.map(worldbook)});}
    if(method==='POST'){const raw=object((await body(request)).raw),b=parseBook(raw),id=crypto.randomUUID();await env.DB.prepare('INSERT INTO worldbooks(id,owner,name,book_json,created_at) VALUES(?,?,?,?,?)').bind(id,owner,b.name,JSON.stringify(raw),Date.now()).run();return json({id,name:b.name,enabled:true,count:b.entries.length,raw,unsupported:b.unsupported},201);}
   }
   const book=p.match(/^\/api\/worldbooks\/([^/]+)(?:\/(export))?$/);
   if(book){
    const row=await env.DB.prepare('SELECT * FROM worldbooks WHERE owner=? AND id=?').bind(owner,book[1]).first<BookRow>();if(!row)throw new HttpError(404,'世界书不存在');
    if(method==='GET'&&book[2])return jsonFile(JSON.parse(row.book_json),row.name+'.json');
    if(!book[2]&&method==='PATCH'){const data=await body(request);if(data.enabled!==undefined&&typeof data.enabled!=='boolean')throw new HttpError(400,'状态无效');const raw=data.raw?object(data.raw):JSON.parse(row.book_json),b=parseBook(raw,row.name);await env.DB.prepare('UPDATE worldbooks SET name=?,book_json=?,enabled=? WHERE id=? AND owner=?').bind(b.name,JSON.stringify(raw),data.enabled===undefined?row.enabled:data.enabled?1:0,row.id,owner).run();return json(worldbook({...row,name:b.name,book_json:JSON.stringify(raw),enabled:data.enabled===undefined?row.enabled:data.enabled?1:0}));}
    if(!book[2]&&method==='DELETE'){const removed=await env.DB.prepare("DELETE FROM worldbooks WHERE id=? AND owner=? AND NOT EXISTS(SELECT 1 FROM sessions WHERE owner=? AND EXISTS(SELECT 1 FROM json_each(sessions.book_ids_json) WHERE value=?))").bind(row.id,owner,owner,row.id).run();if(!removed.meta.changes)throw new HttpError(409,'世界书仍有会话绑定');return json({ok:true});}
   }
   if(p==='/api/sessions'){
    if(method==='GET'){const rows=await env.DB.prepare('SELECT id,title,character_name,character_id,updated_at,settings_json,book_ids_json,generation_id,storage_backend FROM sessions WHERE owner=? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 200').bind(owner).all<Parameters<typeof session>[0]>();return json({sessions:rows.results.map(r=>session(r.storage_backend==='do'?{...r,generation_id:null}:r))});}
    if(method==='POST'){
     const data=await body(request),c=await env.DB.prepare('SELECT * FROM characters WHERE id=? AND owner=?').bind(string(data.characterId),owner).first<CharacterRow>();if(!c)throw new HttpError(404,'角色不存在');
     const opts=await userSettings(env,owner),card=parseCard(JSON.parse(c.card_json)),greetings=[card.data.first_mes,...card.data.alternate_greetings];
     const greeting=Number(data.greeting??0);if(!Number.isInteger(greeting)||greeting<0||greeting>=greetings.length)throw new HttpError(400,'开场白无效');
     const id=crypto.randomUUID(),now=Date.now();
     await env.DB.prepare("INSERT INTO sessions(id,owner,title,character_json,character_name,settings_json,created_at,updated_at,storage_backend,generation_id,generation_until,character_id) VALUES(?,?,?,?,?,?,?,?,'do',?,?,?)").bind(id,owner,c.name,JSON.stringify(card.raw),c.name,JSON.stringify({...opts,initialGreeting:greeting}),now,now,'do:'+id,Number.MAX_SAFE_INTEGER,c.id).run();
     return json((await callSession(env,owner,id,'read')).session,201);
    }
   }
   const chat=p.match(/^\/api\/sessions\/([^/]+)(?:\/(generate|generation|stop|skip-candidates|command|messages|export))?$/);
   if(chat){
    const id=chat[1],stub=sessionStub(env,owner,id);
    if(method==='POST'&&chat[2]==='generate'){
     const data=await body(request),username=authenticatedUsername(user);
     // Forward unchanged bytes natively. The DO owns accepted generations;
     // losing this response only detaches the viewer, never cancels inference.
     return await stub.fetch(new Request('https://session/generate',{method:'POST',headers:{'Content-Type':'application/json','X-Tavern-Owner':owner,'X-Tavern-Session':id,'X-Tavern-Username':encodeURIComponent(username)},body:JSON.stringify(data),signal:request.signal}));
    }
    if(method==='GET'&&chat[2]==='generation')return json(await callSession(env,owner,id,'generation'));
    if(method==='POST'&&chat[2]==='skip-candidates')return json(await callSession(env,owner,id,'skipCandidates',await body(request)));
    if(method==='POST'&&chat[2]==='stop')return json(await callSession(env,owner,id,'stop',await body(request)));
    if(method==='GET'&&chat[2]==='export'){
     const {row,messages,snapshots}=await callSession(env,owner,id,'export');const lines=[{user_name:JSON.parse(row.settings_json).userName,character_name:row.character_name,create_date:new Date(row.created_at).toISOString()},...messages.map(m=>({name:m.role==='user'?JSON.parse(row.settings_json).userName:row.character_name,is_user:m.role==='user',is_system:false,send_date:new Date(m.createdAt).toISOString(),mes:m.content,extra:{tavern_status:m.status,tavern_finish_reason:m.finishReason??null,ordinal:m.ordinal,...(snapshots.find(s=>s.message_id===m.id)?{tavern_agent:snapshots.find(s=>s.message_id===m.id)}:{})}}))];
     return new Response(lines.map(l=>JSON.stringify(l)).join('\n')+'\n',{headers:{'Content-Type':'application/x-ndjson','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(row.title+'.jsonl')}`,'Cache-Control':'no-store'}});
    }
    if(method==='POST'&&chat[2]==='command')return json(await callSession(env,owner,id,'command',{...await body(request),username:authenticatedUsername(user)}));
    if((method==='PATCH'||method==='DELETE')&&chat[2]==='messages')return json(await callSession(env,owner,id,'changeMessage',{...await body(request),action:method==='DELETE'?'delete':'edit',username:user.username}));
    if(!chat[2]&&method==='GET')return json(await callSession(env,owner,id,'read'));
    if(!chat[2]&&method==='PATCH')return json(await callSession(env,owner,id,'update',await body(request)));
    if(!chat[2]&&method==='DELETE')return json(await callSession(env,owner,id,'remove'));
   }
   throw new HttpError(404,'接口不存在');
  }catch(error){
   if(error instanceof HttpError||error instanceof AuthError)return json({message:error.message},error.status);
   if(error instanceof Error&&/UNIQUE constraint/i.test(error.message))return json({message:'内容已存在'},409);
   if(error instanceof Error&&/^(文件|角色|世界书|JSON|PNG|CHARX|不支持)/.test(error.message))return json({message:error.message},400);
   return json({message:'服务暂时不可用，请重试'},500);
  }
  });
 }
} satisfies ExportedHandler<Env>;
