/** Turso feed adapter — branch-only, env-flagged, no new dep (Hrana HTTP pipeline via fetch).
 * Flags: TURSO_DATABASE_URL + TURSO_AUTH_TOKEN required; TURSO_FEED_DUAL_WRITE=1 writes,
 * TURSO_FEED_READ=1 allows read fallback. KV remains source of truth until cutover proof.
 * Never log token. Signed proof stored, never served (public projection elsewhere). */
import type { FeedPostRecord } from "./feed-posts";
type Arg={type:string;value?:string};
const arg=(v:string|number|null):Arg=>v===null?{type:"null"}:typeof v==="number"?{type:"integer",value:String(Math.trunc(v))}:{type:"text",value:v};
export interface TursoConfig{url:string;token:string}
export function tursoConfig(env:Record<string,string|undefined>=process.env):TursoConfig|null{
 const raw=env.TURSO_DATABASE_URL?.trim(),token=env.TURSO_AUTH_TOKEN?.trim();
 if(!raw||!token)return null;
 return{url:raw.replace(/^libsql:\/\//,"https://").replace(/\/$/,""),token};
}
export const tursoDualWriteEnabled=(env:Record<string,string|undefined>=process.env)=>env.TURSO_FEED_DUAL_WRITE==="1"&&!!tursoConfig(env);
export const tursoReadEnabled=(env:Record<string,string|undefined>=process.env)=>env.TURSO_FEED_READ==="1"&&!!tursoConfig(env);
export async function tursoExecute(cfg:TursoConfig,sql:string,args:(string|number|null)[]=[],fetchFn:typeof fetch=fetch):Promise<unknown[][]>{
 const res=await fetchFn(`${cfg.url}/v2/pipeline`,{method:"POST",headers:{Authorization:`Bearer ${cfg.token}`,"Content-Type":"application/json"},
  body:JSON.stringify({requests:[{type:"execute",stmt:{sql,args:args.map(arg)}},{type:"close"}]})});
 if(!res.ok)throw new Error(`turso ${res.status}`);
 const j:any=await res.json();const r=j?.results?.[0];
 if(r?.type==="error")throw new Error("turso query error");
 return (r?.response?.result?.rows??[]).map((row:any[])=>row.map(c=>c?.value??null));
}
export async function tursoUpsertFeedPost(rec:FeedPostRecord,cfg=tursoConfig(),fetchFn:typeof fetch=fetch):Promise<boolean>{
 if(!cfg)return false;
 await tursoExecute(cfg,`INSERT INTO feed_posts(id,username,wallet,body,image_cid,hashtags,mentions,signed_message,signature,nonce,auth_method,created_at,edited_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,image_cid=excluded.image_cid,hashtags=excluded.hashtags,mentions=excluded.mentions,signed_message=excluded.signed_message,signature=excluded.signature,nonce=excluded.nonce,auth_method=excluded.auth_method,edited_at=excluded.edited_at`,
  [rec.id,rec.username,rec.signerAccountId,rec.text,rec.imageCid,JSON.stringify(rec.hashtags),JSON.stringify(rec.mentions),rec.message,rec.signature,rec.nonce,rec.authMethod,rec.createdAtMs,rec.editedAtMs],fetchFn);
 for(const m of rec.mentions)await tursoExecute(cfg,`INSERT OR IGNORE INTO mentions(post_id,mentioned_username,created_at) VALUES(?,?,?)`,[rec.id,m,rec.createdAtMs],fetchFn);
 return true;
}
export async function tursoDeleteFeedPost(id:string,cfg=tursoConfig(),fetchFn:typeof fetch=fetch):Promise<boolean>{
 if(!cfg)return false;await tursoExecute(cfg,`DELETE FROM feed_posts WHERE id=?`,[id],fetchFn);return true;
}
/** Fail-soft dual-write: KV already succeeded; Turso failure never fails the post. */
export async function tursoDualWrite(action:"create"|"edit"|"delete",rec:FeedPostRecord,env:Record<string,string|undefined>=process.env,fetchFn:typeof fetch=fetch):Promise<void>{
 if(!tursoDualWriteEnabled(env))return;
 try{action==="delete"?await tursoDeleteFeedPost(rec.id,tursoConfig(env),fetchFn):await tursoUpsertFeedPost(rec,tursoConfig(env),fetchFn);}
 catch(e){console.error("[turso] dual-write failed:",e instanceof Error?e.message:String(e));}
}
export async function tursoListFeedPosts(limit=60,cfg=tursoConfig(),fetchFn:typeof fetch=fetch):Promise<FeedPostRecord[]>{
 if(!cfg)return[];
 const rows=await tursoExecute(cfg,`SELECT id,username,body,image_cid,hashtags,mentions,nonce,created_at,edited_at,auth_method,wallet,signed_message,signature FROM feed_posts WHERE visibility='public' AND moderation_state='ok' ORDER BY created_at DESC,id DESC LIMIT ?`,[Math.min(60,Math.max(1,limit))],fetchFn);
 const parse=(v:unknown)=>{try{const a=JSON.parse(String(v??"[]"));return Array.isArray(a)?a.filter(x=>typeof x==="string"):[]}catch{return[]}};
 return rows.map(r=>({id:String(r[0]),username:String(r[1]),text:String(r[2]),imageCid:r[3]?String(r[3]):null,hashtags:parse(r[4]),mentions:parse(r[5]),nonce:Number(r[6]),createdAtMs:Number(r[7]),editedAtMs:r[8]==null?null:Number(r[8]),authMethod:(["wallet","code","passkey"].includes(String(r[9]))?r[9]:"code") as FeedPostRecord["authMethod"],signerAccountId:r[10]?String(r[10]):null,message:r[11]?String(r[11]):null,signature:r[12]?String(r[12]):null,source:"signed" as const}));
}
