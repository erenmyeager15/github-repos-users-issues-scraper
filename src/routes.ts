import type {
    GitHubRecord,
    IssueRecord,
    LatestReleaseRecord,
    ReleaseLookupStatus,
    RepoRecord,
    UserRecord,
    UserRepoSummary,
} from './types.js';

export function mapRepo(
    value: unknown,
    issues: IssueRecord[],
    scrapedAt = new Date().toISOString(),
    latestRelease: LatestReleaseRecord | null = null,
    latestReleaseStatus: ReleaseLookupStatus = 'not_requested',
    issuesLookupStatus: 'found'|'not_requested'|'unavailable' = issues.length ? 'found' : 'not_requested',
    issuesObservedAt?:string,
): RepoRecord {
    const repository = asObject(value);
    const owner = asObject(repository?.owner);
    const license = asObject(repository?.license);
    return {
        entityType: 'repo',
        repoId: finiteNumber(repository?.id),
        fullName: cleanText(repository?.full_name, 141),
        name: cleanText(repository?.name, 100),
        owner: cleanText(owner?.login, 39),
        description: cleanText(repository?.description, 2_000),
        url: safeHttpUrl(repository?.html_url, 'github.com'),
        homepage: safeHttpUrl(repository?.homepage),
        language: cleanText(repository?.language, 100),
        stars: finiteNumber(repository?.stargazers_count),
        forks: finiteNumber(repository?.forks_count),
        watchers: finiteNumber(repository?.subscribers_count ?? repository?.watchers_count),
        openIssues: finiteNumber(repository?.open_issues_count),
        license: cleanText(license?.spdx_id ?? license?.key, 100),
        licenseKnown: repository?.license === null || cleanText(license?.spdx_id ?? license?.key,100) !== null,
        topics: uniqueCleanStrings(repository?.topics, 100, 100),
        isFork: repository?.fork === true,
        isArchived: typeof repository?.archived === 'boolean' ? repository.archived : null,
        defaultBranch: cleanText(repository?.default_branch, 255),
        createdAt: isoTimestamp(repository?.created_at),
        updatedAt: isoTimestamp(repository?.updated_at),
        pushedAt: isoTimestamp(repository?.pushed_at),
        issuesScrapedCount: issues.length,
        issuesLookupStatus,
        issuesObservedAt,
        issues,
        latestReleaseStatus,
        latestRelease,
        latestReleaseTag: latestRelease?.tagName ?? null,
        latestReleasePublishedAt: latestRelease?.publishedAt ?? null,
        monitoringStatus: 'not_tracked',
        monitoringNote: 'Change tracking was disabled for this run.',
        changedFields: [],
        changeSignals: [],
        starDelta: null,
        forkDelta: null,
        openIssuesDelta: null,
        isNewRelease: false,
        newIssuesCount: 0,
        newIssues: [],
        previousObservedAt: null,
        scrapedAt,
    };
}

export function mapLatestRelease(value: unknown): LatestReleaseRecord {
    const release = asObject(value);
    if (release?.draft === true) throw new Error('Draft releases are not public monitoring data.');
    return {
        releaseId: finiteNumber(release?.id),
        tagName: cleanText(release?.tag_name, 255),
        name: cleanText(release?.name, 500),
        author: null,
        isPrerelease: release?.prerelease === true,
        publishedAt: isoTimestamp(release?.published_at),
        url: safeHttpUrl(release?.html_url, 'github.com'),
    };
}

export function mapIssue(value: unknown): IssueRecord {
    const issue = asObject(value);
    return {
        number: finiteNumber(issue?.number),
        title: cleanText(issue?.title, 1_000),
        state: cleanText(issue?.state, 30),
        isPullRequest: asObject(issue?.pull_request) !== null,
        author: null,
        commentsCount: finiteNumber(issue?.comments),
        labels: normalizeLabels(issue?.labels),
        createdAt: isoTimestamp(issue?.created_at),
        updatedAt: isoTimestamp(issue?.updated_at),
        closedAt: isoTimestamp(issue?.closed_at),
        url: safeHttpUrl(issue?.html_url, 'github.com'),
    };
}

export function mapUserRepo(value: unknown): UserRepoSummary {
    const repository = asObject(value);
    return {
        fullName: cleanText(repository?.full_name, 141),
        description: cleanText(repository?.description, 2_000),
        language: cleanText(repository?.language, 100),
        stars: finiteNumber(repository?.stargazers_count),
        forks: finiteNumber(repository?.forks_count),
        url: safeHttpUrl(repository?.html_url, 'github.com'),
    };
}

export function mapUser(_value: unknown, _repos: UserRepoSummary[], _scrapedAt = new Date().toISOString()): UserRecord {
    throw new Error('User profile collection is disabled.');
}

export function validateGitHubRecord(record: GitHubRecord): string[] {
    const errors: string[] = [];
    if (!positiveInteger(record.entityType === 'repo' ? record.repoId : record.userId)) {
        errors.push(`${record.entityType === 'repo' ? 'repoId' : 'userId'} must be a positive integer.`);
    }
    if (!isTimestamp(record.scrapedAt)) errors.push('scrapedAt must be a valid ISO timestamp.');

    if (record.entityType === 'repo') {
        if (!record.fullName || !/^[^/\s]+\/[^/\s]+$/.test(record.fullName)) errors.push('fullName is invalid.');
        if (!record.name) errors.push('name is required.');
        if (!record.owner) errors.push('owner is required.');
        if (record.fullName?.toLowerCase() !== ((record.owner??'')+'/'+(record.name??'')).toLowerCase()) errors.push('Repository owner/name identity does not match.');
        if (!isGitHubUrl(record.url, 2) || !record.fullName || !record.url
            || new URL(record.url).pathname.replace(/\/$/,'').toLowerCase() !== '/' + record.fullName.toLowerCase()) errors.push('url must be the matching GitHub repository URL.');
        if (!isTimestampOrNull(record.createdAt) || record.createdAt === null) errors.push('createdAt must be a valid timestamp.');
        if (!isTimestampOrNull(record.updatedAt) || record.updatedAt === null) errors.push('updatedAt must be a valid timestamp.');
        if (record.issuesScrapedCount !== record.issues.length) errors.push('issuesScrapedCount does not match issues.');
        if (record.newIssuesCount !== record.newIssues.length) errors.push('newIssuesCount does not match newIssues.');
        if (record.latestReleaseStatus === 'found') {
            if (!record.latestRelease) errors.push('latestRelease is required when latestReleaseStatus is found.');
            else {
                if (!positiveInteger(record.latestRelease.releaseId)) errors.push('Latest release ID must be a positive integer.');
                if (!record.latestRelease.tagName) errors.push('Latest release tag is required.');
                if (!isGitHubReleaseUrl(record.latestRelease.url,record.fullName,record.latestRelease.tagName)) errors.push('Latest release URL must match the repository and release tag.');
            }
        }
        for (const field of ['stars', 'forks', 'watchers', 'openIssues'] as const) {
            if (!nonNegativeOrNull(record[field])) errors.push(`${field} must be a non-negative number or null.`);
        }
        for (const issue of record.issues) {
            if (!positiveInteger(issue.number)) errors.push('Nested issue number must be a positive integer.');
            if (!issue.title) errors.push('Nested issue title is required.');
            if (!issue.state) errors.push('Nested issue state is required.');
            if (!isGitHubUrl(issue.url, 4) || !issue.url || !record.fullName
                || ![ '/' + record.fullName.toLowerCase() + '/issues/' + issue.number, '/' + record.fullName.toLowerCase() + '/pull/' + issue.number ].includes(new URL(issue.url).pathname.toLowerCase())) errors.push('Nested issue URL must match this repository and issue number.');
            if (!nonNegativeOrNull(issue.commentsCount)) errors.push('Nested issue commentsCount is invalid.');
        }
    } else {
        errors.push('User profile rows are disabled.');
    }
    return errors;
}

function normalizeLabels(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const labels = value.map((item) => {
        if (typeof item === 'string') return cleanText(item, 100);
        return cleanText(asObject(item)?.name, 100);
    });
    return uniqueCleanStrings(labels, 100, 100);
}

function uniqueCleanStrings(value: unknown, maxItems: number, maxLength: number): string[] {
    if (!Array.isArray(value)) return [];
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of value) {
        const text = cleanText(item, maxLength);
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(text);
        if (result.length >= maxItems) break;
    }
    return result;
}

function cleanText(value: unknown, maxLength: number): string | null {
    if (typeof value !== 'string') return null;
    const text = value.replace(/[\w.!#$%&'*+\/=?^_{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,'[redacted-email]')
        .replace(/(?:gh[pousr]_[A-Za-z0-9]{15,}|github_pat_[A-Za-z0-9_]{15,}|apify_api_[A-Za-z0-9]{15,})/g,'[redacted-secret]')
        .replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, maxLength) : null;
}

function finiteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isoTimestamp(value: unknown): string | null {
    if (typeof value !== 'string' || !value.trim()) return null;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function safeHttpUrl(value: unknown, requiredHost?: string): string | null {
    const text = cleanText(value, 2_000);
    if (!text) return null;
    try {
        const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
        url.search = ''; url.hash = '';
        if (requiredHost && ![requiredHost, `www.${requiredHost}`].includes(url.hostname.toLowerCase())) return null;
        return url.toString();
    } catch {
        return null;
    }
}

function isGitHubUrl(value: string | null, expectedSegments: number): boolean {
    if (!value) return false;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search && !url.hash
            && ['github.com', 'www.github.com'].includes(url.hostname.toLowerCase())
            && url.pathname.split('/').filter(Boolean).length === expectedSegments;
    } catch {
        return false;
    }
}

function isGitHubReleaseUrl(value:string|null, fullName:string|null, tag:string|null):boolean {
    if (!value || !fullName || !tag) return false;
    try {
        const u=new URL(value);
        const parts=u.pathname.split('/').filter(Boolean);
        if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||!['github.com','www.github.com'].includes(u.hostname.toLowerCase()))return false;
        return parts.length>=5&&parts[2]==='releases'&&parts[3]==='tag'
            && decodeURIComponent(parts.slice(0,2).join('/')).toLowerCase()===fullName.toLowerCase()
            && decodeURIComponent(parts.slice(4).join('/'))===tag;
    } catch {return false;}
}

function positiveInteger(value: number | null): boolean {
    return value !== null && Number.isSafeInteger(value) && value > 0;
}

function nonNegativeOrNull(value: number | null): boolean {
    return value === null || (Number.isFinite(value) && value >= 0);
}

function isTimestamp(value: string): boolean {
    return Number.isFinite(Date.parse(value));
}

function isTimestampOrNull(value: string | null): boolean {
    return value === null || isTimestamp(value);
}

function asObject(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}
