import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Actor} from 'apify';
import type {ActorInput,GitHubRecord} from './types.js';

test('actual actor default prefill runs two official mocked endpoints, bills exactly one accepted public row, and keeps history only for delivered rows',async()=>{
 const schema=JSON.parse(readFileSync('INPUT_SCHEMA.json','utf8')) as {properties:Record<string,{prefill?:unknown;default?:unknown}>};
 const input=Object.fromEntries(Object.entries(schema.properties).filter(([,v])=>v.prefill!==undefined||v.default!==undefined).map(([k,v])=>[k,v.prefill??v.default])) as ActorInput;
 assert.deepEqual(input.repos,['openai/openai-node']);assert.equal(input.maxResults,1);assert.equal(input.githubToken??'','');assert.equal(input.proxyConfiguration?.useApifyProxy,false);
 const actor=Actor as unknown as Record<string,unknown>;
 const originals=new Map<string,unknown>();const originalFetch=globalThis.fetch;
 const stub=(k:string,v:unknown)=>{originals.set(k,actor[k]);actor[k]=v;};
 const sourceCalls:string[]=[];const saved:GitHubRecord[]=[];const states=new Map<string,unknown>();const status=new Map<string,unknown>();
 let budget=1, accepted=true, storeOpens=0, writeCount=0;
 stub('main',async (fn:()=>Promise<void>)=>{await fn();});
 stub('getInput',async()=>input);
 stub('getChargingManager',()=>({calculateMaxEventChargeCountWithinLimit:(event:string)=>{assert.equal(event,'repo-scraped');return budget;}}));
 stub('openKeyValueStore',async()=>{storeOpens++;return {getValue:async(key:string)=>states.get(key)??null,setValue:async(key:string,v:unknown)=>{writeCount++;states.set(key,v);}}});
 stub('pushData',async(record:GitHubRecord,event:string)=>{assert.equal(event,'repo-scraped');if(accepted){saved.push(record);budget--;return {chargedCount:1,eventChargeLimitReached:true};}return {chargedCount:0,eventChargeLimitReached:true};});
 stub('setValue',async(key:string,value:unknown)=>{status.set(key,value);});
 stub('getValue',async(key:string)=>status.get(key)??null);
 stub('setStatusMessage',async()=>undefined);
 globalThis.fetch=async(url,init)=>{
  const u=String(url);sourceCalls.push(u);assert.equal(init?.redirect,'manual');assert.equal(new Headers(init?.headers).has('Authorization'),false);
  if(u.endsWith('/releases/latest'))return new Response('',{status:404});
  assert.equal(u,'https://api.github.com/repos/openai/openai-node');
  return new Response(JSON.stringify({id:1,private:false,visibility:'public',full_name:'openai/openai-node',name:'openai-node',owner:{login:'openai'},html_url:'https://github.com/openai/openai-node',stargazers_count:10,forks_count:2,open_issues_count:1,created_at:'2021-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z'}));
 };
 try{
  const first='./main.js?entry-fixture-one';await import(first);
  assert.deepEqual(sourceCalls,['https://api.github.com/repos/openai/openai-node','https://api.github.com/repos/openai/openai-node/releases/latest']);
  assert.equal(saved.length,1);assert.equal(writeCount,1);assert.equal(storeOpens,1);
  const delivered=JSON.stringify([...states.entries()]);
  budget=1;accepted=false;sourceCalls.length=0;
  const second='./main.js?entry-fixture-reject';await import(second);
  assert.equal(saved.length,1);assert.equal(writeCount,1);assert.equal(JSON.stringify([...states.entries()]),delivered);
  budget=0;sourceCalls.length=0;const previousOpens=storeOpens;
  const zero='./main.js?entry-fixture-budget-zero';await import(zero);
  assert.equal(sourceCalls.length,0);assert.equal(storeOpens,previousOpens);assert.equal(writeCount,1);
 }finally{globalThis.fetch=originalFetch;for(const [key,value] of originals)actor[key]=value;}
});
