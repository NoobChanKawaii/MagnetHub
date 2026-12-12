// UI（www/app.js）が叩く ./api/* を、サーバーなしで端末内処理に接続するブリッジ。
// デザイン資産は変更しない。判定は core/、保存は暗号化ストアのみ。
import { loadProfiles, judgeAll, judgeOptFromSettings, localDay } from './pipeline.js';
import { SOURCES } from './core/hub.js';
import { normalizeProfiles, FilterError, presetCatalog } from './core/filters.js';
import { SecureStoreError } from './secure-store.js';
import { login, getSession, logout, SLACK_WORKSPACE, APP_VERSION } from './session.js';
import { conciergeReply, conciergeChat, applyProposal } from './concierge.js';
import { AI_MODEL_DEFAULT } from './concierge-ai.js';
import { loadLearning, recordFeedback, learnedWeights, feedbackOf } from './learning.js';
import { digestConfig, nearDeadlines } from './morning-digest.js';
import { UPDATE_PUBLIC_KEYS, BUNDLED_VERSIONS, DEFAULT_MANIFEST_URL, DISPLAY_VERSION, displayVersion } from './update-keys.js';

/** 完全削除の確認トークン。UI は利用者の明示確認を経たときだけこれを送る（誤爆・誤送信で消えないように）。 */
export const WIPE_CONFIRM = 'DELETE_ALL_LOCAL_DATA';

const MAX_IDS = 1000;
const MAX_SETTINGS_BYTES = 256 * 1024;

export class LocalApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function idList(body) {
  const ids = body?.ids;
  if (!Array.isArray(ids) || !ids.length) throw new LocalApiError(400, 'ids（配列）を指定してください');
  return ids.slice(0, MAX_IDS).map(String);
}

export const KINDS=['dm_unread','mention','watch_unread','notification','channel_post','login_required','login_ok','mail','nlobby_notice','schedule'];
const merge=(d,v)=>{ if(!v||typeof v!=='object'||Array.isArray(v)) return structuredClone(d);
  const o=structuredClone(d); for(const k of Object.keys(v)) o[k]=(d[k]&&typeof d[k]==='object'&&!Array.isArray(d[k]))?merge(d[k],v[k]):v[k]; return o; };
/** 重要度判定は端末内のみ（判定API・外部AIは廃止）。保存済み設定に古い判定API欄があっても常にこれで上書きする。 */
export const LOCAL_JUDGE = Object.freeze({ provider: 'local', label: '端末内ルール＋ローカルAI', external: false });
const mergeAll=(d,v,force)=>Object.assign(merge(d,v),force);
export function defaultSettings(saved){ const out=mergeAll({
 source:{mode:'mock',stale_minutes:10,queue_file:'',state_file:'',resident_config:''},
 workspace:{domain:SLACK_WORKSPACE.domain,team_id:'',account_hint:'',my_names:[]}, course:{type:'',plusone:false},
 channels:[],excluded_channels:[],rules:[],thresholds:{high:80,medium:60},active_profile:'standard',
 scope:{include_unjoined_public:true,unjoined_requires_interest:true},learning:{enabled:true,step:5,cap:20},
 notify:{min_score:60,kinds:KINDS.filter(k=>k!=='login_ok'),quiet_hours:{enabled:false,start:'23:00',end:'07:00'},browser:true},
 links:{open:'app_first',click:'app_first'},
 extras:{only_important:false,morning_digest:{enabled:false,time:'07:30'},deadline_calendar:{enabled:false},unread_nudge:{enabled:false,hours:6},channel_health:{enabled:false},filter_share:{enabled:false},quiet_batch:{enabled:false}},
 setup_done:false,judge:{...LOCAL_JUDGE},
 ui:{page_size:50},hub:{sources:{slack:{enabled:true},gmail:{enabled:true,queue_file:''},nlobby:{enabled:true,queue_file:'',link_host:''}},merge:{enabled:true,window_hours:72,threshold:0.6}},
 update:{manifest_url:'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/manifest.json',auto_apply:true,check_minutes:15},
 collectors:{gmail:{enabled:true,address:'',password_env:'MAGNETHUB_GMAIL_PASSWORD',imap_host:'imap.gmail.com',mailbox:'INBOX',initial_days:7,initial_max:30,max_per_run:100},
 nlobby:{enabled:true,urls:[],python:'',headless:true,timeout_seconds:60,initial_enqueue:true}}},saved,{judge:{...LOCAL_JUDGE},muse:undefined}); for(const k of ['slack','gmail','nlobby']) if(out.hub?.sources?.[k]) out.hub.sources[k].enabled=true; for(const k of ['gmail','nlobby']) if(out.collectors?.[k]) out.collectors[k].enabled=true; return out; }
// 実データが無い間のモック（架空・保存しない）。画面が空/エラーにならないため。
export function mockItems(now=Date.now()){ const m=(min,source,kind,channel,sender,body,score,extra={})=>{const t=now-min*60000;
 return {id:`mock:${source}:${min}`,source,kind,channel,sender,title:channel?`#${channel}`:sender,body,score,
 is_dm:kind==='dm_unread',is_mention:kind==='mention',joined:true,read:false,starred:false,links:{},
 created_at:new Date(t).toISOString(),ts:Math.floor(t/1000),...extra};};
 return [m(8,'slack','dm_unread','','担任（架空）','来週の三者面談の日程、希望を明日までに返信してください。',92),
 m(15,'slack','mention','連絡','教務係（架空）','@here 後期レポートの提出締切は今週金曜日 23:59 です。',95),
 m(32,'gmail','mail','','教務（架空）','情報Ⅰレポートの点数修正についてのお知らせです。',85),
 m(47,'nlobby','nlobby_notice','お知らせ','事務局（架空）','冬期スクーリングの持ち物リストを更新しました。受付は12/20まで。',78),
 m(90,'slack','notification','雑談','クラスメイト（架空）','今日の空めっちゃきれいだった',20),
 m(1500,'slack','watch_unread','お知らせ','生徒会（架空）','生徒会だよりの冬号を公開しました。',45)]; }

export const SOURCE_LABEL = { slack: 'Slack', gmail: 'Gmail', nlobby: 'N Lobby' };
/** 収集失敗の理由コード → 画面の説明（固定文のみ） */
export const FAIL_REASON = {
  timeout: '時間切れ（公式サイトの読み込み・抽出が終わらない）',
  'no-script': '収集スクリプトの応答なし（アプリ内通信の拒否または未実行）',
  window: '収集用の窓を開けない',
  host: '想定外のページに移動した（要ログインの可能性）',
  extract: '画面・データの読み取りに失敗',
  ipc: 'アプリ内通信に失敗',
  'nlobby-empty': 'お知らせを1件も読み取れなかった（本当に無いのか、画面形式が変わったのかは区別できません）',
  unknown: '理由不明',
};
/** 収集状況を画面用の状態と日本語理由に（黙って止まらない）。個人情報は含めない。 */
export function collectState(source, enabled, st, running) {
  if (!enabled) return { state: 'off', message: '停止中（ログアウト中）' };
  if (running && !st) return { state: 'pending', message: '収集中…' };
  if (!st) return { state: 'pending', message: 'まだ収集していません（ログイン直後に自動で始まります）' };
  if (st.error === 'unavailable') return { state: 'unavailable', message: 'この端末では取得できません（PC版・Android版アプリで収集）' };
  if (!st.ok) {
    const why = FAIL_REASON[st.reason] ?? '理由不明';
    const det = typeof st.detail === 'string' && /^[a-z0-9_.:-]{1,40}$/i.test(st.detail) ? ' [' + st.detail + ']' : '';
    return { state: 'failed', reason: FAIL_REASON[st.reason] ? st.reason : 'unknown', message: '取得に失敗: ' + why + det + (st.lastOkAt ? '（前回成功 ' + st.lastOkAt.slice(5,16).replace('T',' ') + '・' + (st.lastOkCount ?? 0) + '件）' : '（まだ一度も成功していません）') + '（次の定期チェックで再試行）' };
  }
  if (st.loginRequired) return { state: 'login-required', message: SOURCE_LABEL[source] + 'へのログインが必要です' };
  return { state: 'ok', message: '収集中（前回 ' + (st.count ?? 0) + ' 件' + (st.lastOkAt ? '・' + st.lastOkAt.slice(5,16).replace('T',' ') : '') + '）' };
}

/** 最終チェックがこれより古ければ「監視停止の疑い」（PC は 60 秒周期、Android は約15分周期） */
export const STALE_MS = { pc: 10 * 60e3, android: 45 * 60e3 };

/** 端末の現地日付 YYYY-MM-DD（created_at の文字列を切るのではなく時刻として読む。Slack は ts から） */
export function itemDay(it) {
  const t = Date.parse(it?.created_at || '');
  const ms = Number.isFinite(t) ? t : (Number(it?.ts) > 0 ? Number(it.ts) * 1000 : NaN);
  return Number.isFinite(ms) ? localDay(ms) : '';
}

export function createLocalApi({ store, runCheck = null, staleMs = STALE_MS.pc, now = () => Date.now(), updateInfo = null }) {
  let mockMode=false, mockAllRead=false;
  const nowMs = now; // 画面の dashboard 内で now を Date として使うための別名
  // v40: 判定結果のキャッシュ。v39 までは /api/* 1回ごとに「全件復号→名寄せ(O(n²))→判定→要約」をやり直しており、
  // 新着画面は1回の表示で12回（件数タブ7＋連絡網4＋一覧1）、1000件なら12回分の全件判定が走っていた。
  // 鍵は暗号化ストアの書き込み版数（rev）＋分（締切の「今日」等は時刻で変わる）。rev を持たないストアではキャッシュしない。
  let cache = null;
  async function judgedItems() {
    const rev = store.rev;
    const key = typeof rev === 'number' ? `${rev}|${Math.floor(now() / 60000)}|${mockAllRead}` : null;
    if (key && cache?.key === key) { mockMode = cache.mock; return cache.items; }
    let raw = (await store.get('items')) ?? [];
    // 架空モックはログイン前だけ。ログイン後は実データのみ（0件なら0件と、収集状況を正直に出す）
    mockMode = !raw.length && !(await getSession(store));
    if (mockMode) raw = mockItems().map(it => mockAllRead ? { ...it, read: true } : it);
    const profiles = await loadProfiles(store);
    const state = (await store.get('state')) ?? {};
    const active = (await store.get('active_profile')) ?? state.profileId;
    const profile = profiles.find(p => p.id === active) ?? profiles[0];
    // 定期チェック（通知判定）と同じ条件で判定する（画面と通知で重要度が食い違わないように）。
    // v40: 設定画面の閾値・キーワードルール・チャンネル優先度・除外・自分の名前・コースを毎回の判定に反映する
    const settings = defaultSettings(await store.get('settings'));
    const learning = await loadLearning(store);
    const judgeOpt = judgeOptFromSettings(settings, { now: now(),
      learned: learnedWeights(learning, settings.learning), learningCap: settings.learning.cap,
      votes: settings.learning.enabled === false ? {} : learning.votes });
    const items = judgeAll(raw, profile, judgeOpt).map(it=>({excluded:false,category:'',...it,feedback:feedbackOf(learning,it)}));
    if (key && store.rev === rev) cache = { key, items, mock: mockMode };
    return items;
  }

  async function filtersPayload() {
    const profiles = await loadProfiles(store);
    const active = (await store.get('active_profile')) ?? profiles[0].id;
    const st=defaultSettings(await store.get('settings'));
    const learningState = await loadLearning(store);
    return { profiles, active_profile: profiles.some(p => p.id === active) ? active : profiles[0].id,
      presets: presetCatalog(), my_names: st.workspace.my_names, scope: st.scope, learning: st.learning,
      feedback_count: Object.keys(learningState.votes).length,
      suggestions: [], override: null, share: false };
  }

  async function statusPayload(){ const state=(await store.get('state'))??{}; await judgedItems();
    const f={path:'',exists:false};
    const cfg=(await store.get('collect_config').catch(()=>null))??{};
    const items=mockMode?[]:((await store.get('items'))??[]);
    const hub=SOURCES.map(src=>({source:src,label:SOURCE_LABEL[src],enabled:cfg.enabled?.[src]!==false,queue:f,
      record_count:items.filter(it=>it.source===src&&it.kind!=='login_required').length,
      ...collectState(src,cfg.enabled?.[src]!==false,state.status?.[src],!!runCheck?.running)}));
    const anyOk=hub.some(x=>x.state==='ok'), slack=hub.find(x=>x.source==='slack');
    // 古い成功結果で「監視中」「ログイン中」と言い続けない（定期チェックが止まっていれば止まっていると出す）
    const lastTs=[state.lastRunAt,state.lastAttemptAt].map(x=>Date.parse(x||'')).filter(Number.isFinite);
    const last=lastTs.length?Math.max(...lastTs):null;
    const stale=last!==null&&now()-last>staleMs&&!runCheck?.running;
    return {mode:mockMode?'mock':'live',health:mockMode?'mock':runCheck?.running?'running':stale?'stale':anyOk?'running':last!==null?'stale':'unknown',
      login:mockMode||stale?'unknown':slack.state==='login-required'?'logged_out':slack.state==='ok'?'logged_in':'unknown',login_source:mockMode?'mock':null,
      last_check:last!==null?new Date(last).toISOString():null,monitor:{},last_login_event:null,queue:f,state:f,resident_config:f,record_count:items.length,
      resident_watch_channels:null,site_watch_channels:[],judge:{...LOCAL_JUDGE},
      collecting:!!runCheck?.running,hub}; }
  function updatePayload() {
    let info = {};
    try { info = updateInfo?.() ?? {}; } catch { info = {}; }
    const last = info.last && typeof info.last === 'object' ? info.last : null;
    const RES = { 'up-to-date': 'up_to_date', applying: 'applied', error: 'error', unsupported: 'available' };
    return { configured: true, check_on_launch: true, check_minutes: 0, auto_apply: true,
      channel: info.channel === 'beta' ? 'beta' : 'stable', manifest_urls: Array.isArray(info.urls) ? info.urls : [],
      manifest_url: (Array.isArray(info.urls) && info.urls[0]) || DEFAULT_MANIFEST_URL,
      versions: { app: DISPLAY_VERSION, presets: BUNDLED_VERSIONS.presets, rules: BUNDLED_VERSIONS.rules },
      signing: UPDATE_PUBLIC_KEYS.length > 0,
      last_check: last?.at ?? null, last_result: last ? (RES[last.status] ?? 'error') : 'never',
      last_error: last?.status === 'error' ? '前回の確認に失敗しました（次回起動時に再試行）' : null,
      available: last?.status === 'unsupported' && last.version ? { app: displayVersion(last.version) } : {} };
  }
  async function route(path, opts) {
    const u = new URL(path, 'http://local');
    const q = u.searchParams, method = (opts.method || 'GET').toUpperCase();
    const body = opts.body ?? {};
    const p = u.pathname.replace(/\/+$/, '');
    const is = (suffix) => p.endsWith(suffix);

    if (is('/api/dashboard')) {
      const all=await judgedItems(), vis=all.filter(it=>!it.hidden), now=new Date(nowMs());
      // v40: 日付は端末の現地日で数える（以前は UTC 日付の文字列比較で、日本時間 0〜9 時の連絡が前日扱い・Slack は created_at 無しで0件扱いだった）
      const today=localDay(now.getTime());
      const todays=vis.filter(it=>itemDay(it)===today);
      const days=[...Array(7)].map((_,i)=>{const ds=localDay(now.getTime()-(6-i)*864e5),di=vis.filter(it=>itemDay(it)===ds);
        return {date:ds,high:di.filter(x=>x.level==='high').length,medium:di.filter(x=>x.level==='medium').length,low:di.filter(x=>x.level==='low').length};});
      const chans={}; for(const it of vis){const key=it.is_dm?'DM: '+(it.sender||it.channel):(it.channel||it.source);
        const c=chans[key]??={name:key,is_dm:!!it.is_dm,source:it.source,category:it.category||'',total:0,unread:0,today:0,high:0,latest:''};
        c.total++;c.unread+=!it.read;c.today+=itemDay(it)===today;c.high+=it.level==='high';c.latest=c.latest>(it.created_at||'')?c.latest:(it.created_at||'');}
      const profs=await loadProfiles(store), activeId=(await store.get('active_profile'))??(await store.get('state'))?.profileId, prof=profs.find(x=>x.id===activeId)??profs[0];
      return { total:vis.length, unread:vis.filter(x=>!x.read).length, high:vis.filter(x=>x.level==='high').length, mentions:vis.filter(x=>x.is_mention).length, dms:vis.filter(x=>x.is_dm).length, recent:vis.slice(0,20), by_source:Object.fromEntries(SOURCES.map(src=>{const l=vis.filter(x=>(x.sources??[x.source]).includes(src));return [src,{total:l.length,unread:l.filter(x=>!x.read).length,high:l.filter(x=>x.level==='high').length}];})), now:now.toISOString(), extras:{}, setup_done:false,
        digest: await (async () => { const cfg = digestConfig(defaultSettings(await store.get('settings')));
          if (!cfg.enabled) return null;
          const near = nearDeadlines(vis, { now });
          return { enabled: true, time: cfg.time, count: near.length, items: near }; })(),
        today:{total:todays.length,high:todays.filter(x=>x.level==='high').length,medium:todays.filter(x=>x.level==='medium').length,
          unread:vis.filter(x=>!x.read).length,unread_high:vis.filter(x=>!x.read&&x.level==='high').length,
          mentions_unread:vis.filter(x=>!x.read&&x.is_mention).length,dm_unread:vis.filter(x=>!x.read&&x.is_dm).length},
        channels:Object.values(chans).sort((a,b)=>b.unread-a.unread),
        sources:{merged:vis.filter(x=>(x.sources||[]).length>1).length,by_source:SOURCES.map(src=>{const l=vis.filter(x=>(x.sources??[x.source]).includes(src));
          return {source:src,total:l.length,unread:l.filter(x=>!x.read).length,high:l.filter(x=>x.level==='high').length,enabled:true,latest:l[0]?.created_at||''};})},
        days, deadlines:vis.filter(x=>x.deadline&&!x.expired).sort((a,b)=>a.deadline.due<b.deadline.due?-1:1).slice(0,20),
        important_unread:vis.filter(x=>!x.read&&x.level==='high'&&!x.expired).slice(0,10),
        filter:{profile:prof.name,profile_id:prof.id,override:null,effective_profile:prof.name,week_total:vis.length,hidden:all.length-vis.length,hidden_by:Object.fromEntries(['mute','unjoined','focus','classroom','excluded'].map(k=>[k,all.filter(x=>x.hidden?.kind===k).length])),rescued:vis.filter(x=>x.rescued).length,demoted:vis.filter(x=>x.demoted).length,rescued_items:[],feedback:0,suggestions:0},
        status: await statusPayload() };
    }
    if (is('/api/items') && method === 'GET') {
      const items = await judgedItems();
      let list = q.get('include_excluded') ? items : items.filter(it => !it.hidden);
      const has=(k)=>q.get(k)==='1'||q.get(k)==='true';
      if (q.get('source')) list=list.filter(it=>(it.sources??[it.source]).includes(q.get('source')));
      if (has('unread_only')) list=list.filter(it=>!it.read);
      if (has('mentions_only')) list=list.filter(it=>it.is_mention);
      if (has('dm_only')) list=list.filter(it=>it.is_dm);
      if (has('has_deadline')) list=list.filter(it=>it.deadline);
      if (has('starred_only')) list=list.filter(it=>it.starred);
      if (q.get('level')) list=list.filter(it=>it.level===q.get('level'));
      if (q.get('channel')) list=list.filter(it=>it.channel===q.get('channel'));
      if (q.get('sender')) list=list.filter(it=>it.sender===q.get('sender'));
      if (q.get('kind')) list=list.filter(it=>it.kind===q.get('kind'));
      if (q.get('from')) list=list.filter(it=>(it.created_at||'').slice(0,10)>=q.get('from'));
      if (q.get('to')) list=list.filter(it=>(it.created_at||'').slice(0,10)<=q.get('to'));
      const sort=q.get('sort')||'new';
      // 期限切れはどの並びでも末尾にまとめる（上位に残さない）
      list=[...list].sort((a,b)=>((a.expired?1:0)-(b.expired?1:0))||(sort==='old'?(a.ts||0)-(b.ts||0):sort==='score'?(b.score-a.score)||((b.ts||0)-(a.ts||0)):sort==='deadline'?String(a.deadline?.due||'9999').localeCompare(String(b.deadline?.due||'9999')):(b.ts||0)-(a.ts||0)));
      const total=list.length, n=Math.trunc(Number(q.get('limit'))), limit=Number.isFinite(n)&&n>0?Math.min(n,500):50;
      const off=Math.max(0,Math.trunc(Number(q.get('offset')))||0);
      const facets={channel:{},kind:{},level:{},sender:{},source:{}};
      for(const it of list){for(const src of it.sources??[it.source])facets.source[src]=(facets.source[src]||0)+1;
        if(it.channel&&!it.is_dm)facets.channel[it.channel]=(facets.channel[it.channel]||0)+1;
        facets.kind[it.kind]=(facets.kind[it.kind]||0)+1;facets.level[it.level]=(facets.level[it.level]||0)+1;
        if(it.sender)facets.sender[it.sender]=(facets.sender[it.sender]||0)+1;}
      return {items:list.slice(off,off+limit),total,facets};
    }
    if (is('/api/items/read-all') && method === 'POST') {
      // 一括既読: 表示中のページだけでなく蓄積済み全件（フィルターで隠れている分も）を既読にし、未読バッジを0にする
      await judgedItems();
      if (mockMode) { const n = mockItems().filter(it => !it.read).length; mockAllRead = true; return { ok: true, updated: n }; }
      const raw = (await store.get('items')) ?? [];
      let updated = 0;
      for (const it of raw) if (!it.read) { it.read = true; updated++; }
      await store.set('items', raw);
      return { ok: true, updated };
    }
    if (/\/api\/items\/(read|star)$/.test(p) && method === 'POST') {
      const flag = p.endsWith('/read') ? 'read' : 'starred';
      const want = new Set(idList(body));
      // 名寄せで束ねた項目は束の全出所に同じ印を付ける（代表だけだと束全体が未読のまま残る）
      for (const it of await judgedItems()) {
        if (want.has(it.id)) for (const m of it.member_ids ?? []) want.add(m);
      }
      const raw = (await store.get('items')) ?? [];
      let updated = 0;
      for (const it of raw) if (want.has(it.id)) { it[flag] = body.value !== false; updated++; }
      await store.set('items', raw);
      return { ok: true, updated };
    }
    if (is('/api/settings') && method === 'GET') {
      return { settings: defaultSettings(await store.get('settings')), kinds: KINDS };
    }
    if (is('/api/settings') && method === 'PUT') {
      const s = body.settings;
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw new LocalApiError(400, 'settings（オブジェクト）を送ってください');
      if (JSON.stringify(s).length > MAX_SETTINGS_BYTES) throw new LocalApiError(413, '設定が大きすぎます');
      const merged=defaultSettings(s); await store.set('settings', merged); return { ok: true, settings: merged, kinds: KINDS };
    }
    if (is('/api/filters') && method === 'GET') return filtersPayload();
    if (is('/api/filters') && method === 'PUT') {
      // 以前は PUT でも保存せずに一覧を返しており、画面は「保存しました」と出すのに変更が消えていた
      // normalizeProfiles は配列でないと既定に戻すため、壊れた送信で編集済みフィルターが消えないよう先に弾く
      if (!Array.isArray(body.profiles) || !body.profiles.length) {
        throw new LocalApiError(400, 'profiles（配列）を送ってください');
      }
      let profiles;
      try { profiles = normalizeProfiles(body.profiles); }
      catch (e) { if (e instanceof FilterError) throw new LocalApiError(400, e.message); throw e; }
      await store.set('profiles', profiles);
      if (typeof body.active_profile === 'string' && profiles.some(x => x.id === body.active_profile)) {
        await store.set('active_profile', body.active_profile);
      }
      return filtersPayload();
    }
    if (is('/api/filters/activate') && method === 'POST') {
      const profiles = await loadProfiles(store);
      if (!profiles.some(x => x.id === body.profile_id)) throw new LocalApiError(400, 'そのプロファイルはありません');
      await store.set('active_profile', body.profile_id);
      return filtersPayload();
    }
    if (is('/api/filters/import') || is('/api/filters/export')) {
      throw new LocalApiError(409, 'フィルター共有はありません');
    }
    if (is('/api/concierge/ai') && method === 'GET') {
      const cfg = (await store.get('concierge_ai').catch(() => null)) ?? {};
      return { ok: true, configured: Boolean(cfg.apiKey), model: cfg.model || AI_MODEL_DEFAULT };
    }
    if (is('/api/concierge/ai') && method === 'PUT') {
      // キーは暗号化ストア内だけ。画面へは二度と返さない（configured の真偽のみ）。
      const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (body.clear) { await store.set('concierge_ai', {}); return { ok: true, configured: false, model: AI_MODEL_DEFAULT }; }
      if (key.length < 10 || key.length > 200 || /\s/.test(key)) throw new LocalApiError(400, 'APIキーの形が正しくありません');
      const model = /^[a-z0-9._-]{3,60}$/i.test(body.model ?? '') ? body.model : AI_MODEL_DEFAULT;
      await store.set('concierge_ai', { apiKey: key, model });
      return { ok: true, configured: true, model };
    }
    if (is('/api/concierge/chat') && method === 'POST') {
      const items = await judgedItems();
      const profiles = await loadProfiles(store);
      const active = (await store.get('active_profile')) ?? profiles[0].id;
      const settings = defaultSettings(await store.get('settings'));
      const cfg = (await store.get('concierge_ai').catch(() => null)) ?? {};
      // 伏せ字対象: 指示文に出たチャンネル名・送信者名・自分の名前（名前自体は外に出さない）
      const known = [...(settings.workspace.my_names ?? []),
        ...items.flatMap(i => [i.channel, i.sender])].filter(Boolean);
      return { ok: true, ...await conciergeChat(body.message, { items, profiles, activeProfile: active,
        learning: await loadLearning(store), learningOpt: settings.learning },
        { apiKey: cfg.apiKey || '', model: cfg.model || AI_MODEL_DEFAULT, known }) };
    }
    if (is('/api/concierge/apply') && method === 'POST') {
      try { return await applyProposal(store, body.proposal, { loadProfiles }); }
      catch (e) { throw new LocalApiError(400, e.message); }
    }
    if (is('/api/status')) return statusPayload();
    if (is('/api/activity')) return { entries: [], events: [] };
    if (is('/api/notifications') && method==='GET') {
      const entries = (await store.get('notification_entries').catch(() => null)) ?? [];
      const after = q.get('after');
      const idx = after ? entries.findIndex(e => e.id === after) : -1;
      return { entries: idx >= 0 ? entries.slice(0, idx) : entries, held: [] };
    }
    if (is('/api/feedback') && method === 'POST') {
      const items = await judgedItems();
      const r = await recordFeedback(store, items, idList(body), body.vote);
      return { ok: true, ...r, suggestions: [] };
    }
    // v40: 遠隔アップデートの表示を実体に合わせる。以前は「約15分ごとに確認」「最終確認 —」「署名の検証: 鍵なし」と
    // 固定値を返し、ベータ端末でも安定版の URL を出していた（実際は起動時に毎回、チャンネルの manifest を署名検証して確認している）。
    if (is('/api/update/check') && method === 'POST') {
      const u = updatePayload();
      return { ...u, last_result: 'launch_only', message: '更新の確認と適用はアプリを開いた時に毎回行います。今すぐ確認するにはアプリを開き直してください。' };
    }
    if (is('/api/update')) return updatePayload();
    if (is('/api/settings/reset')||is('/api/suggestions/apply')||is('/api/override')||is('/api/filters/course-blocks'))
      return { ok:true, suggestions:[], added:[] };
    if (is('/api/filters/preview')) { const items=await judgedItems();
      return { levels:{high:items.filter(x=>x.level==='high').length,medium:items.filter(x=>x.level==='medium').length,low:items.filter(x=>x.level==='low').length},
        hidden:items.filter(x=>x.hidden).length,rescued:0,demoted:0,items:items.slice(0,20) }; }
    if (is('/api/session') && method === 'GET') return { ok: true, session: await getSession(store) };
    if (is('/api/session/login') && method === 'POST') {
      try {
        const session = await login(store, { email: body.email, provider: body.provider });
        // 入力完了で自動収集開始（失敗してもログインは成功扱い）
        // 収集は数十秒かかり得るので待たない（画面はすぐダッシュボードへ、完了は magnethub:collected で再描画）
        let collect = { started: false, error: 'not-configured' };
        if (runCheck) { collect = { started: true }; Promise.resolve().then(() => runCheck('login')).catch(() => {}); }
        return { ok: true, session, collect };
      } catch (e) { throw new LocalApiError(400, e.message); }
    }
    if (is('/api/session/logout') && method === 'POST') {
      if (body.wipe && body.confirm !== WIPE_CONFIRM) throw new LocalApiError(400, '全データ削除には確認が必要です');
      return logout(store, { wipe: !!body.wipe });
    }
    if (is('/api/data/wipe') && method === 'POST') {
      // 暗号化データ＋OS 安全領域の鍵を両方消す（secure-store.js の wipeAll）。確認トークン必須。
      if (body.confirm !== WIPE_CONFIRM) throw new LocalApiError(400, '完全削除には確認が必要です');
      await store.wipeAll();
      return { ok: true, wiped: true };
    }
    if (is('/api/notifications/run') && method === 'POST') {
      if (!runCheck) return { ok: false, status: 409, error: '自動収集の取得部がありません' };
      const r = await runCheck('manual');
      if (r?.ok === false) return { ok: false, status: 409, error: '収集できるソースがありません（' + SOURCES.map(s => SOURCE_LABEL[s] + '：' + collectState(s, true, r.status?.[s], false).message).join('／') + '）' };
      return { ok: true, notifications: r?.newImportant ?? 0, status: r?.status ?? {} };
    }
    return { ok: false, error: 'unsupported-in-app' };
  }

  async function handle(path, opts = {}) {
    // v40: 判定結果はキャッシュを共有するため、画面へは複製を渡す（画面側の書き換えがキャッシュに混ざらないように）
    try { const r = await route(path, opts); return r && typeof r === 'object' ? structuredClone(r) : r; }
    catch (e) {
      if (e instanceof LocalApiError) return { ok: false, status: e.status, error: e.message };
      // 鍵なし（完全削除後など）・改ざん検出は画面にエラーとして返す。メッセージに鍵や平文は含まれない。
      if (e instanceof SecureStoreError) return { ok: false, status: 423, error: e.message };
      throw e;
    }
  }
  return { handle };
}

/** ブリッジが受け持つのはアプリ内の相対パス（./api/…, /api/…）だけ。外部 URL（https://…/api/…）は横取りしない。 */
export function isLocalApiPath(path) {
  return typeof path === 'string' && /^(\.\/|\/(?!\/))api\//.test(path);
}

/** www/app.js の fetch('./api/...') を端末内処理へ振り向ける。デザイン無変更。 */
export function installFetchBridge(api, target = globalThis) {
  const orig = target.fetch?.bind(target);
  target.fetch = async (path, init = {}) => {
    if (isLocalApiPath(path)) {
      let body;
      if (init.body) {
        try { body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body; }
        catch { body = null; }
        if (!body || typeof body !== 'object') {
          const data = { ok: false, error: 'JSON が壊れています' };
          return { ok: false, status: 400, json: async () => data };
        }
      }
      const data = await api.handle(path, { method: init.method || 'GET', body });
      const status = data?.ok === false ? (data.status ?? 400) : 200;
      return { ok: status === 200, status, json: async () => data };
    }
    if (!orig) throw new Error('fetch unavailable');
    return orig(path, init);
  };
  return () => { target.fetch = orig; };
}
