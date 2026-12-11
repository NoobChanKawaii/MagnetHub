import test from 'node:test'; import assert from 'node:assert';
import { defaultProfiles, normalizeProfiles } from '../src/core/filters.js';
import { judgeAll } from '../src/pipeline.js';
import { collectState } from '../src/local-api.js';
const it=(id,channel,body,extra={})=>({id,source:'slack',kind:'channel_post',channel,sender:'staff_info',title:'#'+channel,body,score:50,joined:true,read:false,created_at:'2026-12-11T08:00:00+09:00',ts:1,...extra});
test('集中は当たらない連絡を隠し、締切とDMは残す',()=>{
 const focus=defaultProfiles().find(p=>p.id==='focus'); assert.equal(focus.strict,true);
 const out=judgeAll([it('a','雑談','今日の空きれい'),it('b','info_お知らせ','レポート提出締切は明日です'),it('c','','相談です',{is_dm:true,kind:'dm_unread'})],focus);
 assert.equal(out.find(x=>x.id==='a').hidden?.kind,'focus');
 assert.equal(out.find(x=>x.id==='b').hidden,null);
 assert.equal(out.find(x=>x.id==='c').hidden,null);
});
test('保存済み集中もstrict復元',()=>{assert.equal(normalizeProfiles([{id:'focus',name:'集中',blocks:[]}])[0].strict,true);});
test('収集失敗理由に前回成功を具体表示',()=>{
 const s=collectState('gmail',true,{ok:false,reason:'timeout',lastOkAt:'2026-12-11T08:00:00+09:00',lastOkCount:20},false);
 assert.match(s.message,/Gmail|時間切れ/); assert.match(s.message,/前回成功 12-11 08:00・20件/);
 const n=collectState('nlobby',true,{ok:false,reason:'extract',detail:'stage:extracting'},false);
 assert.match(n.message,/読み取りに失敗.*stage:extracting.*まだ一度も成功/);
});
