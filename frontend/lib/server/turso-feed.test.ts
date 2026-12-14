import {describe,it,expect,vi} from "vitest";
import {tursoConfig,tursoDualWrite,tursoListFeedPosts,tursoUpsertFeedPost} from "./turso-feed";
const rec:any={id:"feed:alice:1",username:"alice",text:"hi",imageCid:null,hashtags:[],mentions:["bob"],nonce:1,createdAtMs:1000,editedAtMs:null,authMethod:"code",signerAccountId:null,message:null,signature:null,source:"signed"};
const okFetch=(rows:any[]=[])=>(async()=>({ok:true,json:async()=>({results:[{type:"ok",response:{result:{rows}}}]})})) as any;
describe("turso-feed",()=>{
 it("config null without env, libsql->https",()=>{expect(tursoConfig({})).toBeNull();expect(tursoConfig({TURSO_DATABASE_URL:"libsql://x.turso.io",TURSO_AUTH_TOKEN:"t"})?.url).toBe("https://x.turso.io")});
 it("upsert sends parameterized pipeline, no token in body",async()=>{const f=vi.fn(okFetch());await tursoUpsertFeedPost(rec,{url:"https://x",token:"secret"},f as any);const body=(f.mock.calls[0][1] as any).body;expect(body).not.toContain("secret");expect(body).toContain("feed:alice:1")});
 it("dual-write off by default / fail-soft",async()=>{const f=vi.fn(async()=>{throw new Error("down")});await tursoDualWrite("create",rec,{},f as any);expect(f).not.toHaveBeenCalled();
  await tursoDualWrite("create",rec,{TURSO_FEED_DUAL_WRITE:"1",TURSO_DATABASE_URL:"libsql://x",TURSO_AUTH_TOKEN:"t"},f as any)});
 it("list maps rows, strips nothing internal beyond record",async()=>{const rows=[[ {value:"feed:alice:1"},{value:"alice"},{value:"hi"},{type:"null"},{value:"[]"},{value:'["bob"]'},{value:"1"},{value:"1000"},{type:"null"},{value:"code"},{type:"null"},{type:"null"},{type:"null"}]];
  const out=await tursoListFeedPosts(60,{url:"https://x",token:"t"},okFetch(rows));expect(out[0].username).toBe("alice");expect(out[0].mentions).toEqual(["bob"])});
});
