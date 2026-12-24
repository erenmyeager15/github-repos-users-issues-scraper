const MAX_PUBLIC_REQUESTS = 60;
const RETRYABLE_STATUSES = new Set([408, 425, 500, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 30_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export type GitHubResult<T> = {outcome:'ok';data:T} | {outcome:'not_found'};
export interface GitHubApi { get(path:string):Promise<GitHubResult<unknown>> }
export type GitHubErrorKind = 'authentication'|'forbidden'|'rate_limit'|'invalid_request'|'upstream'|'timeout'|'network'|'invalid_response';
export class GitHubApiError extends Error {
    constructor(message:string, public readonly status:number|null, public readonly kind:GitHubErrorKind) { super(message); this.name='GitHubApiError'; }
}
export interface GitHubClientOptions {
    token?: string; proxyUrlProvider?: ()=>Promise<string|null>;
    fetchImpl?:typeof fetch; sleep?:(milliseconds:number)=>Promise<void>; now?:()=>number;
    timeoutMs?:number; maxAttempts?:number;
}
export function allowedApiUrl(path:string):string {
    try {
        if (!path.startsWith('/') || path.startsWith('//') || /[\\#\x00-\x1f\x7f]/.test(path)) throw new Error();
        const rawPath=path.split('?')[0];
        const u=new URL(path,'https://api.github.com');
        if (rawPath!==u.pathname) throw new Error();
        if(u.origin!=='https://api.github.com'||u.username||u.password||u.hash)throw new Error();
        const params=u.searchParams;
        if (new Set(params.keys()).size!==[...params.keys()].length) throw new Error();
        const number=(key:string,max:number)=>{const v=params.get(key);return v!==null&&/^\d+$/.test(v)&&Number(v)>0&&Number(v)<=max;};
        if(u.pathname==='/search/repositories') {
            if (/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:gh[pousr]_|github_pat_|apify_api_)[A-Za-z0-9_]{12,}/i.test(params.get('q')??'')) throw new Error();
            if([...params.keys()].some(key=>!['q','per_page','page'].includes(key))||!params.get('q')||params.get('q')!.length>256||!number('per_page',100)||!number('page',10))throw new Error();
        } else {
            const m=u.pathname.match(/^\/repos\/([a-z\d][a-z\d-]{0,38})\/([a-z\d._-]{1,100})(\/issues|\/releases\/latest)?$/i);
            if(!m||m[2]==='.'||m[2]==='..')throw new Error();
            if(m[3]==='/issues'){
                if([...params.keys()].some(key=>!['state','per_page','sort','direction'].includes(key))||params.get('state')!=='all'||params.get('sort')!=='created'||params.get('direction')!=='desc'||!number('per_page',100))throw new Error();
            } else if(params.size>0)throw new Error();
        }
        return u.toString();
    } catch {throw new GitHubApiError('Only documented public repository, release, issue and repository-search API paths are supported.',null,'invalid_request');}
}
async function limitedText(response:Response):Promise<string>{
    const length=Number(response.headers.get('content-length'));
    if(Number.isFinite(length)&&length>MAX_RESPONSE_BYTES)throw new GitHubApiError('GitHub API response exceeded the safe size limit.',response.status,'invalid_response');
    if(!response.body)return '';
    let size=0; const chunks:Uint8Array[]=[]; const reader=response.body.getReader();
    try {for(;;){const {done,value}=await reader.read(); if(done)break; size+=value.byteLength;
        if(size>MAX_RESPONSE_BYTES){await reader.cancel();throw new GitHubApiError('GitHub API response exceeded the safe size limit.',response.status,'invalid_response');}
        chunks.push(value);
    }}finally{reader.releaseLock();}
    return new TextDecoder().decode(Buffer.concat(chunks));
}
export function createGitHubClient(options:GitHubClientOptions={}):GitHubApi {
    if(options.token||options.proxyUrlProvider)throw new GitHubApiError('Public-only mode does not accept credentials or proxy routing.',null,'invalid_request');
    if (!options.fetchImpl && (process.env.NODE_USE_ENV_PROXY === '1' || process.env.NODE_OPTIONS?.includes('--use-env-proxy'))) throw new GitHubApiError('Environment proxy routing is unsupported; public API direct access only.',null,'invalid_request');
    const fetchImpl=options.fetchImpl??fetch;const sleep=options.sleep??((ms)=>new Promise(resolve=>setTimeout(resolve,ms)));const now=options.now??Date.now;
    const timeoutMs=options.timeoutMs??20_000, maxAttempts=options.maxAttempts??3;
    if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>60_000||!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>3)throw new Error('Invalid transport limits.');
    const headers={'User-Agent':'apify-github-repository-monitor','Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
    let calls=0; let stopped:GitHubApiError|null=null;
    return {async get(path){
        if(stopped)throw stopped;
        const url=allowedApiUrl(path);
        for(let attempt=1;attempt<=maxAttempts;attempt++){
            if(calls>=MAX_PUBLIC_REQUESTS){stopped=new GitHubApiError('Public REST request budget reached; resume later.',null,'rate_limit');throw stopped;}
            calls++;
            try{
                const response=await fetchImpl(url,{method:'GET',headers,redirect:'manual',signal:AbortSignal.timeout(timeoutMs)});
                if(response.redirected||(response.url&&response.url!==url)||response.status>=300&&response.status<400){
                    stopped=new GitHubApiError('GitHub returned a redirect; no redirect followed.',response.status,'forbidden');await response.body?.cancel();throw stopped;
                }
                if(response.status===401||response.status===403||response.status===429){
                    const rateHeaders=response.status===429||response.status===403&&(response.headers.get('x-ratelimit-remaining')==='0'||response.headers.has('retry-after'));
                    // Latch the denial before touching the body. Broken bodies
                    // or disposal cannot transform a refusal into a retry.
                    stopped=new GitHubApiError(rateHeaders?'GitHub rate limit reached; stop and resume only after the limit resets.':response.status===401?'GitHub rejected unauthenticated access.':'GitHub denied access; no retries.',response.status,rateHeaders?'rate_limit':response.status===401?'authentication':'forbidden');
                    if(response.status===403&&!rateHeaders){
                        try { if(/rate limit|abuse detection/i.test(await limitedText(response)))stopped=new GitHubApiError('GitHub rate limit reached; stop and resume only after the limit resets.',403,'rate_limit'); }
                        catch { /* Keep terminal refusal even if response body fails. */ }
                    }
                    try { await response.body?.cancel(); } catch { /* Refusal remains authoritative. */ }
                    throw stopped;
                }
                if(response.headers.get('x-ratelimit-remaining')==='0')stopped=new GitHubApiError('GitHub reported no remaining requests; resume after reset.',response.status,'rate_limit');
                if(response.status===404){await response.body?.cancel();return {outcome:'not_found'};}
                if(response.ok){
                    const body=await limitedText(response);
                    try{return {outcome:'ok',data:JSON.parse(body) as unknown};}catch{throw new GitHubApiError('GitHub returned invalid JSON.',response.status,'invalid_response');}
                }
                const error=new GitHubApiError('GitHub API request failed ('+response.status+').',response.status,response.status>=500?'upstream':'invalid_request');
                await response.body?.cancel();
                if(stopped||!RETRYABLE_STATUSES.has(response.status)||attempt===maxAttempts)throw error;
                const raw=response.headers.get('retry-after');
                let wait=Math.min(500*2**(attempt-1),4000);
                if(raw!==null){const seconds=Number(raw);const date=Date.parse(raw);wait=Number.isFinite(seconds)&&seconds>=0?seconds*1000:Number.isFinite(date)?Math.max(0,date-now()):Infinity;}
                if(wait>MAX_RETRY_WAIT_MS)throw error;
                await sleep(wait);
            }catch(error){
                if(error instanceof GitHubApiError)throw error;
                const timedOut=error instanceof Error&&['AbortError','TimeoutError'].includes(error.name);
                const normalized=new GitHubApiError(timedOut?'GitHub request timed out.':'GitHub network request failed.',null,timedOut?'timeout':'network');
                if(stopped||attempt===maxAttempts)throw normalized;
                await sleep(Math.min(500*2**(attempt-1),4000));
            }
        }
        throw new GitHubApiError('GitHub request failed.',null,'network');
    }};
}
