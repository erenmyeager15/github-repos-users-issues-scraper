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
    const issue1 = mapIssue({ number: 1, title: 'First', state: 'open', html_url: 'https://github.com/openai/openai-node/issues/1' });
    const issue2 = mapIssue({ number: 2, title: 'Second', state: 'open', html_url: 'https://github.com/openai/openai-node/issues/2' });
    const first = applyRepositoryMonitoring(
        mapRepo(rawRepo(), [issue1], '2026-10-10T00:00:00Z', release(1, 'v1'), 'found'),
        null,
        12,
    );
    const second = applyRepositoryMonitoring(
        mapRepo(rawRepo(15, 3, 2, '2026-10-11T00:00:00Z'), [issue2, issue1], '2026-10-11T01:00:00Z', release(2, 'v2'), 'found'),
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
