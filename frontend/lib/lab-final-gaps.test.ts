import {describe,it,expect} from "vitest";
import {sloShed,concurrencyGate,startupJitterMs,backpressure,hotKeyBreaker,retryBound,limiterObservability,chaosBurst100} from "./lab-final-gaps";
describe("lab final gaps",()=>{
 it("slo sheds background first, never critical",()=>{
  expect(sloShed({tier:"critical",errorPct:99,latencyP95Ms:9999,sloP95Ms:100}).shed).toBe(false);
  expect(sloShed({tier:"background",errorPct:0,latencyP95Ms:200,sloP95Ms:100}).shed).toBe(true);
 });
 it("concurrency cap + per actor 1",()=>{
  expect(concurrencyGate({inFlight:9,cap:10,perActorInFlight:0}).allowed).toBe(true);
  expect(concurrencyGate({inFlight:0,cap:10,perActorInFlight:1}).allowed).toBe(false);
 });
 it("startup jitter desync bounded",()=>{
  const a=startupJitterMs(1),b=startupJitterMs(2);expect(a).not.toBe(b);expect(a).toBeLessThan(60000);
 });
 it("backpressure bounded queue",()=>{
  expect(backpressure({queueDepth:10,queueCap:10,tier:"background"}).action).toBe("shed");
  expect(backpressure({queueDepth:10,queueCap:10,tier:"critical"}).action).toBe("fail-fast");
 });
 it("hot key breaker",()=>{expect(hotKeyBreaker({key:"k",hits:50,windowHits:100}).open).toBe(true);});
 it("retry bounds",()=>{
  expect(retryBound({attempt:3,elapsedMs:0}).retry).toBe(false);
  expect(retryBound({attempt:1,elapsedMs:31000}).retry).toBe(false);
 });
 it("observability",()=>{expect(limiterObservability({allowed:50,limited:50,shed:0,topPartition:"ip"}).alert).toBe(true);});
 it("chaos 100/min within budget, onboarding protected",()=>{
  const r=chaosBurst100();expect(r.withinBudget).toBe(true);expect(r.onboarded).toBeGreaterThan(0);expect(r.kvUsed).toBeLessThanOrEqual(r.budget);
 });
});
