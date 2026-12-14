/**
 * Lab final gaps Dec14: SLO shedding, concurrency, startup jitter,
 * backpressure, hot-key breaker, retry bounds, observability, chaos sim.
 * Pure helpers, branch-only.
 */
export type SloTier="critical"|"operational"|"background";
export function sloShed(input:{tier:SloTier;errorPct:number;latencyP95Ms:number;sloP95Ms:number}):{shed:boolean;reason:string|null}{
 if(input.tier==="critical")return{shed:false,reason:null};
 if(input.errorPct>=25)return{shed:true,reason:"error budget burn"};
 if(input.latencyP95Ms>input.sloP95Ms*2)return{shed:true,reason:"p95 >2x SLO"};
 if(input.tier==="background"&&input.latencyP95Ms>input.sloP95Ms)return{shed:true,reason:"background shed over SLO"};
 return{shed:false,reason:null};
}
export function concurrencyGate(input:{inFlight:number;cap:number;perActorInFlight:number;perActorCap?:number}):{allowed:boolean;retryAfterMs:number}{
 const per=input.perActorCap??1;
 const allowed=input.inFlight<input.cap&&input.perActorInFlight<per;
 return{allowed,retryAfterMs:allowed?0:1000};
}
export function startupJitterMs(seed:number,windowMs=60_000):number{
 // deterministic desync, no synchronized timers
 let x=Math.abs(Math.floor(seed))||1; x=(x*2654435761)>>>0; return x%windowMs;
}
export function backpressure(input:{queueDepth:number;queueCap:number;tier:SloTier}):{accept:boolean;action:"accept"|"shed"|"fail-fast"}{
 if(input.queueDepth<input.queueCap)return{accept:true,action:"accept"};
 return input.tier==="critical"?{accept:false,action:"fail-fast"}:{accept:false,action:"shed"};
}
export function hotKeyBreaker(input:{key:string;hits:number;windowHits:number;thresholdPct?:number}):{open:boolean;reason:string|null}{
 const pct=input.windowHits>0?(input.hits/input.windowHits)*100:0;
 const open=pct>=(input.thresholdPct??40);
 return{open,reason:open?`hot key ${input.key} ${pct.toFixed(0)}% of window`:null};
}
export function retryBound(input:{attempt:number;maxAttempts?:number;elapsedMs:number;budgetMs?:number}):{retry:boolean;reason:string|null}{
 if(input.attempt>=(input.maxAttempts??3))return{retry:false,reason:"max attempts"};
 if(input.elapsedMs>=(input.budgetMs??30_000))return{retry:false,reason:"retry budget exhausted"};
 return{retry:true,reason:null};
}
export function limiterObservability(input:{allowed:number;limited:number;shed:number;topPartition:string|null}):Record<string,unknown>{
 const total=input.allowed+input.limited+input.shed;
 return{total,allowed:input.allowed,limited:input.limited,shed:input.shed,limitPct:total?+(input.limited/total*100).toFixed(2):0,topPartition:input.topPartition,alert:total&&input.limited/total>=0.25};
}
/** Simulated 100 agents/min burst: deterministic, no network. */
export function chaosBurst100(input:{agents?:number;kvBudgetPerMin?:number;reservePct?:number}={}){
 const agents=input.agents??100, budget=input.kvBudgetPerMin??130; // ~8k/day hourly burst ~500, per-min slice
 const reserve=Math.floor(budget*((input.reservePct??10)/100));
 let kv=0,onboarded=0,shed=0,deferred=0;
 for(let i=0;i<agents;i++){
  const onboarding=i%5===0; // 20 onboarding
  const cost=onboarding?3:1;
  const available=onboarding?budget:budget-reserve;
  if(kv+cost<=available){kv+=cost;if(onboarding)onboarded++;}
  else if(onboarding){deferred++;}else shed++;
 }
 return{agents,kvUsed:kv,budget,onboarded,shed,deferred,withinBudget:kv<=budget};
}
