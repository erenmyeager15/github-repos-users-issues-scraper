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
    const history = validPrevious(previousState, record.fullName)?.history ?? [];
    const previous = history.at(-1) ?? null;
    const partial = isPartial(record, previous);
    const changedFields: string[] = [];
    const changeSignals: string[] = [];
    const starDelta = delta(current.stars, previous?.stars ?? null);
    const forkDelta = delta(current.forks, previous?.forks ?? null);
    const openIssuesDelta = delta(current.openIssues, previous?.openIssues ?? null);
    const previousIssueNumbers = new Set(history.flatMap(item => item.issueNumbers));
    const previousIssuesKnown = Boolean(previous?.issuesKnown && previous.issuesObservedAt && Number.isFinite(Date.parse(previous.issuesObservedAt)));
    const previousReleaseKnown = Boolean(previous && (previous.releaseKnown ?? previous.latestReleaseTag !== null));
    const currentIssuesKnown = Boolean(current.issuesKnown && current.issuesObservedAt);
    const currentReleaseKnown = record.latestReleaseStatus === 'found' || record.latestReleaseStatus === 'none';
    // GitHub issue timestamps have second precision. Use the actual fetch
    // start boundary inclusive at that second, with stable issue-number
    // deduplication across retained observations. Unknown legacy watermark
    // cannot support a new-issue claim; initialize it on the next real lookup.
    const boundary = previous?.issuesObservedAt ? Math.floor(Date.parse(previous.issuesObservedAt)/1000)*1000 : Infinity;
    const newIssues = previousIssuesKnown && currentIssuesKnown
        ? record.issues.filter((issue,index,all) => issue.number !== null && !previousIssueNumbers.has(issue.number)
            && issue.createdAt !== null && Date.parse(issue.createdAt) >= boundary
            && all.findIndex(item=>item.number===issue.number)===index)
        : [];

    if (previous) {
        addNumberChange('stars', 'stars_changed', starDelta, changedFields, changeSignals);
        addNumberChange('forks', 'forks_changed', forkDelta, changedFields, changeSignals);
        addNumberChange('openIssues', 'open_issues_changed', openIssuesDelta, changedFields, changeSignals);
        addFieldChange('pushedAt', 'repository_pushed', previous.pushedAt, current.pushedAt, changedFields, changeSignals);
        if (current.licenseKnown && (previous.licenseKnown ?? previous.license !== null) && previous.license !== current.license) {
            changedFields.push('license'); changeSignals.push('license_changed');
        }
        addFieldChange('defaultBranch', 'default_branch_changed', previous.defaultBranch, current.defaultBranch, changedFields, changeSignals);
        addFieldChange('isArchived', 'archive_status_changed', previous.isArchived, current.isArchived, changedFields, changeSignals);
        if (currentReleaseKnown && previousReleaseKnown && previous.latestReleaseTag !== current.latestReleaseTag) {
            changedFields.push('latestRelease.tagName');
            changeSignals.push('latest_release_changed');
        }
        if (newIssues.length > 0) {
            changedFields.push('issues');
            changeSignals.push('new_issue_or_pull_request');
        }
    }

    const isNewRelease = Boolean(previous && previousReleaseKnown && currentReleaseKnown
        && current.latestReleaseTag
        && current.latestReleaseTag !== previous.latestReleaseTag);
    const monitoringStatus = partial
        ? 'partial'
        : !previous
            ? 'baseline'
            : changeSignals.length > 0
                ? 'updated'
                : 'unchanged';
    const retained = mergePartialObservation(current, previous);
    const nextState: RepoHistoryState = {
        schemaVersion: 1,
        fullName: record.fullName ?? '',
        history: [...history, retained].slice(-historyLimit),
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
        licenseKnown: record.licenseKnown ?? record.license !== null,
        defaultBranch: record.defaultBranch,
        isArchived: record.isArchived,
        latestReleaseTag: record.latestRelease?.tagName ?? null,
        latestReleasePublishedAt: record.latestRelease?.publishedAt ?? null,
        issuesKnown: record.issuesLookupStatus === 'found' && !!record.issuesObservedAt && Number.isFinite(Date.parse(record.issuesObservedAt)),
        releaseKnown: record.latestReleaseStatus === 'found' || record.latestReleaseStatus === 'none',
        issuesObservedAt: record.issuesLookupStatus === 'found' ? record.issuesObservedAt : undefined,
        issueNumbers: record.issues
            .map((issue) => issue.number)
            .filter((value): value is number => value !== null),
    };
}

function isPartial(record: RepoRecord, previous: RepoObservation | null): boolean {
    if (record.latestReleaseStatus === 'unavailable' || record.issuesLookupStatus === 'unavailable') return true;
    if (!previous) return false;
    return (previous.stars !== null && record.stars === null)
        || (previous.forks !== null && record.forks === null)
        || (previous.openIssues !== null && record.openIssues === null)
        || (previous.pushedAt !== null && record.pushedAt === null)
        || (previous.isArchived !== null && record.isArchived === null)
        || ((previous.licenseKnown ?? previous.license !== null) && record.licenseKnown === false);
}

function mergePartialObservation(current: RepoObservation, previous: RepoObservation | null): RepoObservation {
    if (!previous) return current;
    return {
        ...current,
        stars: current.stars ?? previous.stars,
        forks: current.forks ?? previous.forks,
        openIssues: current.openIssues ?? previous.openIssues,
        pushedAt: current.pushedAt ?? previous.pushedAt,
        license: current.licenseKnown ? current.license : previous.license,
        licenseKnown: current.licenseKnown || (previous.licenseKnown ?? previous.license !== null),
        isArchived: current.isArchived ?? previous.isArchived,
        defaultBranch: current.defaultBranch ?? previous.defaultBranch,
        latestReleaseTag: !current.releaseKnown ? previous.latestReleaseTag : current.latestReleaseTag,
        latestReleasePublishedAt: !current.releaseKnown
            ? previous.latestReleasePublishedAt
            : current.latestReleasePublishedAt,
        releaseKnown: current.releaseKnown || (previous.releaseKnown ?? previous.latestReleaseTag !== null),
        issuesKnown: current.issuesKnown || Boolean(previous.issuesKnown && previous.issuesObservedAt),
        issuesObservedAt: current.issuesKnown ? current.issuesObservedAt : previous.issuesObservedAt,
        issueNumbers: current.issuesKnown ? current.issueNumbers : previous.issueNumbers,
    };
}

function validPrevious(state: RepoHistoryState | null, fullName: string | null): RepoHistoryState | null {
    if (!state) return null;
    if (state.schemaVersion!==1 || !fullName || typeof state.fullName!=='string'
        || state.fullName.toLowerCase()!==fullName.toLowerCase() || !Array.isArray(state.history)
        || state.history.some(item=>!item || typeof item.observedAt!=='string' || !Number.isFinite(Date.parse(item.observedAt))
            || !Array.isArray(item.issueNumbers) || !item.issueNumbers.every(n=>Number.isSafeInteger(n)&&n>0))) {
        throw new Error('Invalid saved watchlist state; no replacement or billing attempted.');
    }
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
    if (status === 'partial') return 'An optional or previously available field was unavailable; known prior fields were preserved where available.';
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
