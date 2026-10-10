import { createHash } from 'node:crypto';
import type { IssueRecord, RepoHistoryState, RepoObservation, RepoRecord } from './types.js';

export interface MonitoringResult {
    record: RepoRecord;
    nextState: RepoHistoryState;
}

export function historyStoreName(monitorName: string): string {
    const digest = createHash('sha256').update(monitorName.toLowerCase()).digest('hex').slice(0, 20);
    return `github-repository-monitor-${digest}`;
}

export function historyRecordKey(fullName: string): string {
    return `REPO_${createHash('sha256').update(fullName.toLowerCase()).digest('hex').slice(0, 32)}`;
}

export function applyRepositoryMonitoring(
    record: RepoRecord,
    previousState: RepoHistoryState | null,
    historyLimit: number,
): MonitoringResult {
    const current = observationFrom(record);
    const previous = validPrevious(previousState, record.fullName)?.history.at(-1) ?? null;
    const partial = isPartial(record, previous);
    const changedFields: string[] = [];
    const changeSignals: string[] = [];
    const starDelta = delta(current.stars, previous?.stars ?? null);
    const forkDelta = delta(current.forks, previous?.forks ?? null);
    const openIssuesDelta = delta(current.openIssues, previous?.openIssues ?? null);
    const previousIssueNumbers = new Set(previous?.issueNumbers ?? []);
    const newIssues = previous
        ? record.issues.filter((issue) => issue.number !== null && !previousIssueNumbers.has(issue.number))
        : [];

    if (previous) {
        addNumberChange('stars', 'stars_changed', starDelta, changedFields, changeSignals);
        addNumberChange('forks', 'forks_changed', forkDelta, changedFields, changeSignals);
        addNumberChange('openIssues', 'open_issues_changed', openIssuesDelta, changedFields, changeSignals);
        addFieldChange('pushedAt', 'repository_pushed', previous.pushedAt, current.pushedAt, changedFields, changeSignals);
        addFieldChange('license', 'license_changed', previous.license, current.license, changedFields, changeSignals);
        addFieldChange('defaultBranch', 'default_branch_changed', previous.defaultBranch, current.defaultBranch, changedFields, changeSignals);
        addFieldChange('isArchived', 'archive_status_changed', previous.isArchived, current.isArchived, changedFields, changeSignals);
        if (record.latestReleaseStatus !== 'unavailable' && previous.latestReleaseTag !== current.latestReleaseTag) {
            changedFields.push('latestRelease.tagName');
            changeSignals.push('latest_release_changed');
        }
        if (newIssues.length > 0) {
            changedFields.push('issues');
            changeSignals.push('new_issue_or_pull_request');
        }
    }

    const isNewRelease = Boolean(previous
        && current.latestReleaseTag
        && current.latestReleaseTag !== previous.latestReleaseTag);
    const monitoringStatus = !previous
        ? 'baseline'
        : partial
            ? 'partial'
            : changeSignals.length > 0
                ? 'updated'
                : 'unchanged';
    const retained = mergePartialObservation(current, previous, record);
    const nextState: RepoHistoryState = {
        schemaVersion: 1,
        fullName: record.fullName ?? '',
        history: [...(validPrevious(previousState, record.fullName)?.history ?? []), retained].slice(-historyLimit),
    };

    return {
        record: {
            ...record,
            monitoringStatus,
            monitoringNote: monitoringNote(monitoringStatus, changeSignals.length),
            changedFields: unique(changedFields),
            changeSignals: unique(changeSignals),
            starDelta: previous ? starDelta : null,
            forkDelta: previous ? forkDelta : null,
            openIssuesDelta: previous ? openIssuesDelta : null,
            isNewRelease,
            newIssuesCount: newIssues.length,
            newIssues,
            previousObservedAt: previous?.observedAt ?? null,
        },
        nextState,
    };
}

function observationFrom(record: RepoRecord): RepoObservation {
    return {
        observedAt: record.scrapedAt,
        stars: record.stars,
        forks: record.forks,
        openIssues: record.openIssues,
        pushedAt: record.pushedAt,
        license: record.license,
        defaultBranch: record.defaultBranch,
        isArchived: record.isArchived,
        latestReleaseTag: record.latestRelease?.tagName ?? null,
        latestReleasePublishedAt: record.latestRelease?.publishedAt ?? null,
        issueNumbers: record.issues
            .map((issue) => issue.number)
            .filter((value): value is number => value !== null),
    };
}

function isPartial(record: RepoRecord, previous: RepoObservation | null): boolean {
    if (record.latestReleaseStatus === 'unavailable') return true;
    if (!previous) return false;
    return (previous.stars !== null && record.stars === null)
        || (previous.forks !== null && record.forks === null)
        || (previous.openIssues !== null && record.openIssues === null)
        || (previous.pushedAt !== null && record.pushedAt === null);
}

function mergePartialObservation(current: RepoObservation, previous: RepoObservation | null, record: RepoRecord): RepoObservation {
    if (!previous) return current;
    return {
        ...current,
        stars: current.stars ?? previous.stars,
        forks: current.forks ?? previous.forks,
        openIssues: current.openIssues ?? previous.openIssues,
        pushedAt: current.pushedAt ?? previous.pushedAt,
        license: current.license ?? previous.license,
        defaultBranch: current.defaultBranch ?? previous.defaultBranch,
        latestReleaseTag: record.latestReleaseStatus === 'unavailable' ? previous.latestReleaseTag : current.latestReleaseTag,
        latestReleasePublishedAt: record.latestReleaseStatus === 'unavailable'
            ? previous.latestReleasePublishedAt
            : current.latestReleasePublishedAt,
        issueNumbers: record.issuesScrapedCount === 0 && previous.issueNumbers.length > 0
            ? previous.issueNumbers
            : current.issueNumbers,
    };
}

function validPrevious(state: RepoHistoryState | null, fullName: string | null): RepoHistoryState | null {
    if (!state || state.schemaVersion !== 1 || !fullName || state.fullName.toLowerCase() !== fullName.toLowerCase()) return null;
    if (!Array.isArray(state.history)) return null;
    return state;
}

function delta(current: number | null, previous: number | null): number | null {
    return current === null || previous === null ? null : current - previous;
}

function addNumberChange(
    field: string,
    signal: string,
    value: number | null,
    fields: string[],
    signals: string[],
): void {
    if (value === null || value === 0) return;
    fields.push(field);
    signals.push(signal);
}

function addFieldChange(
    field: string,
    signal: string,
    previous: unknown,
    current: unknown,
    fields: string[],
    signals: string[],
): void {
    if (previous === null || current === null || previous === current) return;
    fields.push(field);
    signals.push(signal);
}

function monitoringNote(status: RepoRecord['monitoringStatus'], changes: number): string {
    if (status === 'baseline') return 'First successful observation saved for this watchlist.';
    if (status === 'partial') return 'An optional or previously available field was unavailable; prior private history was preserved.';
    if (status === 'updated') return `${changes} change signal(s) detected since the previous successful observation.`;
    if (status === 'unchanged') return 'No tracked repository changes detected since the previous successful observation.';
    return 'Change tracking was disabled for this run.';
}

function unique(values: string[]): string[] {
    return [...new Set(values)];
}

export function issueLabel(issue: IssueRecord): string {
    return `${issue.isPullRequest ? 'PR' : 'Issue'} #${issue.number ?? '?'}: ${issue.title ?? 'Untitled'}`;
}
