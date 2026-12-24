import { Actor, log } from 'apify';
import { createGitHubClient } from './github-client.js';
import { normalizeInput } from './input.js';
import { applyRepositoryMonitoring, historyRecordKey, historyStoreName } from './monitoring.js';
import { buildChangeCsv, buildChangeReport } from './report.js';
import { DeliveredRecordError, scrapeGitHub, wasPushedRecordSaved } from './scraper.js';
import type { ActorInput, GitHubRecord, GitHubRunStatus, RepoHistoryState, RepoRecord } from './types.js';

await Actor.main(async () => {
    const startedAt = Date.now();
    let input;
    try {
        input = normalizeInput((await Actor.getInput<ActorInput>()) ?? {});
    } catch (error) {
        await Actor.setValue('RUN_STATUS', failedInputStatus(startedAt, error));
        throw error;
    }

    try {
        const availableProductEvents = () => Actor.getChargingManager().calculateMaxEventChargeCountWithinLimit('repo-scraped');
        log.info('Starting public GitHub repository monitoring via the official REST API.');
        const client = createGitHubClient();

        const historyStore = input.trackChanges && availableProductEvents() >= 1
            ? await Actor.openKeyValueStore(historyStoreName(input.monitorName))
            : null;
        const repositoryRows: RepoRecord[] = [];
        const monitoring = {
            baselines: 0,
            updated: 0,
            unchanged: 0,
            partial: 0,
            readFailures: 0,
            writeFailures: 0,
        };

        const result = await scrapeGitHub(input, {
            client,
            availableProductEvents,
            pushData: async (record, eventName) => {
                let outputRecord: GitHubRecord = record;
                let nextState: RepoHistoryState | null = null;
                let priorState: RepoHistoryState | null = null;
                let stateKey: string | null = null;
                if (record.entityType === 'repo' && historyStore) {
                    stateKey = historyRecordKey(record.fullName ?? `repo-${record.repoId ?? 'unknown'}`);
                    let previousState: RepoHistoryState | null = null;
                    try {
                        previousState = await historyStore.getValue<RepoHistoryState>(stateKey);
                    } catch {
                        monitoring.readFailures += 1;
                        throw new Error('Could not read watchlist history; stopped before billing this row.');
                    }
                    priorState = previousState;
                    const monitored = applyRepositoryMonitoring(record, previousState, input.observationHistoryLimit);
                    outputRecord = monitored.record;
                    nextState = monitored.nextState;
                }

                const chargeResult = await Actor.pushData(outputRecord, eventName);
                if (outputRecord.entityType === 'repo' && wasPushedRecordSaved(chargeResult)) {
                    repositoryRows.push(outputRecord);
                    if (outputRecord.monitoringStatus === 'baseline') monitoring.baselines += 1;
                    if (outputRecord.monitoringStatus === 'updated') monitoring.updated += 1;
                    if (outputRecord.monitoringStatus === 'unchanged') monitoring.unchanged += 1;
                    if (outputRecord.monitoringStatus === 'partial') monitoring.partial += 1;
                    if (historyStore && nextState && stateKey) {
                        try {
                            const latest = await historyStore.getValue<RepoHistoryState>(stateKey);
                            if (JSON.stringify(latest) !== JSON.stringify(priorState)) throw new Error('Watchlist changed concurrently.');
                            await historyStore.setValue(stateKey, nextState);
                        } catch {
                            monitoring.writeFailures += 1;
                            throw new DeliveredRecordError(chargeResult);
                        }
                    }
                }
                return chargeResult;
            },
            updateStatus: async (status) => Actor.setValue('RUN_STATUS', status),
            log,
        });

        const finalStatus: GitHubRunStatus = {
            ...result.status,
            monitoringEnabled: input.trackChanges,
            monitoringBaselines: monitoring.baselines,
            monitoringUpdated: monitoring.updated,
            monitoringUnchanged: monitoring.unchanged,
            monitoringPartial: monitoring.partial,
            historyReadFailures: monitoring.readFailures,
            historyWriteFailures: monitoring.writeFailures,
        };
        result.status = finalStatus;
        await Actor.setValue('RUN_STATUS', finalStatus);
        await Actor.setValue('CHANGE_REPORT', buildChangeReport(repositoryRows, input.monitorName), {
            contentType: 'text/markdown',
        });
        await Actor.setValue('CHANGE_REPORT_CSV', buildChangeCsv(repositoryRows), {
            contentType: 'text/csv',
        });

        if (result.spendingLimitReached) {
            await Actor.setStatusMessage(`Stopped at the user's spending limit after ${result.status.recordsSaved} GitHub record(s).`);
        } else if (result.runtimeLimitReached) {
            await Actor.setStatusMessage(`Stopped at the safe runtime limit after ${result.status.recordsSaved} GitHub record(s).`);
        } else if (result.status.recordsSaved === 0) {
            await Actor.setStatusMessage('No matching public GitHub repositories were found.');
        } else {
            await Actor.setStatusMessage(`Finished with ${result.status.recordsSaved} GitHub record(s).`);
        }

        log.info('GitHub scrape finished.', {
            status: result.status.status,
            recordsSaved: result.status.recordsSaved,
            repositoriesSaved: result.status.repositoriesSaved,
            usersSaved: result.status.usersSaved,
            notFound: result.status.notFound,
            duplicateTargetsSkipped: result.status.duplicateTargetsSkipped,
        });
    } catch (error) {
        const current = await Actor.getValue<GitHubRunStatus>('RUN_STATUS');
        if (current?.status !== 'failed') {
            await Actor.setValue('RUN_STATUS', failedRunStatus(startedAt, current, error));
        }
        throw error;
    }
});

function failedInputStatus(startedAt: number, error: unknown): GitHubRunStatus {
    return {
        status: 'failed',
        source: 'github_rest_api',
        recordsSaved: 0,
        repositoriesSaved: 0,
        usersSaved: 0,
        repositoryTargets: 0,
        userTargets: 0,
        searchQueriesRequested: 0,
        searchQueriesCompleted: 0,
        searchQueriesSkipped: 0,
        incompleteSearchResponses: 0,
        duplicateTargetsSkipped: 0,
        notFound: 0,
        nonPublicSkipped: 0,
        nestedResourcesUnavailable: 0,
        durationMs: Date.now() - startedAt,
        failureMessage: sanitizedErrorMessage(error),
    };
}

function failedRunStatus(startedAt: number, current: GitHubRunStatus | null, error: unknown): GitHubRunStatus {
    return {
        ...failedInputStatus(startedAt, error),
        ...(current ?? {}),
        status: 'failed',
        durationMs: Date.now() - startedAt,
        failureMessage: sanitizedErrorMessage(error),
    };
}

function sanitizedErrorMessage(error: unknown): string {
    return (error instanceof Error ? error.message : String(error))
        .replace(/(https?:\/\/)[^/@\s]+(?::[^/@\s]*)?@/gi, '$1[redacted]@')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
}
