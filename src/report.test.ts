import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRepositoryMonitoring } from './monitoring.js';
import { buildChangeCsv, buildChangeReport } from './report.js';
import { mapRepo } from './routes.js';

test('builds readable markdown and spreadsheet-safe CSV', () => {
    const monitored = applyRepositoryMonitoring(mapRepo({
        id: 1,
        full_name: 'owner/repo',
        name: 'repo',
        owner: { login: 'owner' },
        html_url: 'https://github.com/owner/repo',
        description: 'A repo, with a comma',
        stargazers_count: 3,
        forks_count: 1,
        open_issues_count: 0,
        created_at: '2020-01-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z',
    }, [], '2026-10-10T00:00:00Z', null, 'none'), null, 12).record;
    const markdown = buildChangeReport([monitored], 'US OSS');
    const csv = buildChangeCsv([monitored]);
    assert.match(markdown, /GitHub repository watchlist/);
    assert.match(markdown, /owner\/repo/);
    assert.match(csv, /repository,status,signals/);
    assert.match(csv, /owner\/repo,baseline/);
});

test('CSV formula-like string values are neutralized',()=>{
 const record=mapRepo({full_name:'owner/repo'},[]);record.latestRelease={releaseId:1,tagName:'=fixture',name:null,author:null,isPrerelease:false,publishedAt:null,url:null};
 assert.match(buildChangeCsv([record]), /'=fixture/);
});
