import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapLatestRelease, mapRepo, mapIssue, mapUser, validateGitHubRecord } from './routes.js';

test('mapRepo maps core fields and prefers subscribers_count for watchers', () => {
    const r = mapRepo({
        id: 10270250,
        full_name: 'facebook/react',
        name: 'react',
        owner: { login: 'facebook' },
        stargazers_count: 200000,
        forks_count: 40000,
        subscribers_count: 6000,
        watchers_count: 200000,
        open_issues_count: 1000,
        license: { spdx_id: 'MIT' },
        topics: ['ui', 'javascript'],
        fork: false,
        archived: false,
        default_branch: 'main',
    }, []);
    assert.equal(r.entityType, 'repo');
    assert.equal(r.fullName, 'facebook/react');
    assert.equal(r.owner, 'facebook');
    assert.equal(r.watchers, 6000);
    assert.equal(r.license, 'MIT');
    assert.deepEqual(r.topics, ['ui', 'javascript']);
    assert.equal(r.isFork, false);
    assert.equal(r.issuesScrapedCount, 0);
});

test('mapRepo defaults topics to [] and license falls back to key', () => {
    const r = mapRepo({ id: 1, license: { key: 'apache-2.0' } }, []);
    assert.deepEqual(r.topics, []);
    assert.equal(r.license, 'apache-2.0');
    assert.equal(r.fullName, null);
});

test('mapIssue detects pull requests and normalizes mixed labels', () => {
    const i = mapIssue({
        number: 5,
        title: 'Bug',
        state: 'open',
        pull_request: { url: 'x' },
        user: { login: 'alice' },
        comments: 3,
        labels: ['bug', { name: 'p1' }, {}],
    });
    assert.equal(i.isPullRequest, true);
    assert.equal(i.author, null);
    assert.deepEqual(i.labels, ['bug', 'p1']);
});

test('mapIssue without pull_request is not a PR and defaults labels', () => {
    const i = mapIssue({ number: 1, title: 'x', state: 'closed' });
    assert.equal(i.isPullRequest, false);
    assert.deepEqual(i.labels, []);
});

test('maps and validates latest public release metadata', () => {
    const release = mapLatestRelease({
        id: 42,
        tag_name: 'v2.0.0',
        name: 'Version 2',
        author: { login: 'alice' },
        prerelease: false,
        published_at: '2026-10-01T00:00:00Z',
        html_url: 'https://github.com/openai/openai-node/releases/tag/v2.0.0',
    });
    assert.equal(release.tagName, 'v2.0.0');
    const record = mapRepo({
        id: 1,
        full_name: 'openai/openai-node',
        name: 'openai-node',
        owner: { login: 'openai' },
        html_url: 'https://github.com/openai/openai-node',
        created_at: '2021-01-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z',
    }, [], '2026-10-10T00:00:00Z', release, 'found');
    assert.deepEqual(validateGitHubRecord(record), []);
});

test('profile mappers reject user personal data rather than exporting it',()=>{
 assert.throws(()=>mapUser({login:'fixture',email:'fixture@example.invalid'},[]),/disabled/);
});
test('issue and release authors are omitted; arbitrary email removed from project text',()=>{
 const issue=mapIssue({title:'Contact fixture@example.invalid',user:{login:'fixture'}});
 const release=mapLatestRelease({name:'fixture@example.invalid',author:{login:'fixture'}});
 assert.equal(issue.author,null);assert.equal(release.author,null);
 assert.doesNotMatch(issue.title??'',/fixture@example/);
 assert.doesNotMatch(release.name??'',/fixture@example/);
});

test('record validation rejects incomplete top-level records before billing', () => {
    const record = mapRepo({ id: 1, full_name: 'owner/repo', name: 'repo', owner: { login: 'owner' } }, []);
    assert.match(validateGitHubRecord(record).join(' '), /repository URL/);
});


test('release URL must match exact public repository and decoded tag',()=>{
 const raw={id:1,full_name:'openai/openai-node',name:'openai-node',owner:{login:'openai'},html_url:'https://github.com/openai/openai-node',created_at:'2021-01-01T00:00:00Z',updated_at:'2026-10-01T00:00:00Z'};
 const make=(url:string)=>mapRepo(raw,[],'2026-10-10T00:00:00Z',mapLatestRelease({id:2,tag_name:'v1/alpha',published_at:'2026-10-01T00:00:00Z',html_url:url}),'found');
 assert.deepEqual(validateGitHubRecord(make('https://github.com/openai/openai-node/releases/tag/v1%2Falpha')),[]);
 for(const bad of ['https://github.com/other/repo/releases/tag/v1%2Falpha','https://github.com/openai/openai-node/releases/tag/v2','https://github.com/openai/openai-node/releases/tag/v1','https://user:p@github.com/openai/openai-node/releases/tag/v1%2Falpha']) {
   assert.match(validateGitHubRecord(make(bad)).join(' '),/repository and release tag/);
 }
});
