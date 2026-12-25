import { object, string, strings } from './cards';
import { catalogIssue, CHUB_SORTS } from './catalog';
import type { Discovery } from './types';
import { HttpError, sourceJson } from './http';
export async function searchChub(query: string, page: number, sort: string, tags: string[]): Promise<Discovery> {
  const source = 'chub';
  if(!Object.hasOwn(CHUB_SORTS,sort))throw new HttpError(400,'排序条件无效');
  const u=new URL('https://api.chub.ai/search');u.search=new URLSearchParams({search:query,first:'12',page:String(page),nsfw:'false',venus:'true',sort:CHUB_SORTS[sort as keyof typeof CHUB_SORTS],topics:tags.join(',')}).toString();
  const data=await sourceJson(u),nested=data.data?object(data.data):data;
  if(!Array.isArray(nested.nodes)||typeof nested.count!=='number')throw new HttpError(502,'Chub 响应格式已变化');
  const results=nested.nodes.map(v=>{
   const n=object(v),x=n.node?object(n.node):n,id=string(x.fullPath),name=string(x.name);
   const avatar=string(x.avatar_url);let avatarUrl='';try{const u=new URL(avatar);if(u.protocol==='https:'&&u.hostname==='avatars.charhub.io'&&!u.username&&!u.password&&!u.port)avatarUrl=u.href;}catch{}
   return {id,name,description:string(x.tagline).slice(0,350),creator:id.split('/')[0],tags:strings(x.topics),source,sourceUrl:'https://chub.ai/characters/'+id,...(avatarUrl?{avatarUrl}:{}),...(typeof x.starCount==='number'?{popularity:x.starCount}:{}),createdAt:string(x.createdAt),updatedAt:string(x.lastActivityAt)};
  }).filter(r=>/^[\w.-]+\/[\w.-]+$/.test(r.id)&&!catalogIssue(r.name,'card'));
  return {source,page,sort,total:nested.count,hasMore:nested.count>page*12,results};
}
