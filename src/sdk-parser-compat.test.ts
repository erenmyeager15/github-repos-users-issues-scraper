import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
const app=createRequire(import.meta.url);
const sdk=createRequire(app.resolve('apify'));
const core=createRequire(sdk.resolve('@crawlee/core'));
const utils=createRequire(sdk.resolve('@crawlee/utils'));
test('exact guarded SDK parser bridge and real dependency code paths pass synthetic fixtures',()=>{
 const r=spawnSync(process.execPath,['scripts/verify-sdk-parser-compat.cjs','--check'],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
 const cheerio=utils('cheerio');
 const html='<html><body><section><a class="item">A &amp; B</a><a class="item">C</a><a class="disabled">D</a></section><table><tr><td>X</td></tr></table></body></html>';
 for(const opts of [{},{xmlMode:true}]){
   const $=cheerio.load(html,opts);assert.equal($('a.item:not(.disabled)').length,2);
   assert.equal($('section a:nth-child(2)').text(),'C');assert.equal($('a.item').first().text(),'A & B');assert.equal($('table tr td').text(),'X');
 }
 const glob=core('minimatch');assert.equal(glob.minimatch('https://fixture.test/x','https://fixture.test/**'),true);
});
