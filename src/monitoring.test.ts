import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRepositoryMonitoring, historyRecordKey, historyStoreName } from './monitoring.js';
import { mapIssue, mapLatestRelease, mapRepo } from './routes.js';

const rawRepo = (stars = 10, forks = 2, openIssues = 1, pushedAt = '2026-10-01T00:00:00Z') => ({
    id: 1,
    full_name: 'openai/openai-node',
    name: 'openai-node',
    owner: { login: 'openai' },
    html_url: 'https://github.com/openai/openai-node',
    stargazers_count: stars,
    forks_count: forks,
    subscribers_count: 1,
    open_issues_count: openIssues,
    license: { spdx_id: 'Apache-2.0' },
    default_branch: 'main',
    created_at: '2021-01-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    pushed_at: pushedAt,
});

const release = (id: number, tag: string) => mapLatestRelease({
    id,
    tag_name: tag,
    name: tag,
    author: { login: 'openai' },
    published_at: '2026-10-01T00:00:00Z',
    html_url: `https://github.com/openai/openai-node/releases/tag/${tag}`,
});

test('creates a baseline then reports an unchanged repeat', () => {
    const first = applyRepositoryMonitoring(
        mapRepo(rawRepo(), [], '2026-10-10T00:00:00Z', release(1, 'v1'), 'found'),
        null,
        12,
    );
    assert.equal(first.record.monitoringStatus, 'baseline');
    const second = applyRepositoryMonitoring(
        mapRepo(rawRepo(), [], '2026-10-11T00:00:00Z', release(1, 'v1'), 'found'),
        first.nextState,
        12,
    );
    assert.equal(second.record.monitoringStatus, 'unchanged');
    assert.deepEqual(second.record.changeSignals, []);
    assert.equal(second.nextState.history.length, 2);
});

test('detects metric, push, release, and new issue changes', () => {
    const issue1 = mapIssue({ number: 1, title: 'First', state: 'open', created_at:'2026-10-09T00:00:00Z', html_url: 'https://github.com/openai/openai-node/issues/1' });
    const issue2 = mapIssue({ number: 2, title: 'Second', state: 'open', created_at:'2026-10-11T00:00:00Z', html_url: 'https://github.com/openai/openai-node/issues/2' });
    const first = applyRepositoryMonitoring(
        mapRepo(rawRepo(), [issue1], '2026-10-10T00:00:00Z', release(1, 'v1'), 'found','found','2026-10-10T00:00:00Z'),
        null,
        12,
    );
    const second = applyRepositoryMonitoring(
        mapRepo(rawRepo(15, 3, 2, '2026-10-11T00:00:00Z'), [issue2, issue1], '2026-10-11T01:00:00Z', release(2, 'v2'), 'found','found','2026-10-11T00:00:00Z'),
        first.nextState,
        12,
    );
    assert.equal(second.record.monitoringStatus, 'updated');
    assert.equal(second.record.starDelta, 5);
    assert.equal(second.record.forkDelta, 1);
    assert.equal(second.record.openIssuesDelta, 1);
    assert.equal(second.record.isNewRelease, true);
    assert.equal(second.record.newIssuesCount, 1);
    assert.ok(second.record.changeSignals.includes('latest_release_changed'));
    assert.ok(second.record.changeSignals.includes('new_issue_or_pull_request'));
});

test('does not turn an unavailable release lookup into a deletion alert', () => {
    const first = applyRepositoryMonitoring(
        mapRepo(rawRepo(), [], '2026-10-10T00:00:00Z', release(1, 'v1'), 'found'),
        null,
        12,
    );
    const second = applyRepositoryMonitoring(
        mapRepo(rawRepo(), [], '2026-10-11T00:00:00Z', null, 'unavailable'),
        first.nextState,
        12,
    );
    assert.equal(second.record.monitoringStatus, 'partial');
    assert.equal(second.record.isNewRelease, false);
    assert.ok(!second.record.changeSignals.includes('latest_release_changed'));
    assert.equal(second.nextState.history.at(-1)?.latestReleaseTag, 'v1');
});

test('isolates named watchlists and repository state keys', () => {
    assert.equal(historyStoreName('A'), historyStoreName('a'));
    assert.notEqual(historyStoreName('a'), historyStoreName('b'));
    assert.notEqual(historyRecordKey('openai/openai-node'), historyRecordKey('facebook/react'));
});


test('disabled release lookups do not create deletion or spurious reappearance alerts',()=>{
 const first=applyRepositoryMonitoring(mapRepo(rawRepo(),[],'2026-10-10T00:00:00Z',release(1,'v1'),'found'),null,12);
 const skipped=applyRepositoryMonitoring(mapRepo(rawRepo(),[],'2026-10-11T00:00:00Z',null,'not_requested'),first.nextState,12);
 assert.equal(skipped.record.monitoringStatus,'unchanged');assert.equal(skipped.nextState.history.at(-1)?.latestReleaseTag,'v1');
 const resumed=applyRepositoryMonitoring(mapRepo(rawRepo(),[],'2026-10-12T00:00:00Z',release(1,'v1'),'found'),skipped.nextState,12);
 assert.equal(resumed.record.isNewRelease,false);assert.deepEqual(resumed.record.changeSignals,[]);
});
test('first enabled issues lookup is baseline; widening issue window never alerts on older issues',()=>{
 const older=mapIssue({number:1,created_at:'2026-10-01T00:00:00Z'});
 const first=applyRepositoryMonitoring(mapRepo(rawRepo(),[],'2026-10-10T00:00:00Z',null,'none','not_requested'),null,12);
 const enabled=applyRepositoryMonitoring(mapRepo(rawRepo(),[older],'2026-10-11T00:00:00Z',null,'none','found','2026-10-11T00:00:00Z'),first.nextState,12);
 assert.equal(enabled.record.newIssuesCount,0);
 const older2=mapIssue({number:2,created_at:'2026-10-02T00:00:00Z'});
 const wide=applyRepositoryMonitoring(mapRepo(rawRepo(),[older,older2],'2026-10-12T00:00:00Z',null,'none','found','2026-10-12T00:00:00Z'),enabled.nextState,12);
 assert.equal(wide.record.newIssuesCount,0);
});


test('malformed watchlist is not silently overwritten as a fresh baseline',()=>{
 const state=applyRepositoryMonitoring(mapRepo(rawRepo(),[]),null,12).nextState;
 state.history[0].issueNumbers=undefined as unknown as number[];
 assert.throws(()=>applyRepositoryMonitoring(mapRepo(rawRepo(),[]),state,12),/Invalid saved watchlist/);
});


test('explicit null license clears known value; omitted archive/ license do not invent change',()=>{
 const base=applyRepositoryMonitoring(mapRepo({...rawRepo(),license:{spdx_id:'MIT'},archived:true},[]),null,12);
 const omitted=applyRepositoryMonitoring(mapRepo({...rawRepo(),license:undefined,archived:undefined},[]),base.nextState,12);
 assert.equal(omitted.record.monitoringStatus,'partial');
 assert.ok(!omitted.record.changeSignals.includes('archive_status_changed'));assert.ok(!omitted.record.changeSignals.includes('license_changed'));
 assert.equal(omitted.nextState.history.at(-1)?.isArchived,true);assert.equal(omitted.nextState.history.at(-1)?.license,'MIT');
 const cleared=applyRepositoryMonitoring(mapRepo({...rawRepo(),license:null,archived:false},[]),omitted.nextState,12);
 assert.ok(cleared.record.changeSignals.includes('license_changed'));assert.ok(cleared.record.changeSignals.includes('archive_status_changed'));
 assert.equal(cleared.nextState.history.at(-1)?.license,null);assert.equal(cleared.nextState.history.at(-1)?.licenseKnown,true);
});
test('issue coverage uses actual request start and inclusive second with stable ID deduplication',()=>{
 const firstIssue=mapIssue({number:1,created_at:'2026-10-10T00:00:00Z'});
 const first=applyRepositoryMonitoring(mapRepo(rawRepo(),[firstIssue],'2026-10-10T00:00:03Z',null,'none','found','2026-10-10T00:00:00.900Z'),null,12);
 const sameSecond=mapIssue({number:2,created_at:'2026-10-10T00:00:00Z'});
 const between=mapIssue({number:3,created_at:'2026-10-10T00:00:02Z'});
 const second=applyRepositoryMonitoring(mapRepo(rawRepo(),[firstIssue,sameSecond,between],'2026-10-10T00:00:05Z',null,'none','found','2026-10-10T00:00:04Z'),first.nextState,12);
 assert.deepEqual(second.record.newIssues.map(i=>i.number),[2,3]);
 const third=applyRepositoryMonitoring(mapRepo(rawRepo(),[sameSecond,between],'2026-10-10T00:00:06Z',null,'none','found','2026-10-10T00:00:05Z'),second.nextState,12);
 assert.equal(third.record.newIssuesCount,0);
});
