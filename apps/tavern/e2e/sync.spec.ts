import {test, expect} from '@playwright/test';
import {authConfig} from '@hasbai/auth/config';
import {DEFAULT_SETTINGS} from '../shared/types';
import {DEFAULT_PROMPTS} from '../shared/prompts';

test('cloud sync restores configuration without reading or replacing conversations', async ({page}) => {
  let bytes: Buffer | undefined, contentType = '', conflict = false;
  const version = {etag:'"abcd"', uploaded:'2026-01-02T03:04:05Z'};
  await page.addInitScript(({clientId,audience}) => {
    const key = '@@auth0spajs@@::' + clientId + '::';
    const user = {sub:'test-user',name:'测试账号'};
    localStorage.setItem(key+'@@user@@',JSON.stringify({id_token:'fixture', decodedToken:{user,claims:user}}));
    const scope = 'openid profile email offline_access';
    localStorage.setItem(key+audience+'::'+scope,JSON.stringify({expiresAt:Math.floor(Date.now()/1000)+3600,
      body:{access_token:'fixture',client_id:clientId,scope,audience,expires_in:3600}}));
  },authConfig);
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
