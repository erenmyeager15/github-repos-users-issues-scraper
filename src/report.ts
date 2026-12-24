import { issueLabel } from './monitoring.js';
import type { RepoRecord } from './types.js';

export function buildChangeReport(records: RepoRecord[], monitorName: string): string {
    const lines = [
        '# GitHub repository watchlist',
        '',
        `Watchlist: ${monitorName}`,
        `Repositories observed: ${records.length}`,
        '',
    ];
    if (records.length === 0) return `${lines.join('\n')}No repository rows were saved in this run.\n`;

    for (const record of records) {
        lines.push(`## ${record.fullName ?? 'Unknown repository'}`);
        lines.push(`- Status: ${record.monitoringStatus}`);
        lines.push(`- Note: ${record.monitoringNote}`);
        lines.push(`- Stars: ${value(record.stars)}${deltaText(record.starDelta)}`);
        lines.push(`- Forks: ${value(record.forks)}${deltaText(record.forkDelta)}`);
        lines.push(`- Open issues: ${value(record.openIssues)}${deltaText(record.openIssuesDelta)}`);
        lines.push(`- Latest release: ${markdownText(record.latestRelease?.tagName ?? 'none observed')}`);
        if (record.changeSignals.length > 0) lines.push(`- Signals: ${record.changeSignals.join(', ')}`);
        for (const issue of record.newIssues) lines.push(`- New ${markdownText(issueLabel(issue))}`);
        lines.push('');
    }
    return `${lines.join('\n')}\n`;
}

export function buildChangeCsv(records: RepoRecord[]): string {
    const header = [
        'repository', 'status', 'signals', 'stars', 'starDelta', 'forks', 'forkDelta',
        'openIssues', 'openIssuesDelta', 'latestRelease', 'isNewRelease', 'newIssuesCount',
        'pushedAt', 'observedAt', 'url',
    ];
    const rows = records.map((record) => [
        record.fullName,
        record.monitoringStatus,
        record.changeSignals.join('|'),
        record.stars,
        record.starDelta,
        record.forks,
        record.forkDelta,
        record.openIssues,
        record.openIssuesDelta,
        record.latestRelease?.tagName,
        record.isNewRelease,
        record.newIssuesCount,
        record.pushedAt,
        record.scrapedAt,
        record.url,
    ].map(csv).join(','));
    return `${header.join(',')}\n${rows.join('\n')}${rows.length ? '\n' : ''}`;
}

function csv(value: unknown): string {
    if (value === null || value === undefined) return '';
    const raw = String(value);
    const text = typeof value === 'string' && /^\s*[=+\-@]/.test(raw) ? String.fromCharCode(39) + raw : raw;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function value(input: number | null): string {
    return input === null ? 'unavailable' : String(input);
}

function deltaText(input: number | null): string {
    if (input === null) return '';
    return ` (${input >= 0 ? '+' : ''}${input})`;
}

function markdownText(value: string): string {
    return value.replace(/[&<>]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[char] ?? char))
      .replace(/[\[\]\(\)*_]/g, char => String.fromCharCode(92) + char);
}
