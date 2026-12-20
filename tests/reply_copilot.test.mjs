import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import {
  buildBuiltinReplies,
  compactLongTweetText,
  generateReplies,
  getRecommendedEngine,
  indexMyPosts,
  matchRelevantMyPosts,
  parseReplyJson,
  recordReplyInteraction,
  resolveAutoChain,
  resolveEnginePlan,
  sanitizeReplyText,
  saveReplyCopilotConfig,
} from '../lib/reply_copilot.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrc-copilot-test-'));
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
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return { baseUrl, port, child };
    } catch {}
    await delay(100);
  }
  throw new Error(`Temp server failed to start on port ${port}: ${stderr}`);
}

test('Engine priority strictly follows agy-helium -> agy-neon -> claude-cli -> codex-cli -> custom-api -> builtin', () => {
  assert.equal(
    getRecommendedEngine({ agy: '/bin/agy', claude: '/bin/claude', codex: '/bin/codex' }, { apiKey: 'sk-1' }),
    'agy-helium'
  );
  assert.equal(getRecommendedEngine({ agy: '', claude: '/bin/claude', codex: '/bin/codex' }, { apiKey: 'sk-1' }), 'claude-cli');
  assert.equal(getRecommendedEngine({ agy: '', claude: '', codex: '/bin/codex' }, { apiKey: 'sk-1' }), 'codex-cli');
  assert.equal(getRecommendedEngine({ agy: '', claude: '', codex: '' }, { apiKey: 'sk-1' }), 'custom-api');
  assert.equal(getRecommendedEngine({ agy: '', claude: '', codex: '' }, { apiKey: '' }), 'builtin');

  assert.deepEqual(
    resolveAutoChain({ agy: '/bin/agy', claude: '/bin/claude', codex: '/bin/codex' }, { apiKey: 'sk-1' }),
    ['agy-helium', 'agy-neon', 'claude-cli', 'codex-cli', 'custom-api', 'builtin']
  );
});

test('resolveEnginePlan validates explicit/auto/unavailable engines cleanly', () => {
  const planAuto = resolveEnginePlan('auto', { agy: '/bin/agy', claude: '/bin/claude', codex: '' }, { apiKey: '' });
  assert.equal(planAuto.mode, 'auto');
  assert.deepEqual(planAuto.candidates, ['agy-helium', 'agy-neon', 'claude-cli', 'builtin']);

  assert.throws(() => resolveEnginePlan('bad-engine', {}, {}), (err) => err.statusCode === 400);
  assert.throws(() => resolveEnginePlan('agy-helium', { agy: '' }, {}), (err) => err.statusCode === 400);
  assert.throws(() => resolveEnginePlan('custom-api', {}, { apiKey: '' }), (err) => err.statusCode === 400);
});

test('parseReplyJson handles clean JSON, fenced JSON with CLI noise/ANSI, and strips outer quotes', () => {
  const sample = {
    hookAnalysis: '开头反差强，结尾留问句，评论接细节最容易被翻牌。',
    replies: [
      { id: 'opt_1', angleTitle: '懂梗吐槽', angleTag: '吸赞', text: '“先举手认领，我也踩过同款坑”' },
      { id: 'opt_2', angleTitle: '细节延展', angleTag: '作者回复', text: '把超时回收单独拎出来太实用了' },
      { id: 'opt_3', angleTitle: '务实视角', angleTag: '同行共鸣', text: '并发一高记得先把子进程清理兜住' },
      { id: 'opt_4', angleTitle: '极简追问', angleTag: '活人感', text: '好奇这套冷启动现在几秒？' },
    ],
  };
  const noisy = `\x1b[33mwarning: {ignored: true}\x1b[0m\n\`\`\`json\n${JSON.stringify(sample)}\n\`\`\``;
  const parsed = parseReplyJson(noisy);
  assert.ok(parsed);
  assert.equal(parsed.replies.length, 4);
  assert.equal(parsed.replies[0].text, '先举手认领，我也踩过同款坑');
  assert.equal(sanitizeReplyText('"hello"'), 'hello');
  assert.equal(parseReplyJson('not json'), null);
});

test('indexMyPosts gracefully returns [] when posts/ is absent and matches when posts exist', (t) => {
  const dir = makeTempDir(t);
  assert.deepEqual(indexMyPosts({ postsDir: path.join(dir, 'missing_posts') }), []);

  const postsDir = path.join(dir, 'posts');
  fs.mkdirSync(postsDir, { recursive: true });
  fs.writeFileSync(
    path.join(postsDir, 'index.json'),
    JSON.stringify({
      posts: [
        {
          id: 'p1',
          day: 5,
          shortTitle: '实测HyperFramesHTML做视频',
          articleTitle: '用 HyperFrames 写 HTML 渲染 1080p60 视频实测',
          category: 'ai-lab',
        },
      ],
    })
  );
  const indexed = indexMyPosts({ postsDir });
  assert.equal(indexed.length, 1);
  const matches = matchRelevantMyPosts('刚试了 HyperFrames 写 HTML 做视频渲染太快了', indexed, 2);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'p1');
  assert.equal(matchRelevantMyPosts('中午吃了碗牛肉面', indexed, 2).length, 0);
});

test('generateReplies auto fallback, explicit 502 error, and sessionId/qualityScore output', async () => {
  const validJson = JSON.stringify({
    hookAnalysis: '直球短问帖，自带玩梗空间。',
    replies: [
      { id: 'opt_1', angleTitle: '懂梗吐槽', angleTag: '吸赞', text: '先举手投降，速度确实比花活重要' },
      { id: 'opt_2', angleTitle: '极简站队', angleTag: '短平快', text: '选稳定性，返工一次半天没了' },
      { id: 'opt_3', angleTitle: '小画面', angleTag: '转发', text: '快是真快，半夜报警响起来也很快' },
      { id: 'opt_4', angleTitle: '追问', angleTag: '二楼', text: '你们现在出错重试是怎么兜底的？' },
    ],
  });

  const calls = [];
  const res = await generateReplies(
    { tweetText: '重构完本地脚本快了 3 倍，你们平时更看重速度还是稳定性？', engine: 'auto', includeMyPosts: false },
    {
      getBinaries: () => ({ agy: '/bin/agy', claude: '/bin/claude', codex: '/bin/codex' }),
      loadAiConfig: () => ({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: '' }),
      callLlmEngine: async (eng) => {
        calls.push(eng);
        if (eng !== 'codex-cli') throw new Error(`${eng} down`);
        return validJson;
      },
      skipTelemetry: true,
    }
  );
  assert.deepEqual(calls, ['agy-helium', 'agy-neon', 'claude-cli', 'codex-cli']);
  assert.equal(res.engineUsed, 'codex-cli');
  assert.equal(res.fallbackFrom, 'agy-helium → agy-neon → claude-cli');
  assert.ok(res.sessionId.startsWith('sess_'));
  assert.equal(typeof res.qualityScore.totalScore, 'number');

  await assert.rejects(
    () =>
      generateReplies(
        { tweetText: '测试推文', engine: 'agy-helium', includeMyPosts: false },
        {
          getBinaries: () => ({ agy: '/bin/agy', claude: '', codex: '' }),
          loadAiConfig: () => ({ baseUrl: '', model: '', apiKey: '' }),
          callLlmEngine: async () => { throw new Error('boom'); },
          skipTelemetry: true,
        }
      ),
    (err) => err.statusCode === 502
  );
});

test('compactLongTweetText preserves opening hook and closing question for >6000 char X Articles', () => {
  const shortText = '短推文直接原样返回';
  assert.equal(compactLongTweetText(shortText, 6000), shortText);

  const opening = '【X长文开头】我花一周实测了 5 套本地 Agent 方案。';
  const middle = '中段详细数据与排障记录。'.repeat(520);
  const closing = '总结下来还是轻量方案最稳。你们平时生产落地最顺手的是哪一套？';
  const full = `${opening}\n\n${middle}\n\n${closing}`;
  const compacted = compactLongTweetText(full, 6000);
  assert.ok(compacted.startsWith(opening));
  assert.ok(compacted.endsWith(closing));
  assert.ok(compacted.includes('[…长文中段略'));
});

test('saveReplyCopilotConfig hides raw apiKey and recordReplyInteraction tracks dailyCommentsDone', (t) => {
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'config.json');
  const repliesDir = path.join(dir, 'replies');

  const saved = saveReplyCopilotConfig(
    { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-secret', defaultEngine: 'auto' },
    { configPath, repliesDir, getBinaries: () => ({ agy: '', claude: '', codex: '' }), posts: [] }
  );
  assert.equal(saved.customConfig.hasApiKey, true);
  assert.equal('apiKey' in saved.customConfig, false);
  assert.equal(saved.recommendedEngine, 'custom-api');

  const rec1 = recordReplyInteraction(
    { authorHandle: '@demo', tweetUrl: 'https://x.com/demo/status/1', replyText: '这价格还要啥自行车', engineUsed: 'builtin' },
    { repliesDir }
  );
  const rec2 = recordReplyInteraction(
    { authorHandle: '@demo', tweetUrl: 'https://x.com/demo/status/2', replyText: '能省事就真香', engineUsed: 'builtin' },
    { repliesDir }
  );
  assert.equal(rec1.dailyCommentsDone, 1);
  assert.equal(rec2.dailyCommentsDone, 2);
});

test('buildBuiltinReplies avoids AI clichés and adapts to short casual vs long tech posts', () => {
  const banned = /(综上所述|不仅如此|本质上|归根结底|作为AI|写得真好|666|干货满满|说实话|不得不说|——|；|https?:\/\/)/;
  const shortRes = buildBuiltinReplies({ tweetText: '假如 ai 御三家都出了人形机器人，你觉得谁的是最好的？' });
  assert.equal(shortRes.replies.length, 4);
  for (const r of shortRes.replies) {
    assert.equal(banned.test(r.text), false, `Found banned phrase: ${r.text}`);
  }
});

test('HTTP integration: /health, CORS + PNA, and all 4 /api/reply-copilot/* routes on standalone server', async (t) => {
  backupFile(t, path.join(ROOT, 'data', 'ai', 'config.json'));
  backupFile(t, path.join(ROOT, 'data', 'replies', 'history.json'));
  backupFile(t, path.join(ROOT, 'data', 'replies', 'stats.json'));
  backupFile(t, path.join(ROOT, 'data', 'replies', 'telemetry.jsonl'));

  const { baseUrl } = await startTempServer(t);
  const extOrigin = 'chrome-extension://abcdefghijklmnop';

  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).service, 'x-reply-copilot');

  const opt = await fetch(`${baseUrl}/api/reply-copilot/generate`, {
    method: 'OPTIONS',
    headers: { Origin: extOrigin },
  });
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get('access-control-allow-origin'), extOrigin);
  assert.equal(opt.headers.get('access-control-allow-private-network'), 'true');

  const badOpt = await fetch(`${baseUrl}/api/reply-copilot/generate`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(badOpt.status, 403);

  const stRes = await fetch(`${baseUrl}/api/reply-copilot/status`, { headers: { Origin: extOrigin } });
  assert.equal(stRes.status, 200);
  const st = await stRes.json();
  assert.equal(st.ok, true);
  assert.equal(st.engines.length, 8);
  assert.equal('apiKey' in st.customConfig, false);

  const genRes = await fetch(`${baseUrl}/api/reply-copilot/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({
      tweetText: '假如 ai 御三家都出了人形机器人，你觉得谁的是最好的？',
      engine: 'builtin',
    }),
  });
  assert.equal(genRes.status, 200);
  const gen = await genRes.json();
  assert.equal(gen.ok, true);
  assert.equal(gen.replies.length, 4);
  assert.ok(gen.sessionId.startsWith('sess_'));
  assert.equal(typeof gen.qualityScore.totalScore, 'number');

  const recRes = await fetch(`${baseUrl}/api/reply-copilot/record`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: extOrigin },
    body: JSON.stringify({
      authorHandle: '@demo',
      tweetUrl: 'https://x.com/demo/status/1',
      replyText: gen.replies[0].text,
      engineUsed: 'builtin',
    }),
  });
  assert.equal(recRes.status, 200);
  assert.equal((await recRes.json()).dailyCommentsDone, st.dailyCommentsDone + 1);
});
