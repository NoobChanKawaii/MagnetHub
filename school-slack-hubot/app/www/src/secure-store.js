// 端末内暗号化ストア: AES-256-GCM。鍵はOS安全領域（Keychain/Keystore/DPAPI）から注入される想定。
// 平文は保存しない。完全削除はデータと鍵の両方を消す。
//
// v2 形式: レコード名を AAD（追加認証データ）に入れる。保存領域を書き換えられる攻撃者が
// 別の名前の暗号文（例: 'settings' と 'items'）を入れ替えても復号に失敗する。v1（AADなし）は読み取りのみ対応。
const enc = new TextEncoder(), dec = new TextDecoder();
// Node の Buffer は Android WebView（Capacitor）や PC の WebView に無いので、btoa/atob で実装する。
function b64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  let bin;
  try { bin = atob(String(s)); } catch { throw new SecureStoreError('base64 が不正です'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const FORMAT = 2;

export class SecureStoreError extends Error {}

export async function generateDataKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}
export async function exportKeyRaw(key) { return b64(await crypto.subtle.exportKey('raw', key)); }
export async function importKeyRaw(s) {
  const raw = unb64(s);
  if (raw.length !== 32) throw new SecureStoreError('鍵の長さが不正です（AES-256 は 32 バイト）');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function checkName(name) {
  if (typeof name !== 'string' || !name || name.length > 200) throw new SecureStoreError('レコード名が不正です');
}

export class SecureStore {
  // storage: {get(k), set(k,v), delete(k), keys()} — 実機では暗号化ファイル/DB、試作ではMap
  // keyProvider: {load(): Promise<CryptoKey|null>, save(key), destroy()} — 実機ではOS安全領域
  constructor(storage, keyProvider) { this.storage = storage; this.keyProvider = keyProvider; this.key = null; this.rev = 0; }
  // v40: rev は書き込みのたびに増える版数。画面側の判定結果キャッシュの鍵に使う（書き込み中に読んだ結果を使い回さないよう前後で増やす）
  async init() {
    this.key = await this.keyProvider.load();
    if (!this.key) { this.key = await generateDataKey(); await this.keyProvider.save(this.key); }
    if (this.key.algorithm?.name !== 'AES-GCM' || this.key.algorithm?.length !== 256) {
      this.key = null;
      throw new SecureStoreError('AES-256-GCM の鍵ではありません');
    }
  }
  #requireKey() {
    if (!this.key) throw new SecureStoreError('暗号化ストアが初期化されていません（または完全削除済みです）');
    return this.key;
  }
  async set(name, value) {
    checkName(name);
    const key = this.#requireKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) },
      key, enc.encode(JSON.stringify(value)));
    this.rev++;
    try { await this.storage.set(name, JSON.stringify({ v: FORMAT, iv: b64(iv), ct: b64(ct) })); } finally { this.rev++; }
  }
  async get(name) {
    checkName(name);
    const key = this.#requireKey();
    const raw = await this.storage.get(name);
    if (!raw) return null;
    let rec;
    try { rec = JSON.parse(raw); } catch { throw new SecureStoreError(`保存データが壊れています: ${name}`); }
    if (!rec || typeof rec.iv !== 'string' || typeof rec.ct !== 'string' || ![1, 2].includes(rec.v)) {
      throw new SecureStoreError(`保存データの形式が不正です: ${name}`);
    }
    const params = { name: 'AES-GCM', iv: unb64(rec.iv) };
    if (rec.v >= 2) params.additionalData = enc.encode(name);
    let pt;
    try { pt = await crypto.subtle.decrypt(params, key, unb64(rec.ct)); }
    catch { throw new SecureStoreError(`復号できません（改ざん・入れ替えの可能性）: ${name}`); }
    return JSON.parse(dec.decode(pt));
  }
  async delete(name) { checkName(name); this.rev++; try { await this.storage.delete(name); } finally { this.rev++; } }
  async wipeAll() { // 完全削除: データと鍵の両方。データ削除が途中で失敗しても鍵は必ず破棄する（暗号学的消去）
    this.key = null; this.rev++;
    let err = null;
    try {
      for (const k of await this.storage.keys()) await this.storage.delete(k);
    } catch (e) { err = e; }
    await this.keyProvider.destroy();
    if (err) throw err;
  }
}
