import {test, expect, type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {authConfig} from '@hasbai/auth/config';
import {DEFAULT_SETTINGS} from '../shared/types';
import {DEFAULT_PROMPTS} from '../shared/prompts';

async function login(page:Page) {
  await page.addInitScript(({clientId,audience}) => {
    const key = '@@auth0spajs@@::' + clientId + '::';
    const user = {sub:'test-user',name:'测试账号'};
    localStorage.setItem(key+'@@user@@',JSON.stringify({id_token:'fixture', decodedToken:{user,claims:user}}));
    const scope = 'openid profile email offline_access';
    localStorage.setItem(key+audience+'::'+scope,JSON.stringify({expiresAt:Math.floor(Date.now()/1000)+3600,
      body:{access_token:'fixture',client_id:clientId,scope,audience,expires_in:3600}}));
  },authConfig);
}

test('cloud sync restores configuration without reading or replacing conversations', async ({page}) => {
  let bytes: Buffer | undefined, contentType = '', conflict = false;
  const version = {etag:'"abcd"', uploaded:'2026-01-02T03:04:05Z'};
  await login(page);
  await page.route('**/api/sync', async route => {
    const request = route.request(), headers = request.headers();
    expect(headers['x-sync-account']).toBe('test-user');
    if (request.method() === 'PUT') {
      if (bytes) {
        expect(headers['if-match']).toBe(version.etag);
        conflict = true;
        return route.fulfill({status:412,json:{message:'云端配置已更新，请刷新后重新选择'}});
      }
      expect(headers['if-none-match']).toBe('*');
      bytes = request.postDataBuffer()!;
      contentType = headers['content-type'];
      return route.fulfill({json:version});
    }
    if (headers['if-match']) return route.fulfill({body:bytes,contentType});
    return route.fulfill({contentType:'application/json',body:JSON.stringify(bytes ? version : null)});
  });
  await page.goto('/#settings');
  await expect(page.getByText('尚未上传配置')).toBeVisible();
  await page.evaluate(async ({settings,prompts}) => {
    const db = await new Promise<IDBDatabase>(resolve => { const r=indexedDB.open('hasbai-tavern');r.onsuccess=()=>resolve(r.result); });
    const tx = db.transaction(db.objectStoreNames,'readwrite');
    tx.objectStore('characters').put({id:'card',name:'岚',tags:[],unsupported:[],card:{name:'岚',description:'角色描述'},
      originalFilename:'card.json',avatarImageId:'local:card'},'card');
    tx.objectStore('worldbooks').put({id:'book',name:'小镇',enabled:true,unsupported:[],raw:{name:'小镇',entries:[{keys:['桥'],content:'小镇的桥'}]}},'book');
    tx.objectStore('providers').put([{id:'provider',name:'服务',url:'https://model.test/v1',key:'fixture-key',imageModel:'',
      models:[{id:'local/model',name:'demo',contextTokens:null}],tools:true,director:true,extensions:false}],'custom');
    tx.objectStore('preferences').put({...settings,modelId:'local/model',userName:'云端用户'},'settings');
    tx.objectStore('preferences').put(prompts,'prompts');
    tx.objectStore('preferences').put('private-cache','limit:model');
    tx.objectStore('originals').put(new Blob(['card-original']),'card');
    tx.objectStore('media').put(new Blob(['card-avatar']),'local:card');
    tx.objectStore('media').put(new Blob(['private-image']),'local:chat');
    tx.objectStore('history').put({messages:['private-message'],summary:'private-summary'},'chat');
    tx.objectStore('sessions').put({title:'private-title',avatarImageId:'local:chat'},'chat');
    await new Promise(resolve=>tx.oncomplete=resolve);
    db.close();
  },{settings:DEFAULT_SETTINGS,prompts:DEFAULT_PROMPTS});
  const act = async (name:string) => {
    await page.getByRole('button',{name,exact:true}).click();
    await page.getByRole('button',{name:'确认',exact:true}).click();
  };
  await act('上传到云端');
  await expect(page.getByText('已上传',{exact:true})).toBeVisible();
  const payload = bytes!.toString();
  expect(payload).not.toContain('private-');
  for (const piece of ['card-original','card-avatar','fixture-key','小镇的桥']) expect(payload).toContain(piece);
  await expect(page).toHaveScreenshot('sync.png',{fullPage:true});
  await act('上传到云端');
  await expect(page.getByText(/云端配置已更新/)).toBeVisible();
  expect(conflict).toBe(true);
  await page.getByRole('button',{name:'刷新云端版本'}).click();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve=>{const r=indexedDB.open('hasbai-tavern');r.onsuccess=()=>resolve(r.result);});
    const tx = db.transaction(db.objectStoreNames,'readwrite');
    for(const store of ['preferences','providers','characters','worldbooks','originals']) tx.objectStore(store).clear();
    tx.objectStore('media').delete('local:card');
    await new Promise(resolve=>tx.oncomplete=resolve);
    db.close();
  });
  await act('恢复到本机');
  await expect(page.getByLabel('你的名字')).toHaveValue('云端用户');
  await expect(page.getByRole('button',{name:'编辑服务 服务'})).toBeVisible();
  const restored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve=>{const r=indexedDB.open('hasbai-tavern');r.onsuccess=()=>resolve(r.result);});
    function get(store:string,key:string) { const r=db.transaction(store).objectStore(store).get(key);return new Promise<any>(resolve=>r.onsuccess=()=>resolve(r.result)); }
    const avatar = (await get('characters','card')).avatarImageId;
    return [(await get('history','chat')).summary,(await get('sessions','chat')).title,await (await get('media','local:chat')).text(),
      await (await get('media',avatar)).text(),await (await get('originals','card')).text(),(await get('worldbooks','book')).name];
  });
  expect(restored).toEqual(['private-summary','private-title','private-image','card-avatar','card-original','小镇']);
});

test('archive, export and back up only the selected conversation', async ({page, isMobile}) => {
  await login(page);
  let bytes:Buffer|undefined, contentType='', removed=false, corrupt=true;
  const item = {id:'backup', uploaded:'2026-01-02T03:04:05Z',title:'港城的雨夜',size:8102};
  await page.route('**/api/sync/backups**', async route => {
    const req = route.request();
    expect(req.headers()['x-sync-account']).toBe('test-user');
    if (req.method()==='POST') {
      bytes=req.postDataBuffer()!;
      contentType=req.headers()['content-type'];
      expect(decodeURIComponent(req.headers()['x-backup-title'])).toBe(item.title);
      return route.fulfill({json:{ok:true},status:201});
    }
    if(req.method()==='DELETE') {removed=true;return route.fulfill({json:{ok:true}});}
    if(req.url().endsWith('/backup')) {
      const body=corrupt ? Buffer.from(bytes!.toString().replace('"version":1','"version":9')) : bytes;
      return route.fulfill({body,contentType});
    }
    return route.fulfill({json:{items:bytes&&!removed?[item]:[]}});
  });
  await page.goto('/#chat');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await expect(button('选择角色').first()).toBeVisible();
  await page.evaluate(async settings=>{
    const db=await new Promise<IDBDatabase>(resolve=>{const r=indexedDB.open('hasbai-tavern');r.onsuccess=()=>resolve(r.result);});
    const tx=db.transaction(db.objectStoreNames,'readwrite');
    const session={id:'original',title:'港城的雨夜',characterName:'岚',character:{name:'岚',description:'旅店主人'},settings,
      bookIds:[],updatedAt:100,avatarImageId:'local:img'};
    const msg={id:'m1',role:'assistant',content:'雨水落在窗台。',status:'completed',ordinal:0,createdAt:100,requestId:null};
    tx.objectStore('sessions').put(session,session.id);
    tx.objectStore('history').put({session,createdAt:100,revision:1,messages:[msg],activities:[],summary:null,
      snapshots:{m1:{scene:'港口',facts:{},relationships:{},inventory:{},goals:{}}}},session.id);
    tx.objectStore('media').put(new Blob(['selected-avatar']),'local:img');
    tx.objectStore('media').put(new Blob(['private-image']),'local:other');
    tx.objectStore('history').put({messages:['private-message']},'other');
    tx.objectStore('providers').put([{key:'private-key',models:[],extensions:true}],'custom');
    await new Promise(resolve=>tx.oncomplete=resolve);
    db.close();
  },DEFAULT_SETTINGS);
  await page.reload();
  const original=page.locator('.conversation').filter({hasText:'港城的雨夜'});
  await original.click();
  await button('对话记录').click();
  await expect(button('立即备份')).toBeEnabled();
  await expect(page).toHaveScreenshot('conversation-records.png');
  const downloaded=page.waitForEvent('download');
  await button('导出 TXT').click();
  const file=await downloaded;
  expect(file.suggestedFilename()).toBe('港城的雨夜.txt');
  const txt=readFileSync(await file.path(),'utf8');
  expect(txt).toContain('雨水落在窗台。');
  expect(txt).not.toContain('港口');
  await button('归档').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(button('已归档（1）')).toBeVisible();
  await expect(original).toHaveCount(0);
  await button('已归档（1）').click();
  await expect(original).toBeVisible();
  await expect(page).toHaveScreenshot('archived.png');
  await original.click();
  await button('对话记录').click();
  await button('立即备份').click();
  await button('取消').click();
  expect(bytes).toBeUndefined();
  await button('立即备份').click();
  await button('确认').click();
  await expect(page.getByText(/已备份，可在/)).toBeVisible();
  const payload=bytes!.toString();
  for(const piece of ['selected-avatar','雨水落在窗台。','港口']) expect(payload).toContain(piece);
  expect(payload).not.toContain('private-');
  await button('取消归档').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  if(isMobile)await button('返回会话列表').click();
  await expect(original).toHaveCount(1);
  await button('云端备份').click();
  await expect(button('恢复')).toBeVisible();
  await expect(page).toHaveScreenshot('conversation-backups.png');
  await button('恢复').click();
  await button('确认').click();
  await expect(page.getByText(/版本不兼容/)).toBeVisible();
  await expect(original).toHaveCount(1);
  corrupt=false;
  await button('恢复').click();
  await button('确认').click();
  await expect(page.getByRole('heading',{name:'港城的雨夜（已恢复）'})).toBeVisible();
  await expect(page.getByText('雨水落在窗台。')).toBeVisible();
  if(isMobile)await button('返回会话列表').click();
  await expect(original).toHaveCount(2);
  await button('云端备份').click();
  await page.getByRole('button',{name:/删除备份/}).click();
  await button('确认').click();
  await expect(page.getByText(/暂无云端备份/)).toBeVisible();
  expect(removed).toBe(true);
  await page.reload();
  await expect(original).toHaveCount(2);
});
