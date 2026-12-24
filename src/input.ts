import type { ActorInput } from './types.js';

const OWNER_PATTERN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const REPOSITORY_PATTERN = /^[a-z\d._-]{1,100}$/i;
const MAX_REPOSITORIES = 1_000;
const MAX_USERS = 500;
const MAX_SEARCH_QUERIES = 20;
const MAX_SEARCH_QUERY_LENGTH = 256;

export interface NormalizedActorInput {
    repos: string[];
    users: string[];
    searchQueries: string[];
    includeIssues: boolean;
    maxIssuesPerRepo: number;
    includeLatestRelease: boolean;
    trackChanges: boolean;
    monitorName: string;
    observationHistoryLimit: number;
    includeUserRepos: boolean;
    maxReposPerUser: number;
    maxResults: number;
    githubToken: string;
    proxyConfiguration: NonNullable<ActorInput['proxyConfiguration']>;
}

export function normalizeInput(input: ActorInput): NormalizedActorInput {
    if (!isObject(input)) throw new Error('Input must be a JSON object.');

    const rawRepos = stringArray(input.repos, 'repos', MAX_REPOSITORIES);
    const rawUsers = stringArray(input.users, 'users', MAX_USERS);
    const rawQueries = stringArray(input.searchQueries, 'searchQueries', MAX_SEARCH_QUERIES);

    const repos = uniqueNormalized(rawRepos, parseRepositoryIdentifier, 'repository');
    if (rawUsers.length || input.includeUserRepos === true) throw new Error('User profile and user-repository collection is disabled. Supply public repository identifiers instead.');
    const users: string[] = [];
    const searchQueries = uniqueSearchQueries(rawQueries);

    if (repos.length === 0 && users.length === 0 && searchQueries.length === 0) {
        throw new Error('Provide at least one repository or repository search query.');
    }

    if (input.githubToken !== undefined && input.githubToken !== '') throw new Error('Public-only repository monitoring does not accept GitHub tokens.');
    const proxyConfiguration = input.proxyConfiguration ?? { useApifyProxy: false };
    if (!isObject(proxyConfiguration) || (input.proxyConfiguration === null)
        || Object.keys(proxyConfiguration).some(key => !['useApifyProxy','apifyProxyGroups','proxyUrls'].includes(key))
        || (proxyConfiguration.useApifyProxy !== undefined && proxyConfiguration.useApifyProxy !== false)
        || (proxyConfiguration.apifyProxyGroups !== undefined && (!Array.isArray(proxyConfiguration.apifyProxyGroups)||proxyConfiguration.apifyProxyGroups.length))
        || (proxyConfiguration.proxyUrls !== undefined && (!Array.isArray(proxyConfiguration.proxyUrls)||proxyConfiguration.proxyUrls.length))) {
        throw new Error('Public API monitoring accepts direct access only; proxy settings must be disabled.');
    }

    return {
        repos,
        users,
        searchQueries,
        includeIssues: booleanValue(input.includeIssues, false, 'includeIssues'),
        maxIssuesPerRepo: integerValue(input.maxIssuesPerRepo, 20, 0, 100, 'maxIssuesPerRepo'),
        includeLatestRelease: booleanValue(input.includeLatestRelease, true, 'includeLatestRelease'),
        trackChanges: booleanValue(input.trackChanges, true, 'trackChanges'),
        monitorName: monitorNameValue(input.monitorName),
        observationHistoryLimit: integerValue(input.observationHistoryLimit, 12, 2, 50, 'observationHistoryLimit'),
        includeUserRepos: booleanValue(input.includeUserRepos, false, 'includeUserRepos'),
        maxReposPerUser: integerValue(input.maxReposPerUser, 20, 0, 100, 'maxReposPerUser'),
        maxResults: integerValue(input.maxResults, 1, 1, 1_000, 'maxResults'),
        githubToken: '',
        proxyConfiguration,
    };
}

function monitorNameValue(value: unknown): string {
    const resolved = value ?? 'github-repository-watchlist';
    if (typeof resolved !== 'string') throw new Error('monitorName must be a string.');
    const normalized = resolved.replace(/\s+/g, ' ').trim();
    if (!normalized || normalized.length > 80 || !/^[a-z\d][a-z\d ._-]*$/i.test(normalized) || normalized.includes('@')) {
        throw new Error('monitorName must be a 1-80 character watchlist label using letters, numbers, spaces, dots, underscores, or hyphens.');
    }
    return normalized;
}

export function parseRepositoryIdentifier(raw: string): string | null {
    const value = raw.trim();
    if (!value) return null;

    let parts: string[];
    if (/^https?:\/\//i.test(value)) {
        try {
            const url = new URL(value);
            if (!['github.com', 'www.github.com'].includes(url.hostname.toLowerCase()) || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || (url.search && url.search !== '?tab=readme')) return null;
            parts = url.pathname.split('/').filter(Boolean);
        } catch {
            return null;
        }
    } else {
        parts = value.replace(/^github\.com\//i, '').split('/').filter(Boolean);
    }

    if (parts.length !== 2) return null;
    const owner = decodeComponent(parts[0]);
    const repository = decodeComponent(parts[1]).replace(/\.git$/i, '');
    if (!owner || !repository || !OWNER_PATTERN.test(owner) || !REPOSITORY_PATTERN.test(repository)) return null;
    if (repository === '.' || repository === '..') return null;
    return `${owner}/${repository}`;
}

export function parseUserIdentifier(raw: string): string | null {
    const value = raw.trim();
    if (!value) return null;

    let username: string;
    if (/^https?:\/\//i.test(value)) {
        try {
            const url = new URL(value);
            if (!['github.com', 'www.github.com'].includes(url.hostname.toLowerCase()) || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || (url.search && url.search !== '?tab=readme')) return null;
            const parts = url.pathname.split('/').filter(Boolean);
            if (parts.length !== 1) return null;
            username = decodeComponent(parts[0]);
        } catch {
            return null;
        }
    } else {
        const normalized = value.replace(/^github\.com\//i, '').replace(/^@/, '').replace(/\/+$/, '');
        if (normalized.includes('/')) return null;
        username = decodeComponent(normalized);
    }

    return OWNER_PATTERN.test(username) ? username : null;
}

function uniqueNormalized(
    values: string[],
    parser: (value: string) => string | null,
    label: string,
): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    const invalid: string[] = [];
    for (const value of values) {
        const normalized = parser(value);
        if (!normalized) {
            invalid.push(value);
            continue;
        }
        const key = normalized.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(normalized);
    }
    if (invalid.length > 0) {
        throw new Error(`Invalid ${label} input; check the identifier format.`);
    }
    return result;
}

function uniqueSearchQueries(values: string[]): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const raw of values) {
        const query = raw.replace(/\s+/g, ' ').trim();
        if (!query) throw new Error('searchQueries cannot contain an empty query.');
        if (query.length > MAX_SEARCH_QUERY_LENGTH) {
            throw new Error(`Each search query must be at most ${MAX_SEARCH_QUERY_LENGTH} characters.`);
        }
        const key = query.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(query);
    }
    return result;
}

function stringArray(value: unknown, field: string, maximum: number): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new Error(`${field} must be an array of strings.`);
    if (value.length > maximum) throw new Error(`${field} supports at most ${maximum} entries per run.`);
    if (!value.every((item) => typeof item === 'string')) throw new Error(`${field} must contain only strings.`);
    return value as string[];
}

function integerValue(value: unknown, fallback: number, minimum: number, maximum: number, field: string): number {
    const resolved = value ?? fallback;
    if (!Number.isInteger(resolved) || (resolved as number) < minimum || (resolved as number) > maximum) {
        throw new Error(`${field} must be an integer from ${minimum} to ${maximum}.`);
    }
    return resolved as number;
}

function booleanValue(value: unknown, fallback: boolean, field: string): boolean {
    const resolved = value ?? fallback;
    if (typeof resolved !== 'boolean') throw new Error(`${field} must be true or false.`);
    return resolved;
}

function decodeComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return '';
    }
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
