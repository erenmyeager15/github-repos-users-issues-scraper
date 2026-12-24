import { GitHubApiError, type GitHubApi } from './github-client.js';
import { parseRepositoryIdentifier, type NormalizedActorInput } from './input.js';
import { mapIssue, mapLatestRelease, mapRepo, validateGitHubRecord } from './routes.js';
import type { LatestReleaseRecord, ReleaseLookupStatus } from './types.js';
import type { ChargeResult, GitHubRecord, GitHubRunStatus } from './types.js';

const CHARGE_EVENT_NAME = 'repo-scraped';
const SAFE_RUNTIME_LIMIT_MS = 50 * 60 * 1_000;

interface Logger {
    info(message: string, data?: Record<string, unknown>): void;
    warning(message: string, data?: Record<string, unknown>): void;
}

export interface ScrapeDependencies {
    client: GitHubApi;
    pushData: (record: GitHubRecord, eventName: string) => Promise<ChargeResult>;
    updateStatus: (status: GitHubRunStatus) => Promise<void>;
    log: Logger;
    now?: () => number;
    isoNow?: () => string;
    runtimeLimitMs?: number;
    availableProductEvents?: () => number;
}

export class DeliveredRecordError extends Error {
    constructor(public readonly chargeResult: ChargeResult) {super('Repository row delivered, but watchlist persistence failed; stop without retry.');this.name='DeliveredRecordError';}
}
export interface GitHubScrapeResult {
    status: GitHubRunStatus;
    spendingLimitReached: boolean;
    runtimeLimitReached: boolean;
}

interface SearchResponse {
    items: Array<{ full_name: string }>;
    incomplete: boolean;
}

export async function scrapeGitHub(
    input: NormalizedActorInput,
    dependencies: ScrapeDependencies,
): Promise<GitHubScrapeResult> {
    const now = dependencies.now ?? Date.now;
    const isoNow = dependencies.isoNow ?? (() => new Date().toISOString());
    const runtimeLimitMs = dependencies.runtimeLimitMs ?? SAFE_RUNTIME_LIMIT_MS;
    const startedAt = now();
    const counters = {
        recordsSaved: 0,
        repositoriesSaved: 0,
        usersSaved: 0,
        repositoryTargets: 0,
        userTargets: input.users.length,
        searchQueriesCompleted: 0,
        searchQueriesSkipped: 0,
        incompleteSearchResponses: 0,
        duplicateTargetsSkipped: 0,
        notFound: 0,
        nonPublicSkipped: 0,
        nestedResourcesUnavailable: 0,
    };
    let spendingLimitReached = false;
    let runtimeLimitReached = false;

    const buildStatus = (
        status: GitHubRunStatus['status'],
        failureMessage?: string,
    ): GitHubRunStatus => ({
        status,
        source: 'github_rest_api',
        ...counters,
        searchQueriesRequested: input.searchQueries.length,
        durationMs: Math.max(now() - startedAt, 0),
        ...(failureMessage ? { failureMessage } : {}),
    });
    const publishStatus = async (status: GitHubRunStatus['status'], failureMessage?: string) => {
        const document = buildStatus(status, failureMessage);
        await dependencies.updateStatus(document);
        return document;
    };
    const reachedRuntimeLimit = () => {
        if (now() - startedAt < runtimeLimitMs) return false;
        runtimeLimitReached = true;
        return true;
    };

    await dependencies.updateStatus(buildStatus('running'));

    try {
        if (input.users.length || input.includeUserRepos || input.githubToken) throw new Error('Public repository monitoring only.');
        const available = dependencies.availableProductEvents ?? (() => Infinity);
        const initialCapacity = available();
        if (!(initialCapacity >= 1)) {
            spendingLimitReached = true;
            const status = await publishStatus('stopped_spending_limit');
            return {status,spendingLimitReached,runtimeLimitReached};
        }
        const targetLimit = Math.min(input.maxResults,Math.floor(initialCapacity));
        const budgetAvailable = () => {
            if (available() >= 1) return true;
            spendingLimitReached = true;
            return false;
        };
        const repoTargets: string[] = [];
        const repoKeys = new Set<string>();
        const addRepoTarget = (fullName: string): boolean => {
            const key = fullName.toLowerCase();
            if (repoKeys.has(key)) {
                counters.duplicateTargetsSkipped += 1;
                return false;
            }
            repoKeys.add(key);
            repoTargets.push(fullName);
            return true;
        };

        for (const fullName of input.repos.slice(0, targetLimit)) addRepoTarget(fullName);
        if (input.repos.length > input.maxResults) {
            dependencies.log.warning('Explicit repository inputs exceed maxResults; remaining repositories were not scheduled.', {
                provided: input.repos.length,
                maxResults: input.maxResults,
            });
        }

        searchLoop:
        for (const [queryIndex, query] of input.searchQueries.entries()) {
            if (repoTargets.length >= targetLimit) {
                counters.searchQueriesSkipped = input.searchQueries.length - queryIndex;
                break;
            }
            const pageSize = Math.min(100, targetLimit);
            let foundForQuery = 0;
            let queryWasIncomplete = false;

            for (let page = 1; page <= 10 && repoTargets.length < targetLimit; page += 1) {
                if (reachedRuntimeLimit() || !budgetAvailable()) {
                    counters.searchQueriesSkipped = input.searchQueries.length - queryIndex;
                    break searchLoop;
                }
                const result = await dependencies.client.get(
                    `/search/repositories?q=${encodeURIComponent(query)}&per_page=${pageSize}&page=${page}`,
                );
                if (result.outcome === 'not_found') {
                    throw new Error('GitHub repository search endpoint unexpectedly returned 404.');
                }
                const parsed = parseSearchResponse(result.data);
                queryWasIncomplete ||= parsed.incomplete;
                for (const item of parsed.items) {
                    const normalized = parseRepositoryIdentifier(item.full_name);
                    if (!normalized) throw new Error('GitHub search returned an invalid repository identifier.');
                    if (addRepoTarget(normalized)) foundForQuery += 1;
                    if (repoTargets.length >= targetLimit) break;
                }
                if (parsed.items.length < pageSize) break;
                if (page === 10 && repoTargets.length < targetLimit) queryWasIncomplete = true;
            }

            counters.searchQueriesCompleted += 1;
            if (queryWasIncomplete) counters.incompleteSearchResponses += 1;
            dependencies.log.info('Repository search completed.', {
                uniqueRepositoriesAdded: foundForQuery,
                incompleteResults: queryWasIncomplete,
            });
        }

        counters.repositoryTargets = repoTargets.length;
        if (runtimeLimitReached) {
            const status = await publishStatus('stopped_runtime_limit');
            return { status, spendingLimitReached, runtimeLimitReached };
        }
        await dependencies.updateStatus(buildStatus('running'));

        for (const fullName of repoTargets) {
            if (reachedRuntimeLimit() || !budgetAvailable()) break;
            const result = await dependencies.client.get(`/repos/${encodePath(fullName)}`);
            if (result.outcome === 'not_found') {
                counters.notFound += 1;
                dependencies.log.warning(`Repository not found: ${fullName}`);
                continue;
            }

            const repository = requiredObject(result.data, `repository ${fullName}`);
            if (repository.private !== false || (repository.visibility !== undefined && repository.visibility !== 'public')) {
                counters.nonPublicSkipped += 1;
                dependencies.log.warning(`Skipped non-public repository: ${fullName}`);
                continue;
            }
            if (typeof repository.full_name !== 'string' || repository.full_name.toLowerCase() !== fullName.toLowerCase()) throw new Error('Repository identity mismatch.');
            let issues: unknown[] = [];
            let issuesLookupStatus: 'found'|'not_requested'|'unavailable' = 'not_requested';
            let issuesObservedAt: string|undefined;
            if (input.includeIssues && input.maxIssuesPerRepo > 0) {
                if (reachedRuntimeLimit() || !budgetAvailable()) break;
                issuesLookupStatus = 'unavailable';
                try {
                    const requestStartedAt = isoNow();
                    const issueResult = await dependencies.client.get(
                        `/repos/${encodePath(fullName)}/issues?state=all&per_page=${input.maxIssuesPerRepo}&sort=created&direction=desc`,
                    );
                    if (issueResult.outcome === 'not_found') {
                        counters.nestedResourcesUnavailable += 1;
                    } else {
                        issuesLookupStatus = 'found';
                        issuesObservedAt = requestStartedAt;
                        issues = requiredObjectArray(issueResult.data, `issues for ${fullName}`).slice(0, input.maxIssuesPerRepo);
                    }
                } catch (error) {
                    if (error instanceof GitHubApiError && error.status === 410) {
                        counters.nestedResourcesUnavailable += 1;
                        dependencies.log.warning(`Issues are disabled or unavailable for ${fullName}.`);
                    } else {
                        throw error;
                    }
                }
            }

            let latestRelease: LatestReleaseRecord | null = null;
            let latestReleaseStatus: ReleaseLookupStatus = 'not_requested';
            if (input.includeLatestRelease) {
                if (reachedRuntimeLimit() || !budgetAvailable()) break;
                try {
                    const releaseResult = await dependencies.client.get(
                        `/repos/${encodePath(fullName)}/releases/latest`,
                    );
                    if (releaseResult.outcome === 'not_found') {
                        latestReleaseStatus = 'none';
                    } else {
                        latestRelease = mapLatestRelease(releaseResult.data);
                        latestReleaseStatus = 'found';
                    }
                } catch (error) {
                    if (!(error instanceof GitHubApiError) || !['upstream','timeout','network'].includes(error.kind)) throw error;
                    counters.nestedResourcesUnavailable += 1;
                    latestReleaseStatus = 'unavailable';
                    dependencies.log.warning(`Latest release lookup was unavailable for ${fullName}; the core repository row will still be saved.`, {
                        reason: safeErrorMessage(error),
                    });
                }
            }

            if (reachedRuntimeLimit() || !budgetAvailable()) break;
            const record = mapRepo(repository, issues.map(mapIssue), isoNow(), latestRelease, latestReleaseStatus, issuesLookupStatus, issuesObservedAt);
            assertValidRecord(record, fullName);
            let chargeResult: ChargeResult;
            try { chargeResult = await dependencies.pushData(record, CHARGE_EVENT_NAME); }
            catch(error) {
                if(error instanceof DeliveredRecordError && wasPushedRecordSaved(error.chargeResult)) {
                    counters.recordsSaved += 1; counters.repositoriesSaved += 1;
                }
                throw error;
            }
            if (wasPushedRecordSaved(chargeResult)) {
                counters.recordsSaved += 1;
                counters.repositoriesSaved += 1;
            }
            if (chargeResult.eventChargeLimitReached) {
                spendingLimitReached = true;
                break;
            }
            dependencies.log.info(`Saved repository ${fullName}.`, {
                stars: record.stars,
                nestedIssues: record.issuesScrapedCount,
            });
        }

        if (!runtimeLimitReached && available() < 1) spendingLimitReached = true;
        const outcome: GitHubRunStatus['status'] = spendingLimitReached
            ? 'stopped_spending_limit'
            : runtimeLimitReached
                ? 'stopped_runtime_limit'
                : counters.recordsSaved === 0
                    ? 'empty'
                    : counters.incompleteSearchResponses || counters.nestedResourcesUnavailable ? 'partial' : 'succeeded';
        const status = await publishStatus(outcome);
        return { status, spendingLimitReached, runtimeLimitReached };
    } catch (error) {
        const message = error instanceof GitHubApiError || error instanceof DeliveredRecordError ? error.message : 'Repository monitoring failed validation or storage.';
        await publishStatus('failed', message);
        throw error;
    }
}

export function parseSearchResponse(value: unknown): SearchResponse {
    const root = requiredObject(value, 'repository search response');
    if (typeof root.incomplete_results !== 'boolean' || !Array.isArray(root.items) || !root.items.every((item) => {
        const object = asObject(item);
        return object !== null && typeof object.full_name === 'string' && object.full_name.trim().length > 0;
    })) {
        throw new Error('GitHub repository search response did not contain a valid items array.');
    }
    return {
        items: root.items.map((item) => ({ full_name: (item as Record<string, unknown>).full_name as string })),
        incomplete: root.incomplete_results === true,
    };
}

export function wasPushedRecordSaved(result: ChargeResult): boolean {
    return result.chargedCount > 0 || result.eventChargeLimitReached !== true;
}

function assertValidRecord(record: GitHubRecord, target: string): void {
    const errors = validateGitHubRecord(record);
    if (errors.length > 0) {
        throw new Error(`GitHub returned an invalid ${record.entityType} record for ${target}: ${errors.join(' ')}`);
    }
}

function requiredObject(value: unknown, label: string): Record<string, unknown> {
    const object = asObject(value);
    if (!object) throw new Error(`GitHub returned a malformed ${label} response.`);
    return object;
}

function requiredObjectArray(value: unknown, label: string): Array<Record<string, unknown>> {
    if (!Array.isArray(value) || !value.every((item) => asObject(item) !== null)) {
        throw new Error(`GitHub returned a malformed ${label} response.`);
    }
    return value as Array<Record<string, unknown>>;
}

function encodePath(fullName: string): string {
    return fullName.split('/').map(encodeURIComponent).join('/');
}

function safeErrorMessage(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, 500);
}

function asObject(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}
