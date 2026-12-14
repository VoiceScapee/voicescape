import {describe,it,expect,vi} from "vitest";
import {feedPostHash,reconcileFeedPosts} from "./turso-reconcile";
const rec=(id:string,text="hi"):any=>({id,username:"alice",text,imageCid:null,hashtags:[],mentions:[],nonce:1,createdAtMs:1000,editedAtMs:null,authMethod:"code",signerAccountId:null,message:null,signature:null,source:"signed"});
describe("turso-reconcile",()=>{
 it("hash stable, changes with body",()=>{expect(feedPostHash(rec("a"))).toBe(feedPostHash(rec("a")));expect(feedPostHash(rec("a"))).not.toBe(feedPostHash(rec("a","yo")))});
 it("reports missing/extra/mismatched, backfills missing+mismatched only",async()=>{
  const up=vi.fn(async()=>true);
  const r=await reconcileFeedPosts([rec("a"),rec("b"),rec("c","new")],[rec("a"),rec("c","old"),rec("z")],up);
  expect(r).toMatchObject({kvCount:3,tursoCount:3,missing:["b"],extra:["z"],mismatched:["c"],backfilled:2,ok:false});
  expect(up.mock.calls.map((c:any)=>c[0].id)).toEqual(["b","c"])});
 it("dry-run reports, writes nothing; clean is ok",async()=>{
  const up=vi.fn(async()=>true);
  expect((await reconcileFeedPosts([rec("a")],[],up,{dryRun:true})).backfilled).toBe(0);expect(up).not.toHaveBeenCalled();
  expect((await reconcileFeedPosts([rec("a")],[rec("a")],up)).ok).toBe(true)});
});
