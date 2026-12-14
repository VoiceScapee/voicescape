/** Turso reconciliation guard: KV is source of truth. Compare count+hash,
 * backfill missing/mismatched idempotently (upsert by post id), report extra
 * Turso rows without deleting them. Covers silent dual-write loss. */
import {createHash} from "node:crypto";
import type {FeedPostRecord} from "./feed-posts";
import {readFeedPostsIndex,listFeedPostRecordsMany} from "./feed-posts";
import {getKvStore,type KvStore} from "./store";
import {tursoConfig,tursoExecute,tursoUpsertFeedPost,type TursoConfig} from "./turso-feed";

export function feedPostHash(r:FeedPostRecord):string{
 const canonical=JSON.stringify([r.id,r.username,r.text,r.imageCid,r.hashtags,r.mentions,r.nonce,r.createdAtMs,r.editedAtMs,r.authMethod,r.signerAccountId,r.message,r.signature]);
 return createHash("sha256").update(canonical).digest("hex");
}
export interface ReconcileReport{kvCount:number;tursoCount:number;missing:string[];extra:string[];mismatched:string[];backfilled:number;dryRun:boolean;ok:boolean}
export async function reconcileFeedPosts(kv:FeedPostRecord[],turso:FeedPostRecord[],upsert:(r:FeedPostRecord)=>Promise<unknown>,opts:{dryRun?:boolean}={}):Promise<ReconcileReport>{
 const kvMap=new Map(kv.map(r=>[r.id,r])),tMap=new Map(turso.map(r=>[r.id,r]));
 const missing=[...kvMap.keys()].filter(id=>!tMap.has(id));
 const extra=[...tMap.keys()].filter(id=>!kvMap.has(id));
 const mismatched=[...kvMap.keys()].filter(id=>tMap.has(id)&&feedPostHash(kvMap.get(id)!)!==feedPostHash(tMap.get(id)!));
 let backfilled=0;
 if(!opts.dryRun)for(const id of [...missing,...mismatched]){await upsert(kvMap.get(id)!);backfilled++;}
 return{kvCount:kv.length,tursoCount:turso.length,missing,extra,mismatched,backfilled,dryRun:!!opts.dryRun,ok:missing.length===0&&mismatched.length===0&&extra.length===0};
}
export async function tursoListAllFeedPosts(cfg:TursoConfig,fetchFn:typeof fetch=fetch):Promise<FeedPostRecord[]>{
 const out:FeedPostRecord[]=[];const page=500;
 for(let offset=0;;offset+=page){
  const rows=await tursoExecute(cfg,`SELECT id,username,body,image_cid,hashtags,mentions,nonce,created_at,edited_at,auth_method,wallet,signed_message,signature FROM feed_posts ORDER BY id LIMIT ? OFFSET ?`,[page,offset],fetchFn);
  const parse=(v:unknown)=>{try{const a=JSON.parse(String(v??"[]"));return Array.isArray(a)?a.filter(x=>typeof x==="string"):[]}catch{return[]}};
  for(const r of rows)out.push({id:String(r[0]),username:String(r[1]),text:String(r[2]),imageCid:r[3]?String(r[3]):null,hashtags:parse(r[4]),mentions:parse(r[5]),nonce:Number(r[6]),createdAtMs:Number(r[7]),editedAtMs:r[8]==null?null:Number(r[8]),authMethod:(["wallet","code","passkey"].includes(String(r[9]))?r[9]:"code") as FeedPostRecord["authMethod"],signerAccountId:r[10]?String(r[10]):null,message:r[11]?String(r[11]):null,signature:r[12]?String(r[12]):null,source:"signed"});
  if(rows.length<page)break;
 }
 return out;
}
export async function runTursoReconcile(opts:{dryRun?:boolean;store?:KvStore;cfg?:TursoConfig|null;fetchFn?:typeof fetch}={}):Promise<ReconcileReport>{
 const cfg=opts.cfg??tursoConfig();if(!cfg)throw new Error("turso not configured");
 const store=opts.store??getKvStore();
 const refs=await readFeedPostsIndex(store);
 const usernames=[...new Set(refs.map(r=>r.username.toLowerCase()))];
 const byUser=await listFeedPostRecordsMany(usernames,store);
 const kv=[...byUser.values()].flat();
 const turso=await tursoListAllFeedPosts(cfg,opts.fetchFn);
 return reconcileFeedPosts(kv,turso,r=>tursoUpsertFeedPost(r,cfg,opts.fetchFn),{dryRun:opts.dryRun});
}
