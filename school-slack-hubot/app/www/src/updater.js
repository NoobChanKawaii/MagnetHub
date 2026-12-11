// アプリ側 遠隔アップデート骨組み（Android / PC 共通）。
//
// 方針（セキュリティ最優先）:
// - 適用するのは実行されないデータ（プリセット / 判定ルール）だけ。
//   アプリ本体（コード）の更新は APK / PC配布物の差し替えで行い、ここでは適用しない。
// - 署名検証が必須。信頼する公開鍵が空（未設定）の間は何も取得せず何も適用しない安全状態。
//   署名が無い・合わないマニフェストも何も適用しない。
// - 各ファイルは SHA-256 とサイズをマニフェストと照合し、中身の形も検証する。
//   1つでも合わなければ全体を中止し、既存データには触らない。
// - 適用先は端末内の暗号化ストア（SecureStore）だけ。平文ファイルは書かない。
//   ユーザーの設定・既読・フィルター編集には触らない（managed:* の別枠に入れる）。
// - 取得は GET のみ。認証情報・個人情報は送らない（credentials: 'omit'）。
// - ダウングレード・削除はしない。
//
// マニフェスト形式は site 版 updater.py と共通（school-hub-manifest/v1）。
import { normalizeBlock } from './core/filters.js';
import { SOURCES } from './core/hub.js';
import { UPDATE_PUBLIC_KEYS, BUNDLED_VERSIONS } from './update-keys.js';

export const MANIFEST_FORMAT = 'school-hub-manifest/v1';
export const PRESETS_FORMAT = 'school-hub-presets/v1';
export const RULES_FORMAT = 'school-hub-rules/v1';
export const DATA_COMPONENTS = ['presets', 'rules'];
const DATA_PATHS = { presets: 'site/managed/presets.json', rules: 'site/managed/rules.json' };
const MAX_MANIFEST = 256 * 1024;
const MAX_FILE = 8 * 1024 * 1024;

export class UpdateError extends Error {}

export function parseVersion(v) {
  const out = String(v ?? '0').split('.').map(p => {
    const m = /^\d+/.exec(p);
    return m ? parseInt(m[0], 10) : 0;
  });
  while (out.length > 1 && out[out.length - 1] === 0) out.pop();
  return out;
}
export function versionGt(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

const hexToBytes = (s) => new Uint8Array(s.match(/../g).map(h => parseInt(h, 16)));
const bytesToHex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export function trustedKeys(keys = UPDATE_PUBLIC_KEYS) {
  const out = [];
  for (const k of keys ?? []) {
    if (typeof k === 'string' && /^[0-9a-fA-F]{64}$/.test(k)) out.push(hexToBytes(k.toLowerCase()));
  }
  return out;
}

export function decodeSig(raw) {
  const t = new TextDecoder().decode(raw).trim();
  if (/^[0-9a-fA-F]{128}$/.test(t)) return hexToBytes(t.toLowerCase());
  try {
    const b = Uint8Array.from(atob(t), c => c.charCodeAt(0));
    return b.length === 64 ? b : null;
  } catch { return null; }
}

// Ed25519 検証（WebCrypto）。対応していない環境では false（=適用しない側に倒す）。
export async function verifyEd25519(publicKeyBytes, message, signature) {
  try {
    const key = await crypto.subtle.importKey('raw', publicKeyBytes, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, signature, message);
  } catch { return false; }
}

export function allowedUrl(url, baseScheme = null) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const ok = u.protocol === 'https:'
    || (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname));
  return ok && (!baseScheme || u.protocol === baseScheme);
}

// 既定フェッチャ: GET のみ、認証情報なし、サイズ上限つき。
export async function defaultFetch(url, limit) {
  if (!allowedUrl(url)) throw new UpdateError(`この URL からは取得しません: ${url}`);
  const r = await fetch(url, { method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (r.status === 404) { const e = new Error(url); e.code = 'not_found'; throw e; }
  if (!r.ok) throw new UpdateError(`取得に失敗しました（HTTP ${r.status}）`);
  // 申告サイズが上限超えなら本文を読まずに止める（巨大応答でメモリを使い切らない）
  const declared = Number(r.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new UpdateError('大きすぎます');
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > limit) throw new UpdateError('大きすぎます');
  return buf;
}

// ---------- 中身の検証（updater.py の validate_* と同等） ----------
export function validatePresets(obj) {
  if (!obj || obj.format !== PRESETS_FORMAT || !Array.isArray(obj.presets)) {
    throw new UpdateError(`プリセットの形式が違います（format: ${PRESETS_FORMAT}）`);
  }
  const keys = new Set();
  for (const p of obj.presets.slice(0, 200)) {
    if (!p || !/^[a-z0-9_]{1,40}$/.test(String(p.key ?? ''))) throw new UpdateError('プリセットの key が不正です');
    if (keys.has(p.key)) throw new UpdateError(`プリセットの key が重複しています: ${p.key}`);
    keys.add(p.key);
    try {
      normalizeBlock({ name: p.name, match: p.match ?? {}, action: p.action ?? {} });
    } catch (e) { throw new UpdateError(`プリセット ${p.key}: ${e.message}`); }
  }
  return true;
}

export function validateRules(obj) {
  if (!obj || obj.format !== RULES_FORMAT) {
    throw new UpdateError(`判定ルールの形式が違います（format: ${RULES_FORMAT}）`);
  }
  for (const r of obj.keyword_rules ?? []) {
    if (!r || !String(r.keyword ?? '').trim() || String(r.keyword).length > 50) {
      throw new UpdateError('判定ルールのキーワードが不正です');
    }
    if (!Number.isInteger(r.weight) || r.weight < -50 || r.weight > 50) {
      throw new UpdateError('判定ルールの重みは -50〜50 の整数です');
    }
    if ((r.sources ?? []).some(s => !SOURCES.includes(s))) {
      throw new UpdateError('判定ルールの sources が不正です');
    }
  }
  return true;
}

export function validateManifest(m) {
  if (!m || m.format !== MANIFEST_FORMAT || !m.components || typeof m.components !== 'object') {
    throw new UpdateError(`マニフェストの形式が違います（format: ${MANIFEST_FORMAT}）`);
  }
  for (const [name, comp] of Object.entries(m.components)) {
    if (![...DATA_COMPONENTS, 'app'].includes(name)) throw new UpdateError(`未知のコンポーネントです: ${name}`);
    if (!comp || !Array.isArray(comp.files) || !comp.version) {
      throw new UpdateError(`コンポーネント ${name} の形が正しくありません`);
    }
    for (const f of comp.files) {
      if (!f || !/^[0-9a-f]{64}$/.test(String(f.sha256 ?? ''))) throw new UpdateError(`ファイルのハッシュが不正です（${name}）`);
      if (!Number.isInteger(f.size) || f.size < 0 || f.size > MAX_FILE) throw new UpdateError('ファイルのサイズが不正です');
      if (DATA_COMPONENTS.includes(name) && f.path !== DATA_PATHS[name]) {
        throw new UpdateError(`${name} が置き換えられるのは ${DATA_PATHS[name]} だけです`);
      }
    }
    if (DATA_COMPONENTS.includes(name) && comp.files.length !== 1) {
      throw new UpdateError(`${name} のファイルは1つだけです`);
    }
  }
  return true;
}

// ---------- 本体 ----------
// store: SecureStore（get/set）。fetcher / verifier は注入式（テスト・実機差し替え用）。
export class AppUpdater {
  constructor({ store, manifestUrl = '', publicKeys = UPDATE_PUBLIC_KEYS,
                fetcher = defaultFetch, verifier = verifyEd25519, now = () => new Date().toISOString() }) {
    this.store = store;
    this.manifestUrl = manifestUrl;
    this.keys = trustedKeys(publicKeys);
    this.fetch = fetcher;
    this.verify = verifier;
    this.now = now;
  }

  // 同梱版と適用済み版の新しい方。アプリ本体の更新で同梱データが新しくなった後に、
  // 古い適用済み版の番号が勝って「最新」と誤判定する（実質ダウングレード）のを防ぐ。
  async versions() {
    const saved = (await this.store.get('managed:versions')) ?? {};
    const out = { ...BUNDLED_VERSIONS };
    for (const [k, v] of Object.entries(saved)) {
      if (!DATA_COMPONENTS.includes(k)) continue;
      if (out[k] === undefined || versionGt(v, out[k])) out[k] = String(v);
    }
    return out;
  }

  // 適用済みデータが同梱版より古ければ使わない（null = 同梱版を使う）。
  async #managedIfCurrent(name) {
    const saved = (await this.store.get('managed:versions')) ?? {};
    if (saved[name] === undefined || versionGt(BUNDLED_VERSIONS[name], saved[name])) return null;
    return this.store.get(`managed:${name}`);
  }

  async status() {
    const st = (await this.store.get('update:state')) ?? {};
    return {
      configured: !!this.manifestUrl,
      signing: this.keys.length > 0,
      versions: await this.versions(),
      lastCheck: st.lastCheck ?? null,
      lastResult: st.lastResult ?? (!this.manifestUrl ? 'not_configured'
        : this.keys.length === 0 ? 'no_trusted_keys' : 'never'),
      lastError: st.lastError ?? null,
      lastApplied: st.lastApplied ?? null,
    };
  }

  async #saveState(patch) {
    const st = { ...((await this.store.get('update:state')) ?? {}), ...patch };
    await this.store.set('update:state', st);
    return st;
  }

  // 確認〜適用。例外は投げず結果を返す。何か合わなければ何も適用しない。
  async check({ apply = true } = {}) {
    if (!this.manifestUrl) return { result: 'not_configured', applied: {}, skipped: {} };
    if (this.keys.length === 0) {
      // 鍵が空 = 安全状態。取得も適用もしない。
      await this.#saveState({ lastCheck: this.now(), lastResult: 'no_trusted_keys', lastError: null });
      return { result: 'no_trusted_keys', applied: {}, skipped: {} };
    }
    try {
      const raw = await this.fetch(this.manifestUrl, MAX_MANIFEST);
      if (!(raw instanceof Uint8Array) || raw.length > MAX_MANIFEST) throw new UpdateError('マニフェストが大きすぎます');

      // 署名必須: 無い・合わない場合は全体を中止。署名の確認より前には中身を解釈しない。
      let sig = null;
      try { sig = decodeSig(await this.fetch(this.manifestUrl + '.sig', 4096)); }
      catch (e) { if (e.code !== 'not_found') throw e; }
      if (!sig) throw new UpdateError('マニフェストの署名がありません（何も適用しません）');
      let signed = false;
      for (const k of this.keys) { if (await this.verify(k, raw, sig)) { signed = true; break; } }
      if (!signed) throw new UpdateError('マニフェストの署名が一致しません（改ざんの可能性があるため何も適用しません）');

      let manifest;
      try { manifest = JSON.parse(new TextDecoder().decode(raw)); }
      catch { throw new UpdateError('マニフェストが JSON として読めません'); }
      validateManifest(manifest);

      const cur = await this.versions();
      const todo = {}, skipped = {};
      for (const [name, comp] of Object.entries(manifest.components)) {
        if (name === 'app') { skipped.app = 'アプリ本体は配布物の差し替えで更新します'; continue; }
        if (versionGt(comp.version, cur[name])) todo[name] = String(comp.version);
      }
      if (!Object.keys(todo).length) {
        await this.#saveState({ lastCheck: this.now(), lastResult: 'up_to_date', lastError: null });
        return { result: 'up_to_date', applied: {}, skipped };
      }
      if (!apply) {
        await this.#saveState({ lastCheck: this.now(), lastResult: 'available', lastError: null });
        return { result: 'available', available: todo, applied: {}, skipped };
      }

      // ステージング: 全部取得・検証できてから書き込む。
      const baseScheme = new URL(this.manifestUrl).protocol;
      const staged = {};
      for (const name of Object.keys(todo)) {
        const f = manifest.components[name].files[0];
        const url = new URL(f.url ?? f.path, this.manifestUrl).href;
        if (!allowedUrl(url, baseScheme)) throw new UpdateError('ファイルの取得元が許可されていません');
        const data = await this.fetch(url, MAX_FILE);
        const digest = bytesToHex(await crypto.subtle.digest('SHA-256', data));
        if (data.length !== f.size || digest !== f.sha256) {
          throw new UpdateError(`ハッシュが一致しません: ${f.path}（何も適用しません）`);
        }
        let obj;
        try { obj = JSON.parse(new TextDecoder().decode(data)); }
        catch { throw new UpdateError(`${f.path} が JSON として読めません`); }
        (name === 'presets' ? validatePresets : validateRules)(obj);
        staged[name] = obj;
      }

      // 適用: 失敗したら元の値に戻す（部分適用を残さない）。
      const prev = {};
      for (const name of Object.keys(staged)) prev[name] = await this.store.get(`managed:${name}`);
      const prevVersions = await this.store.get('managed:versions');
      try {
        for (const [name, obj] of Object.entries(staged)) await this.store.set(`managed:${name}`, obj);
        await this.store.set('managed:versions', { ...cur, ...todo });
      } catch (e) {
        for (const name of Object.keys(staged)) {
          if (prev[name] == null) await this.store.set(`managed:${name}`, null);
          else await this.store.set(`managed:${name}`, prev[name]);
        }
        await this.store.set('managed:versions', prevVersions ?? null);
        throw e;
      }
      await this.#saveState({
        lastCheck: this.now(), lastResult: 'applied', lastError: null,
        lastApplied: { at: this.now(), components: todo },
      });
      return { result: 'applied', applied: todo, skipped };
    } catch (e) {
      const msg = e.code === 'not_found' ? 'マニフェストが見つかりません' : String(e.message ?? e);
      await this.#saveState({ lastCheck: this.now(), lastResult: 'error', lastError: msg });
      return { result: 'error', error: msg, applied: {}, skipped: {} };
    }
  }

  // 適用済みデータの読み出し（無ければ null = 同梱版を使う）。
  async managedPresets() { return this.#managedIfCurrent('presets'); }
  async managedRules() { return this.#managedIfCurrent('rules'); }
}
