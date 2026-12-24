import assert from 'node:assert/strict';
import test from 'node:test';
import { createGitHubClient, GitHubApiError, allowedApiUrl } from './github-client.js';
const repo='/repos/openai/openai-node';
test('returns not_found without retrying 404',async()=>{
 let calls=0;const client=createGitHubClient({fetchImpl:async()=>{calls++;return new Response('',{status:404});}});
 assert.deepEqual(await client.get(repo),{outcome:'not_found'});assert.equal(calls,1);
});
test('ordinary 403, primary/secondary rate limit, 429 and 401 stop all further source requests',async()=>{
 for(const [status,headers,kind] of [[403,{},'forbidden'],[403,{'x-ratelimit-remaining':'0'},'rate_limit'],[429,{'retry-after':'120'},'rate_limit'],[401,{},'authentication']] as const){
   let calls=0;const client=createGitHubClient({fetchImpl:async()=>{calls++;return new Response('denied',{status,headers});},sleep:async()=>{throw Error('must not sleep/retry');}});
   await assert.rejects(client.get(repo),(error:unknown)=>error instanceof GitHubApiError&&error.kind===kind);
   await assert.rejects(client.get(repo));assert.equal(calls,1);
 }
});
test('one successful response exhausting rate budget stops subsequent endpoints',async()=>{
 let calls=0;const client=createGitHubClient({fetchImpl:async()=>{calls++;return new Response('{"id":1}',{headers:{'x-ratelimit-remaining':'0'}});}});
 assert.equal((await client.get(repo)).outcome,'ok');await assert.rejects(client.get(repo+'/releases/latest'),/no remaining/);assert.equal(calls,1);
});
test('rejects auth/proxy before fetch, denies redirect and out-of-scope paths', async()=>{
 assert.throws(()=>createGitHubClient({token:'fixture'}),/does not accept/);
 assert.throws(()=>createGitHubClient({proxyUrlProvider:async()=>null}),/does not accept/);
 let calls=0;const client=createGitHubClient({fetchImpl:async(url,init)=>{calls++;assert.equal(String(url),'https://api.github.com'+repo);assert.equal(init?.redirect,'manual');assert.equal(new Headers(init?.headers).has('Authorization'),false);return new Response('',{status:302,headers:{location:'https://example.invalid'}});}});
 for(const bad of ['//evil.invalid/repos/x/y','/users/test','/repos/a/b?access_token=fixture','/repos/a/b/../c','/repos/a/b#x','/repos/a/b/issues?state=all&per_page=1000&sort=created&direction=desc']){
   await assert.rejects(client.get(bad),/public repository/);
 }assert.equal(calls,0);
 await assert.rejects(client.get(repo),/no redirect followed/);await assert.rejects(client.get(repo));assert.equal(calls,1);
 assert.equal(allowedApiUrl('/search/repositories?q=fixture&per_page=10&page=1'),'https://api.github.com/search/repositories?q=fixture&per_page=10&page=1');
});
test('bounded transient retry never shortens retry-after', async()=>{
 let calls=0;const waits:number[]=[];const client=createGitHubClient({fetchImpl:async()=>{calls++;return calls===1?new Response('',{status:503,headers:{'retry-after':'2'}}):new Response('{"ok":true}');},sleep:async ms=>{waits.push(ms);}});
 assert.deepEqual(await client.get(repo),{outcome:'ok',data:{ok:true}});assert.deepEqual(waits,[2000]);
 calls=0;const long=createGitHubClient({fetchImpl:async()=>{calls++;return new Response('',{status:503,headers:{'retry-after':'120'}});},sleep:async()=>{throw Error('must not shorten');}});
 await assert.rejects(long.get(repo));assert.equal(calls,1);
});
test('invalid successful JSON and raw network errors never leak body or credentials',async()=>{
 const invalid=createGitHubClient({fetchImpl:async()=>new Response('<html>private</html>')});await assert.rejects(invalid.get(repo),/invalid JSON/);
 const network=createGitHubClient({fetchImpl:async()=>{throw Error('http://alice:secret@proxy.example:8000');},maxAttempts:1});
 await assert.rejects(network.get(repo),error=>{assert.ok(error instanceof Error);assert.doesNotMatch(error.message,/alice|secret|proxy/);return true;});
});
test('public request cap counts all actual transport requests',async()=>{
 let calls=0;const client=createGitHubClient({fetchImpl:async()=>{calls++;return new Response('{}');}});
 for(let i=0;i<60;i++)await client.get(repo);
 await assert.rejects(client.get(repo),/budget reached/);assert.equal(calls,60);
});


test('body stream failure on a 403 cannot make a terminal response retryable',async()=>{
 let calls=0;
 const client=createGitHubClient({fetchImpl:async()=>{calls++;return new Response(new ReadableStream({start(c){c.error(new Error('synthetic broken stream'));}}),{status:403});},sleep:async()=>{throw Error('no retry');}});
 await assert.rejects(client.get(repo),error=>error instanceof GitHubApiError&&error.kind==='forbidden');
 await assert.rejects(client.get(repo));assert.equal(calls,1);
});
