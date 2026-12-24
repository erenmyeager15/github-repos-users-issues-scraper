import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHubApiError, type GitHubApi } from './github-client.js';
import { normalizeInput } from './input.js';
import { DeliveredRecordError, scrapeGitHub } from './scraper.js';
import type { ChargeResult, GitHubRecord, GitHubRunStatus } from './types.js';

const logger = { info: () => undefined, warning: () => undefined };
const repo = (fullName: string, id: number) => ({
    id,
    private: false,
    visibility: 'public',
    full_name: fullName,
    name: fullName.split('/')[1],
    owner: { login: fullName.split('/')[0] },
    html_url: `https://github.com/${fullName}`,
    stargazers_count: 10,
    forks_count: 2,
    subscribers_count: 1,
    open_issues_count: 0,
    created_at: '2020-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
});

test('deduplicates explicit and searched repositories before billing', async () => {
    const paths: string[] = [];
    const saved: GitHubRecord[] = [];
    const statuses: GitHubRunStatus[] = [];
    const client: GitHubApi = {
        async get(path) {
            paths.push(path);
            if (path.includes('/search/repositories')) {
                return paths.filter((value) => value.includes('/search/repositories')).length === 1
                    ? { outcome: 'ok', data: { items: [{ full_name: 'OPENAI/openai-node' }, { full_name: 'facebook/react' }], incomplete_results: false } }
                    : { outcome: 'ok', data: { items: [], incomplete_results: false } };
            }
            if (path.includes('openai/openai-node')) return { outcome: 'ok', data: repo('openai/openai-node', 1) };
            if (path.includes('facebook/react')) return { outcome: 'ok', data: repo('facebook/react', 2) };
            throw new Error(`Unexpected path ${path}`);
        },
    };
    const result = await scrapeGitHub(normalizeInput({
        repos: ['openai/openai-node'],
        searchQueries: ['topic:javascript'],
        maxResults: 3,
        includeLatestRelease: false,
    }), {
        client,
        pushData: async (record) => { saved.push(record); return { chargedCount: 1, eventChargeLimitReached: false }; },
        updateStatus: async (status) => { statuses.push(status); },
        log: logger,
    });
    assert.equal(result.status.status, 'succeeded');
    assert.equal(result.status.recordsSaved, 2);
    assert.equal(result.status.duplicateTargetsSkipped, 1);
    assert.deepEqual(saved.map((item) => item.entityType === 'repo' ? item.fullName : item.login), ['openai/openai-node', 'facebook/react']);
    assert.equal(statuses.at(-1)?.status, 'succeeded');
});

test('treats confirmed 404 targets as a valid empty outcome', async () => {
    const result = await scrapeGitHub(normalizeInput({ repos: ['missing/repository'], includeLatestRelease: false }), {
        client: { get: async () => ({ outcome: 'not_found' }) },
        pushData: async () => { throw new Error('must not bill'); },
        updateStatus: async () => undefined,
        log: logger,
    });
    assert.equal(result.status.status, 'empty');
    assert.equal(result.status.notFound, 1);
    assert.equal(result.status.recordsSaved, 0);
});

test('stops cleanly when the event charge limit is reached', async () => {
    const charge: ChargeResult = { chargedCount: 0, eventChargeLimitReached: true };
    const result = await scrapeGitHub(normalizeInput({ repos: ['openai/openai-node'], includeLatestRelease: false }), {
        client: { get: async () => ({ outcome: 'ok', data: repo('openai/openai-node', 1) }) },
        pushData: async () => charge,
        updateStatus: async () => undefined,
        log: logger,
    });
    assert.equal(result.status.status, 'stopped_spending_limit');
    assert.equal(result.status.recordsSaved, 0);
    assert.equal(result.spendingLimitReached, true);
});

test('fails honestly on malformed optional nested data and records diagnostics', async () => {
    const statuses: GitHubRunStatus[] = [];
    const client: GitHubApi = {
        async get(path) {
            if (path.includes('/issues?')) return { outcome: 'ok', data: { not: 'an array' } };
            return { outcome: 'ok', data: repo('openai/openai-node', 1) };
        },
    };
    await assert.rejects(
        scrapeGitHub(normalizeInput({ repos: ['openai/openai-node'], includeIssues: true, maxIssuesPerRepo: 1, includeLatestRelease: false }), {
            client,
            pushData: async () => { throw new Error('must not bill'); },
            updateStatus: async (status) => { statuses.push(status); },
            log: logger,
        }),
        /malformed issues/,
    );
    assert.equal(statuses.at(-1)?.status, 'failed');
    assert.equal(statuses.at(-1)?.recordsSaved, 0);
});

test('rejects removed user/profile path even with fabricated normalized input', async()=>{
 const input=normalizeInput({repos:['openai/openai-node']});
 input.users=['fixture'];let calls=0;
 await assert.rejects(scrapeGitHub(input,{client:{get:async()=>{calls++;throw Error('no request');}},pushData:async()=>{throw Error('no charge');},updateStatus:async()=>undefined,log:logger}),/Public repository monitoring only/);
 assert.equal(calls,0);
});

test('does not save or bill a private repository exposed by a supplied token', async () => {
    let pushes = 0;
    const result = await scrapeGitHub(normalizeInput({ repos: ['owner/private-repo'], includeLatestRelease: false }), {
        client: {
            get: async () => ({
                outcome: 'ok',
                data: { ...repo('owner/private-repo', 9), private: true, visibility: 'private' },
            }),
        },
        pushData: async () => { pushes += 1; return { chargedCount: 1, eventChargeLimitReached: false }; },
        updateStatus: async () => undefined,
        log: logger,
    });
    assert.equal(pushes, 0);
    assert.equal(result.status.nonPublicSkipped, 1);
    assert.equal(result.status.status, 'empty');
});

test('stops at the internal runtime guard before starting more work', async () => {
    let requests = 0;
    const ticks = [0, 0, 100, 100, 100];
    const result = await scrapeGitHub(normalizeInput({ repos: ['openai/openai-node'], includeLatestRelease: false }), {
        client: { get: async () => { requests += 1; return { outcome: 'not_found' }; } },
        pushData: async () => { throw new Error('must not bill'); },
        updateStatus: async () => undefined,
        log: logger,
        now: () => ticks.shift() ?? 100,
        runtimeLimitMs: 50,
    });
    assert.equal(requests, 0);
    assert.equal(result.runtimeLimitReached, true);
    assert.equal(result.status.status, 'stopped_runtime_limit');
});

test('adds the latest release and tolerates a repository with no releases', async () => {
    const saved: GitHubRecord[] = [];
    const client: GitHubApi = {
        async get(path) {
            if (path.endsWith('/releases/latest')) return { outcome: 'not_found' };
            return { outcome: 'ok', data: repo('openai/openai-node', 1) };
        },
    };
    const result = await scrapeGitHub(normalizeInput({ repos: ['openai/openai-node'] }), {
        client,
        pushData: async (record) => { saved.push(record); return { chargedCount: 1, eventChargeLimitReached: false }; },
        updateStatus: async () => undefined,
        log: logger,
    });
    assert.equal(result.status.status, 'succeeded');
    assert.equal(saved[0].entityType, 'repo');
    if (saved[0].entityType === 'repo') assert.equal(saved[0].latestReleaseStatus, 'none');
});


test('zero event capacity makes no source requests, not even search',async()=>{
 let requests=0,pushes=0;
 const result=await scrapeGitHub(normalizeInput({repos:[],searchQueries:['fixture']}),{client:{get:async()=>{requests++;return {outcome:'not_found'};}},pushData:async()=>{pushes++;return {chargedCount:1,eventChargeLimitReached:false};},availableProductEvents:()=>0,updateStatus:async()=>undefined,log:logger});
 assert.equal(result.status.status,'stopped_spending_limit');assert.equal(requests,0);assert.equal(pushes,0);
});
test('unsafe private or unverified visibility never requests nested data or bills',async()=>{
 for(const raw of [{...repo('owner/repo',1),private:true},{...repo('owner/repo',1),private:undefined},{...repo('owner/repo',1),visibility:'internal'}]){
  let calls=0,pushes=0;const r=await scrapeGitHub(normalizeInput({repos:['owner/repo'],includeIssues:true}),{client:{get:async()=>{calls++;return {outcome:'ok',data:raw};}},pushData:async()=>{pushes++;return {chargedCount:1,eventChargeLimitReached:false};},updateStatus:async()=>undefined,log:logger});
  assert.equal(calls,1);assert.equal(pushes,0);assert.equal(r.status.nonPublicSkipped,1);
 }
});
test('nested release rate limit stops without charging or trying other repos',async()=>{
 let calls=0,pushes=0;const statuses:GitHubRunStatus[]=[];
 await assert.rejects(scrapeGitHub(normalizeInput({repos:['owner/repo','owner/other'],maxResults:2}),{client:{get:async path=>{calls++;if(path.endsWith('/releases/latest'))throw new GitHubApiError('Rate limited',429,'rate_limit');return {outcome:'ok',data:repo('owner/repo',1)};}},pushData:async()=>{pushes++;return {chargedCount:1,eventChargeLimitReached:false};},updateStatus:async status=>{statuses.push(status);},log:logger}),/Rate limited/);
 assert.equal(calls,2);assert.equal(pushes,0);assert.equal(statuses.at(-1)?.status,'failed');
});


test('delivered paid row is counted when a later watchlist persistence operation fails', async()=>{
 const statuses:GitHubRunStatus[]=[];let pushes=0;
 await assert.rejects(scrapeGitHub(normalizeInput({repos:['owner/repo'],includeLatestRelease:false}),{client:{get:async()=>({outcome:'ok',data:repo('owner/repo',1)})},pushData:async()=>{pushes++;throw new DeliveredRecordError({chargedCount:1,eventChargeLimitReached:false});},updateStatus:async status=>{statuses.push(status);},log:logger}),/row delivered/);
 assert.equal(pushes,1);assert.equal(statuses.at(-1)?.status,'failed');assert.equal(statuses.at(-1)?.recordsSaved,1);
});
