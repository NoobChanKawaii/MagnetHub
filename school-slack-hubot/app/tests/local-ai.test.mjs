import { test } from 'node:test';
import assert from 'node:assert';
import { localAiJudge, LOCAL_AI_INFO } from '../src/local-ai.js';
test('ローカルAI: 行動系は加点、宣伝系は減点、外部送信なし', () => {
  assert.ok(localAiJudge({ title: 'レポート提出の締切', body: '期限までに必須回答を提出してください' }).adj > 0);
  assert.ok(localAiJudge({ title: 'セール宣伝', body: '割引クーポンキャンペーン' }).adj < 0);
  assert.equal(localAiJudge({ title: 'x' }, { enabled: false }).adj, 0);
  assert.equal(LOCAL_AI_INFO.external, false);
});
