export interface ActorInput {
    repos?: string[];
    users?: string[];
    searchQueries?: string[];
    includeIssues?: boolean;
    maxIssuesPerRepo?: number;
    includeLatestRelease?: boolean;
    trackChanges?: boolean;
    monitorName?: string;
    observationHistoryLimit?: number;
    includeUserRepos?: boolean;
    maxReposPerUser?: number;
    maxResults?: number;
    githubToken?: string;
    proxyConfiguration?: {
        useApifyProxy?: boolean;
        apifyProxyGroups?: string[];
        proxyUrls?: string[];
    };
}

export type MonitoringStatus = 'not_tracked' | 'baseline' | 'unchanged' | 'updated' | 'partial';

export type ReleaseLookupStatus = 'found' | 'none' | 'not_requested' | 'unavailable';

export interface LatestReleaseRecord {
    releaseId: number | null;
    tagName: string | null;
    name: string | null;
    author: string | null;
    isPrerelease: boolean;
    publishedAt: string | null;
    url: string | null;
}

export interface IssueRecord {
    number: number | null;
    title: string | null;
    state: string | null;
    isPullRequest: boolean;
    author: string | null;
    commentsCount: number | null;
    labels: string[];
    createdAt: string | null;
    updatedAt: string | null;
    closedAt: string | null;
    url: string | null;
}

export interface RepoRecord {
    entityType: 'repo';
    repoId: number | null;
    fullName: string | null;
    name: string | null;
    owner: string | null;
    description: string | null;
    url: string | null;
    homepage: string | null;
    language: string | null;
    stars: number | null;
    forks: number | null;
    watchers: number | null;
    openIssues: number | null;
    license: string | null;
    licenseKnown?: boolean;
    topics: string[];
    isFork: boolean;
    isArchived: boolean | null;
    defaultBranch: string | null;
    createdAt: string | null;
    updatedAt: string | null;
    pushedAt: string | null;
    issuesScrapedCount: number;
    issuesLookupStatus?: 'found'|'not_requested'|'unavailable';
    issuesObservedAt?: string;
    issues: IssueRecord[];
    latestReleaseStatus: ReleaseLookupStatus;
    latestRelease: LatestReleaseRecord | null;
    latestReleaseTag: string | null;
    latestReleasePublishedAt: string | null;
    monitoringStatus: MonitoringStatus;
    monitoringNote: string;
    changedFields: string[];
    changeSignals: string[];
    starDelta: number | null;
    forkDelta: number | null;
    openIssuesDelta: number | null;
    isNewRelease: boolean;
    newIssuesCount: number;
    newIssues: IssueRecord[];
    previousObservedAt: string | null;
    scrapedAt: string;
}

export interface UserRepoSummary {
    fullName: string | null;
    description: string | null;
    language: string | null;
    stars: number | null;
    forks: number | null;
    url: string | null;
}

export interface UserRecord {
    entityType: 'user';
    userId: number | null;
    login: string | null;
    name: string | null;
    type: string | null;
    company: string | null;
    blog: string | null;
    location: string | null;
    bio: string | null;
    followers: number | null;
    following: number | null;
    publicRepos: number | null;
    publicGists: number | null;
    url: string | null;
    avatarUrl: string | null;
    createdAt: string | null;
    updatedAt: string | null;
    reposScrapedCount: number;
    repos: UserRepoSummary[];
    scrapedAt: string;
}

export type GitHubRecord = RepoRecord | UserRecord;

export interface ChargeResult {
    chargedCount: number;
    eventChargeLimitReached: boolean;
}

export interface GitHubRunStatus {
    status: 'running' | 'succeeded' | 'partial' | 'empty' | 'stopped_spending_limit' | 'stopped_runtime_limit' | 'failed';
    source: 'github_rest_api';
    recordsSaved: number;
    repositoriesSaved: number;
    usersSaved: number;
    repositoryTargets: number;
    userTargets: number;
    searchQueriesRequested: number;
    searchQueriesCompleted: number;
    searchQueriesSkipped: number;
    incompleteSearchResponses: number;
    duplicateTargetsSkipped: number;
    notFound: number;
    nonPublicSkipped: number;
    nestedResourcesUnavailable: number;
    durationMs: number;
    monitoringEnabled?: boolean;
    monitoringBaselines?: number;
    monitoringUpdated?: number;
    monitoringUnchanged?: number;
    monitoringPartial?: number;
    historyReadFailures?: number;
    historyWriteFailures?: number;
    failureMessage?: string;
}

export interface RepoObservation {
    observedAt: string;
    stars: number | null;
    forks: number | null;
    openIssues: number | null;
    pushedAt: string | null;
    license: string | null;
    licenseKnown?: boolean;
    defaultBranch: string | null;
    isArchived: boolean | null;
    latestReleaseTag: string | null;
    latestReleasePublishedAt: string | null;
    issueNumbers: number[];
    issuesKnown?: boolean;
    releaseKnown?: boolean;
    issuesObservedAt?: string;
}

export interface RepoHistoryState {
    schemaVersion: 1;
    fullName: string;
    history: RepoObservation[];
}
