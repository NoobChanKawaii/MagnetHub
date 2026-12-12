// MagnetHub ミニゲーム「マグネットキャッチ」週次ランキングの検証サーバー雛形（Cloudflare Workers 無料枠向け・未デプロイ）。
// - 受け取るのはリプレイ証明（盤面のシード・操作の記録・スコア・ハッシュ・表示名・端末ランダムID）だけ。
// - 決定論ロジックはアプリと同じ game-core.js（純粋関数）を使い、再シミュレーションでスコアが一致した記録だけ登録する。
// - 端末ランダムIDごとに週の最良1件。ランク戦の回数番号（1〜3）は端末・週ごとに1回ずつしか受け付けない。
// - レート制限: 送信元IPのハッシュごとに1時間10回（IPそのものは保存しない。KVのキーは1時間で消える）。
// - 正直な限界: 端末IDは作り直せるので、複数IDによる回数の水増しやボットは完全には防げない。要審査の印は返すだけ。
import "./game-core.js";

const C = globalThis.MHGameCore;
const MAX_BODY = 300000, RATE_PER_HOUR = 10, BOARD_SIZE = 200;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...extra } });

async function rateLimited(env, req, now) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const key = "rl:" + C.sha256hex("mh|" + ip).slice(0, 24) + ":" + Math.floor(now / 3600000);
  const n = Number((await env.BOARD.get(key)) || 0);
  if (n >= RATE_PER_HOUR) return true;
  await env.BOARD.put(key, String(n + 1), { expirationTtl: 3700 });
  return false;
}

export async function handle(req, env, now = Date.now()) {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = url.pathname.replace(/\/+$/, "");
  const week = C.weekOf(now);

  if (req.method === "GET" && path.endsWith("/board")) {
    const w = url.searchParams.get("week") || week;
    if (!C.isWeek(w)) return json({ error: "bad week" }, 400);
    const rows = JSON.parse((await env.BOARD.get("board:" + w)) || "[]");
    return json({ week: w, rows: rows.map((r) => ({ name: r.name, score: r.score, review: !!r.review })) }, 200, { "Cache-Control": "public, max-age=30" });
  }

  if (req.method === "POST" && path.endsWith("/submit")) {
    const len = Number(req.headers.get("Content-Length") || 0);
    if (len > MAX_BODY) return json({ accepted: false, reason: "too-large" }, 413);
    const text = await req.text();
    if (text.length > MAX_BODY) return json({ accepted: false, reason: "too-large" }, 413);
    if (await rateLimited(env, req, now)) return json({ accepted: false, reason: "rate-limited" }, 429);
    let proof;
    try { proof = JSON.parse(text).proof; } catch (e) { return json({ accepted: false, reason: "bad-json" }, 400); }
    if (!proof || proof.mode !== "ranked") return json({ accepted: false, reason: "not-ranked" }, 422);
    const v = C.verifyProof(proof, { week }); // 今週の盤面・ハッシュ一致・再シミュレーション一致
    if (!v.ok) return json({ accepted: false, reason: v.reasons.join(",") }, 422);

    const devKey = "dev:" + week + ":" + proof.device;
    const dev = JSON.parse((await env.BOARD.get(devKey)) || '{"attempts":[],"best":-1}');
    if (dev.attempts.includes(proof.attempt) || dev.attempts.length >= C.RANKED_PER_WEEK) return json({ accepted: false, reason: "attempt-used" }, 409);
    dev.attempts.push(proof.attempt);
    const improved = proof.score > dev.best;
    if (improved) dev.best = proof.score;
    await env.BOARD.put(devKey, JSON.stringify(dev), { expirationTtl: 60 * 86400 });

    if (improved) {
      // 端末IDごとに週の最良1件。表示に使うのは表示名・スコア・要審査の印だけ（端末IDは返さない）
      const boardKey = "board:" + week;
      const rows = JSON.parse((await env.BOARD.get(boardKey)) || "[]").filter((r) => r.device !== proof.device);
      rows.push({ device: proof.device, name: C.cleanName(proof.name), score: proof.score, review: v.flags.length > 0, at: now });
      rows.sort((a, b) => b.score - a.score || a.at - b.at);
      await env.BOARD.put(boardKey, JSON.stringify(rows.slice(0, BOARD_SIZE)), { expirationTtl: 60 * 86400 });
    }
    return json({ accepted: true, improved, score: v.score, review: v.flags });
  }
  return json({ error: "not found" }, 404);
}

export default { fetch: (req, env) => handle(req, env) };
