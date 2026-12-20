import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import {
  LEARNED_RULES_END,
  LEARNED_RULES_START,
  SAMPLES_END,
  SAMPLES_START,
  buildLiveRsiGuardrail,
  computeEditMetrics,
  curateUserSamples,
  effectiveCharLen,
  evaluateRulebookHealth,
  getRsiStatus,
  parseManagedBlocks,
  patchRulebookContent,
  rollbackRsiRulebook,
  runRsiEvolutionCycle,
  scoreRepliesBatch,
} from '../lib/reply_rsi.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const REAL_RULEBOOK_PATH = path.join(ROOT, 'rules', 'reply_humanizer_zh.md');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrc-rsi-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function backupFile(t, filePath) {
  const existed = fs.existsSync(filePath);
  const content = existed ? fs.readFileSync(filePath) : null;
  t.after(() => {
    if (existed) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content);
    } else if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  });
}

function backupDir(t, dirPath) {
  const existed = fs.existsSync(dirPath);
  const existingFiles = existed ? new Set(fs.readdirSync(dirPath)) : null;
  t.after(() => {
    if (!existed) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } else if (fs.existsSync(dirPath)) {
      for (const f of fs.readdirSync(dirPath)) {
        if (!existingFiles.has(f)) {
          fs.rmSync(path.join(dirPath, f), { recursive: true, force: true });
        }
      }
    }
  });
}

async function startTempServer(t) {
  const port = await getFreePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SKIP_AGY_PREWARM: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  t.after(async () => {
    if (!child.killed) {
      child.kill('SIGTERM');
      await delay(150);
      if (!child.killed) child.kill('SIGKILL');
    }
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/reply-copilot/rsi/status`);
      if (res.ok) return { baseUrl, port, child };
    } catch {}
    await delay(100);
  }
  throw new Error(`Temp server failed to start: ${stderr}`);
}

function seedSampleHistory(historyPath) {
  const items = [
    { replyText: '终于跑通了，今晚必须加鸡腿 😂', angleTitle: '懂圈内梗一刀见血吐槽', tweetUrl: 'https://x.com/a/status/1', createdAt: '2026-12-20T07:00:00Z' },
    { replyText: 'A 盘和 B 盘是当年插软盘的，问出这问题说明你年轻 😂', angleTitle: '懂圈内梗一刀见血吐槽', tweetUrl: 'https://x.com/a/status/2', createdAt: '2026-12-20T06:50:00Z' },
    { replyText: '这价格还要啥自行车，换我天天吃', angleTitle: '极简站队 / 务实大实话', tweetUrl: 'https://x.com/a/status/3', createdAt: '2026-12-20T06:40:00Z' },
    { replyText: '能稳定干活就已经赢了一大半了，天天折腾配置哪有心思写代码 😂', angleTitle: '短平快共鸣补刀', tweetUrl: 'https://x.com/a/status/4', createdAt: '2026-12-20T06:30:00Z' },
    { replyText: '比动不动二十刀一个月的订阅便宜多了，真常用就不算亏', angleTitle: '极简站队 / 务实大实话', tweetUrl: 'https://x.com/a/status/5', createdAt: '2026-12-20T06:20:00Z' },
    { replyText: '信息差早就没那么好赚了，早上刚出晚上全平台同款文案', angleTitle: '换个具体维度补充', tweetUrl: 'https://x.com/a/status/6', createdAt: '2026-12-20T06:10:00Z' },
    { replyText: '直接睡到下午三点，早饭午饭都省了，纯纯降本增效 😂', angleTitle: '懂圈内梗一刀见血吐槽', tweetUrl: 'https://x.com/a/status/7', createdAt: '2026-12-20T06:00:00Z' },
    { replyText: 'Neon for the brain, Helium for the speed. Rip to the rate limits though 😂', angleTitle: '懂圈内梗一刀见血吐槽', tweetUrl: 'https://x.com/a/status/8', createdAt: '2026-12-20T05:50:00Z' },
  ];
  fs.mkdirSync(path.dirname(historyPath), { recursive: true });
  fs.writeFileSync(historyPath, JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 2));
}

test('scoreRepliesBatch rewards clean diverse replies and flags AI smells & 😂 drift', () => {
  const cleanBatch = [
    { text: 'OpenAI 先发期货，Google 刚用顺手就停服，Claude 干一半讲安全伦理' },
    { text: '押 Google，硬件供应链稳，别冲首发就行' },
    { text: '半夜让它热牛奶，它先算完微波炉辐射风险劝我喝凉白开' },
    { text: '断了 Pro 订阅会不会直接罢工？' },
  ];
  const cleanScore = scoreRepliesBatch(cleanBatch, ['纯文字样本1', '纯文字样本2'], {
    tweetText: '假如 ai 御三家都出了人形机器人，你觉得谁的是最好的？',
  });
  assert.ok(cleanScore.totalScore >= 92);
  assert.equal(cleanScore.issues.length, 0);

  const smellyBatch = [
    { text: '说实话，这很有意思——各有千秋，关键看场景（哈哈我瞎说的）😂' },
    { text: '干货满满！不是能力不行而是生态未闭环；值得学习（纯个人看法）😂' },
    { text: '写得真好 666！作为一个资深开发者，今天教你一招 https://example.com 😂' },
    { text: '不得不说，本质上这是底层逻辑的降维打击，听我一句劝' },
  ];
  const smellyScore = scoreRepliesBatch(smellyBatch, ['a 😂', 'b 😂', 'c 😂', 'd 😂', 'e'], {
    tweetText: '假如 ai 御三家都出了人形机器人？',
  });
  assert.ok(smellyScore.totalScore < 30);
  assert.ok(smellyScore.issues.some((i) => i.includes('破折号')));
  assert.ok(smellyScore.issues.some((i) => i.includes('😂')));
});

test('scoreRepliesBatch catches secondary AI clichés & uniform length while scoring English fairly', () => {
  const secBatch = [
    { text: '断线不回退本地太关键了，不然写一半 Claude 分分钟给你表演一个原地封号' },
    { text: '300tok/s 加上额度几乎不动，当日常主力跑杂活确实香，高阶额度留着啃硬骨头' },
    { text: '好在终于戒掉了祖传的蓝紫黑渐变，眼睛总算保住了，用起来确实省心' },
    { text: '好奇问下，你平时给它配 Review 的时候一般是用 Neon 兜底还是跨厂直接上 Claude？' },
  ];
  const secRes = scoreRepliesBatch(secBatch, [], { tweetText: '测试 Gemini Helium 体验' });
  assert.ok(secRes.totalScore < 65, `expected < 65, got ${secRes.totalScore}`);
  assert.ok(secRes.issues.some((i) => i.includes('二次 AI')));
  assert.ok(secRes.issues.some((i) => i.includes('采访式二选一')));
  assert.ok(secRes.issues.some((i) => i.includes('极短秒回')));

  const enBatch = [
    { text: '45 seconds in a single run without the character melting into a new person is wild for a preview model.' },
    { text: 'The villain design reads really clean, especially when the lighting shifts across fast camera cuts.' },
    { text: "Pushing a preview build straight into a real show pipeline saves so much time if retries don't wreck credits." },
    { text: 'Was that 45s clip one raw pass or stitched together?' },
  ];
  assert.ok(effectiveCharLen(enBatch[2].text) < 60);
  const enRes = scoreRepliesBatch(enBatch, [], { tweetText: 'Kling 4.5 anime test 45s gen', contentKind: 'thread' });
  assert.equal(enRes.totalScore, 100, `unexpected issues: ${enRes.issues.join('; ')}`);
});

test('computeEditMetrics & patchRulebookContent preserve core rules byte-for-byte', () => {
  assert.deepEqual(computeEditMetrics('这价格还要啥自行车', '这价格还要啥自行车'), {
    wasEdited: false,
    editDistanceRatio: 0,
  });
  const edited = computeEditMetrics('今天天气真不错 😂', '今天天气真不错');
  assert.equal(edited.wasEdited, true);
  assert.ok(edited.editDistanceRatio > 0);

  const original = fs.readFileSync(REAL_RULEBOOK_PATH, 'utf8');
  const patched = patchRulebookContent(original, {
    learnedRules: ['严控 😂 复读，每批最多 1 条带表情'],
    curatedSamples: ['这价格还要啥自行车，换我天天吃'],
  });
  assert.equal(
    patched.slice(0, patched.indexOf(LEARNED_RULES_START)),
    original.slice(0, original.indexOf(LEARNED_RULES_START))
  );
  assert.ok(patched.includes(LEARNED_RULES_START) && patched.includes(LEARNED_RULES_END));
  assert.ok(patched.includes(SAMPLES_START) && patched.includes(SAMPLES_END));
  const parsed = parseManagedBlocks(patched);
  assert.equal(evaluateRulebookHealth(patched, parsed.learnedRules, parsed.curatedSamples).passed, true);
});

test('curateUserSamples caps 😂 at <= 2 and RSI promote/reject/rollback ratchet works cleanly', async (t) => {
  const dir = makeTempDir(t);
  const rulebookPath = path.join(dir, 'reply_humanizer_zh.md');
  const repliesDir = path.join(dir, 'replies');
  const originalRulebook = fs.readFileSync(REAL_RULEBOOK_PATH, 'utf8');
  fs.writeFileSync(rulebookPath, originalRulebook, 'utf8');
  seedSampleHistory(path.join(repliesDir, 'history.json'));

  const curated = curateUserSamples(
    [
      { text: '一 😂' + '哈哈哈哈哈哈' },
      { text: '二 😂' + '呵呵呵呵呵呵' },
      { text: '三 😂' + '嘿嘿嘿嘿嘿嘿' },
      { text: '纯文字高赞回复，短平快不废话', upvoted: true, wasEdited: true },
    ],
    [],
    7
  );
  assert.ok(curated.filter((s) => s.includes('😂')).length <= 2);

  const opts = { rulebookPath, repliesDir };
  const before = getRsiStatus(opts);
  assert.equal(before.stats.emojiRepeatRate, 63);
  assert.ok(buildLiveRsiGuardrail(opts).includes('😂'));

  const evo = await runRsiEvolutionCycle({ engine: 'builtin', liveEval: false, ...opts });
  assert.equal(evo.run.status, 'promoted');
  assert.equal(evo.rsi.version, 1);
  assert.equal(evo.rsi.canRollback, true);

  const rb = rollbackRsiRulebook(opts);
  assert.equal(rb.restoredVersion, 0);
  assert.equal(fs.readFileSync(rulebookPath, 'utf8'), originalRulebook);

  // Ratchet reject on regressed live candidate
  const goodJson = JSON.stringify({
    hookAnalysis: '直球短问帖，自带厂牌梗空间。',
    replies: [
      { id: 'opt_1', angleTitle: '懂梗吐槽', angleTag: '吸赞', text: 'OpenAI 先发期货，Google 刚用顺手直接停服' },
      { id: 'opt_2', angleTitle: '站队', angleTag: '短平快', text: '押 Google，硬件稳但别冲首发' },
      { id: 'opt_3', angleTitle: '小画面', angleTag: '转发', text: '让 Claude 去热牛奶，它先给我算半小时辐射风险' },
      { id: 'opt_4', angleTitle: '反问', angleTag: '二楼', text: '断了 Pro 订阅会不会原地关机？' },
    ],
  });
  const badJson = JSON.stringify({
    hookAnalysis: '这是一段用来测试棘轮门禁拦截回归场景的拆解说明。',
    replies: [
      { id: 'opt_1', angleTitle: '角度1', angleTag: '标签', text: '说实话——各有千秋；干货满满 666 😂' },
      { id: 'opt_2', angleTitle: '角度2', angleTag: '标签', text: '不是不行而是闭环不够；本质上降维打击 😂' },
      { id: 'opt_3', angleTitle: '角度3', angleTag: '标签', text: '写得真好 https://x.com 😂' },
      { id: 'opt_4', angleTitle: '角度4', angleTag: '标签', text: '不得不说，家人们谁懂啊，yyds 😂' },
    ],
  });
  const rej = await runRsiEvolutionCycle({
    engine: 'agy-helium',
    liveEval: true,
    rulebookPath,
    repliesDir,
    getBinaries: () => ({ agy: '/bin/agy', claude: '', codex: '' }),
    loadAiConfig: () => ({ baseUrl: '', model: '', apiKey: '' }),
    callLlmEngine: async (_eng, sys) => {
      if (sys.includes('元规则提炼师')) {
        return JSON.stringify({
          rules: [
            '严控 😂 复读，每批最多 1 条带表情，优先纯文字冷幽默收尾',
            '常规短帖控制在 15–45 字内，说完立刻收口不补解释句',
            '4 条候选开头词与语气必须拉开差异，避免前两条撞车',
          ],
        });
      }
      return sys.includes('严控 😂 复读') ? badJson : goodJson;
    },
  });
  assert.equal(rej.run.status, 'rejected');
  assert.equal(fs.readFileSync(rulebookPath, 'utf8'), originalRulebook);
});

test('HTTP integration: all 4 /api/reply-copilot/rsi/* routes on standalone server', async (t) => {
  backupFile(t, REAL_RULEBOOK_PATH);
  backupFile(t, path.join(ROOT, 'data', 'replies', 'telemetry.jsonl'));
  backupFile(t, path.join(ROOT, 'data', 'replies', 'rsi_state.json'));
  backupDir(t, path.join(ROOT, 'data', 'replies', 'rsi_snapshots'));

  const { baseUrl } = await startTempServer(t);
  const extOrigin = 'chrome-extension://abcdefghijklmnop';

  const stRes = await fetch(`${baseUrl}/api/reply-copilot/rsi/status`, { headers: { Origin: extOrigin } });
  assert.equal(stRes.status, 200);
  assert.equal(stRes.headers.get('access-control-allow-private-network'), 'true');
  assert.equal((await stRes.json()).ok, true);

  const fbRes = await fetch(`${baseUrl}/api/reply-copilot/rsi/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({
      sessionId: 'sess_1',
      replyId: 'opt_1',
      action: 'copy',
      originalText: '这价格还要啥自行车 😂',
      finalText: '这价格还要啥自行车',
    }),
  });
  assert.equal(fbRes.status, 200);
  const fb = await fbRes.json();
  assert.equal(fb.wasEdited, true);

  const evoRes = await fetch(`${baseUrl}/api/reply-copilot/rsi/evolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({ engine: 'builtin', liveEval: false }),
  });
  assert.equal(evoRes.status, 200);
  assert.equal((await evoRes.json()).run.status, 'promoted');

  const rbRes = await fetch(`${baseUrl}/api/reply-copilot/rsi/rollback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({}),
  });
  assert.equal(rbRes.status, 200);
  assert.equal((await rbRes.json()).restoredVersion, 0);
});
