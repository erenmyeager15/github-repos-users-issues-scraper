import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeInput, parseRepositoryIdentifier, parseUserIdentifier } from './input.js';

test('normalizes GitHub URLs, strips .git, and deduplicates case-insensitively', () => {
    const input = normalizeInput({
        repos: ['https://github.com/OpenAI/openai-node.git?tab=readme', 'openai/OPENAI-node'],
        searchQueries: [' topic:typescript  stars:>100 ', 'TOPIC:TYPESCRIPT STARS:>100'],
    });
    assert.deepEqual(input.repos, ['OpenAI/openai-node']);
    assert.deepEqual(input.users, []);
    assert.deepEqual(input.searchQueries, ['topic:typescript stars:>100']);
    assert.equal(input.maxResults, 1);
    assert.equal(input.includeLatestRelease, true);
    assert.equal(input.trackChanges, true);
    assert.equal(input.monitorName, 'github-repository-watchlist');
    assert.equal(input.observationHistoryLimit, 12);
});

test('validates private watchlist settings', () => {
    const input = normalizeInput({
        repos: ['openai/openai-node'],
        monitorName: 'US AI SDK watchlist',
        observationHistoryLimit: 20,
    });
    assert.equal(input.monitorName, 'US AI SDK watchlist');
    assert.equal(input.observationHistoryLimit, 20);
    assert.throws(() => normalizeInput({ repos: ['openai/openai-node'], monitorName: 'owner@example.com' }), /monitorName/);
    assert.throws(() => normalizeInput({ repos: ['openai/openai-node'], observationHistoryLimit: 1 }), /observationHistoryLimit/);
});

test('accepts only exact repository and profile paths', () => {
    assert.equal(parseRepositoryIdentifier('https://github.com/facebook/react/issues'), null);
    assert.equal(parseRepositoryIdentifier('https://example.com/facebook/react'), null);
    assert.equal(parseUserIdentifier('https://github.com/openai/openai-node'), null);
    assert.equal(parseUserIdentifier('bad user'), null);
});

test('rejects malformed entries instead of silently dropping them', () => {
    assert.throws(
        () => normalizeInput({ repos: ['openai/openai-node', 'not-a-repository'] }),
        /Invalid repository input/,
    );
});

test('rejects empty work and unsafe limits', () => {
    assert.throws(() => normalizeInput({ repos: [], users: [], searchQueries: [] }), /Provide at least one/);
    assert.throws(() => normalizeInput({ repos: ['openai/openai-node'], maxResults: 0 }), /maxResults/);
    assert.throws(
        () => normalizeInput({ repos: ['openai/openai-node'], searchQueries: Array.from({ length: 21 }, (_, i) => `q${i}`) }),
        /at most 20/,
    );
});


test('rejects profile collection, optional tokens and all proxy configurations before a request',()=>{
 const base={repos:['openai/openai-node']};
 assert.throws(()=>normalizeInput({...base,users:['fixture-user']}),/profile/);
 assert.throws(()=>normalizeInput({...base,includeUserRepos:true}),/profile/);
 assert.throws(()=>normalizeInput({...base,githubToken:'fixture'}),/tokens/);
 assert.throws(()=>normalizeInput({...base,proxyConfiguration:{useApifyProxy:true}}),/direct access/);
 assert.throws(()=>normalizeInput({...base,proxyConfiguration:{proxyUrls:['https://fixture.invalid']}}),/direct access/);
 assert.equal(parseRepositoryIdentifier('https://u:p@github.com/openai/openai-node'),null);
 assert.equal(parseRepositoryIdentifier('https://github.com/openai/openai-node?access_token=fixture'),null);
 assert.equal(parseRepositoryIdentifier('https://github.com/openai/openai-node#secret'),null);
});
