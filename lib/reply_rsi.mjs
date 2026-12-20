#!/usr/bin/env node
/**
 * X Reply Copilot — RSI (Recursive Self-Improvement) Engine (Standalone Open-Source Edition)
 *
 * Closed loop:
 *   1. Telemetry & Edit-Diff capture (data/replies/telemetry.jsonl + history.json)
 *   2. Deterministic 0–100 Quality & Diversity Scorer (AI smell, length rhythm, emoji drift, authenticity)
 *   3. Real-time Anti-Drift Guardrail injected into prompts
 *   4. Bounded Rulebook Evolution (ONLY mutates RSI:LEARNED_RULES & RSI:SAMPLES inside rules/reply_humanizer_zh.md)
 *   5. Benchmark Eval Suite + Ratchet Gate (promote ONLY when candidateScore >= baselineScore & zero regressions)
 *   6. Versioned Snapshots & 1-Click Rollback (data/replies/rsi_snapshots/ + rsi_state.json)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_CONFIG_PATH,
  callLlmEngine,
  extractJsonBlock,
  getBinaries,
  loadAiConfig,
} from './llm_engines.mjs';
import { shutdownAgyWarm } from './agy_warm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_RULEBOOK_PATH = path.join(ROOT, 'rules', 'reply_humanizer_zh.md');
const DEFAULT_REPLIES_DIR = path.join(ROOT, 'data', 'replies');

export const LEARNED_RULES_START = '<!-- RSI:LEARNED_RULES_START -->';
export const LEARNED_RULES_END = '<!-- RSI:LEARNED_RULES_END -->';
export const SAMPLES_START = '<!-- RSI:SAMPLES_START -->';
export const SAMPLES_END = '<!-- RSI:SAMPLES_END -->';

export const VALID_FEEDBACK_ACTIONS = Object.freeze([
  'copy',
  'insert',
  'record',
  'upvote',
  'downvote',
  'regenerate',
]);

export const RSI_BENCHMARK_TWEETS = Object.freeze([
  {
    id: 'bench_meme',
    kind: 'short-meme',
    authorName: 'Leo',
    authorHandle: '@bench_meme',
    tweetText: '假如 ai 御三家都出了人形机器人，你觉得谁的是最好的？',
    contentKind: 'tweet',
  },
  {
    id: 'bench_pricing',
    kind: 'opinion',
    authorName: 'Mia',
    authorHandle: '@bench_pricing',
    tweetText:
      '昨晚把一个副业小工具的定价从 9.9 刀一次性买断改成 4.9 刀月付，结果今天转化率跌了一半，看来小工具用户对订阅制是真的 PTSD 了。你们现在还会为小工具付月费吗？',
    contentKind: 'tweet',
  },
  {
    id: 'bench_mcp',
    kind: 'hands-on',
    authorName: 'Kai',
    authorHandle: '@bench_mcp',
    tweetText:
      '折腾了一下午把 MCP 工具从 18 个删到只剩 4 个高频的，Claude Code 不仅响应快了一倍，乱调工具的毛病也直接消失了。以前总觉得给 Agent 塞越多工具越强，结果上下文全被 tool schema 吃光了。你们现在常驻的 MCP 留了几个？',
    contentKind: 'tweet',
  },
  {
    id: 'bench_growth',
    kind: 'growth',
    authorName: 'Lin',
    authorHandle: '@bench_growth',
    tweetText:
      '做 X 两个月从 0 涨到 3000 粉，复盘下来收藏率最高的全是把踩过的真坑摊开写，那些熬夜追热点的搬运帖发完半小时就没流量了。',
    contentKind: 'tweet',
  },
  {
    id: 'bench_article',
    kind: 'article',
    authorName: 'DevLog',
    authorHandle: '@bench_article',
    contentKind: 'article',
    tweetText:
      '【把公司老视频导出服务全换成 HTML + 无头浏览器渲染的 14 天复盘】\n\n上个月我们老的 FFmpeg 滤镜链脚本终于没人敢改了，每次运营改个片尾字号都要排半天期。后来我们花了两周把模板全迁到了单文件 HTML + CSS 动画，再起无头浏览器按帧截图拼 MP4。\n\n几个真实数字：单条 1080p60 渲染耗时从 4 分 10 秒压到了 18 秒，容器峰值内存从 2.4GB 降到了 900MB，前端改样式 5 分钟就能上线。\n\n踩得最疼的两个坑：一是 CI 里 Node 版本和本机差了两个小版本导致字体回退乱码；二是没限并发直接把 8 核机器打满 OOM。现在加了队列限流和渲染前字号校验，连续跑了一周零报错。\n\n你们最近在生产环境落地最爽、或者踩坑最惨的一个开源工具是什么？',
  },
]);

const BANNED_TRANSITIONS_RE =
  /(?:不过|而且|此外|与此同时|说实话|认真说|不得不说|老实讲|先说结论|说白了|值得注意的是|本质上|归根结底|综上所述|不仅如此|作为AI)/g;
const FLIP_FLOP_RE =
  /(?:不是[^，。！？\n]{1,16}而是|与其说[^，。！？\n]{1,16}不如说|你以为[^，。！？\n]{1,16}其实)/g;
const CRINGE_BUZZ_RE =
  /(?:家人们谁懂啊|绝绝子|yyds|笑不活了|泰酷辣|属实拿捏|赋能|闭环|抓手|底层逻辑|降维打击|格局打开|干货满满|受益匪浅|写得真好|写得好|(?<![0-9])666(?![0-9])|太棒了|膜拜大佬|深有同感)/gi;
const SECONDARY_AI_RE =
  /(?:确实(?:香|稳|高|省心|实用|实在|是老毛病)|太(?:关键|真实|扎心|稳|香|讨巧)了|分分钟给你表演|啃硬骨头|跑杂活|祖传的|眼睛总算保住了|纯纯给[^，。！？\n]{0,8}添堵|原地(?:封号|关机))/g;
const BINARY_INTERVIEW_RE =
  /(?:好奇问下|顺便问下)[^？?\n]{2,32}还是[^？?\n]{1,20}[？?]?/g;
const HEDGING_RE = /(?:各有千秋|取决于[^，。！？\n]{0,6}场景|既要[^，。！？\n]{1,10}也要|见仁见智|因人而异)/g;
const PREACHY_RE = /(?:今天教你|听我一句劝|很多人不懂|你必须明白|认知碾压)/g;
const SELF_INTRO_RE = /(?:作为一个资深|我是一名.{0,6}开发者|关注我带你)/g;
const URL_RE = /https?:\/\/\S+/gi;
const BRACKET_OS_RE = /(?:（[^）]{2,}）|\([^)]{2,}\))/g;
const EMOJI_RE = /[\p{Extended_Pictographic}]/gu;

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function resolvePaths(opts = {}) {
  const repliesDir = opts.repliesDir || DEFAULT_REPLIES_DIR;
  return {
    rulebookPath: opts.rulebookPath || DEFAULT_RULEBOOK_PATH,
    historyPath: opts.historyPath || path.join(repliesDir, 'history.json'),
    telemetryPath: opts.telemetryPath || path.join(repliesDir, 'telemetry.jsonl'),
    statePath: opts.statePath || path.join(repliesDir, 'rsi_state.json'),
    snapshotsDir: opts.snapshotsDir || path.join(repliesDir, 'rsi_snapshots'),
    configPath: opts.configPath || AI_CONFIG_PATH,
  };
}

function charLen(text = '') {
  return Array.from(String(text || '').trim()).length;
}

export function effectiveCharLen(text = '') {
  const s = String(text || '').trim();
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []).length;
  const words = (s.match(/[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*/g) || []).length;
  const emojis = (s.match(/[\p{Extended_Pictographic}]/gu) || []).length;
  return Math.round(cjk + words * 1.6 + emojis);
}

function isMostlyLatinText(text = '') {
  const s = String(text || '').trim();
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (s.match(/[A-Za-z]{2,}/g) || []).length;
  return cjk <= 2 && words >= 4;
}

function normalizeForDiff(text = '') {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function countMatches(text, regex) {
  const re = new RegExp(regex.source, regex.flags);
  const matches = String(text || '').match(re);
  return matches ? matches.length : 0;
}

function extractEmojis(text = '') {
  const matches = String(text || '').match(EMOJI_RE);
  return matches || [];
}

export function computeEditMetrics(originalText = '', finalText = '') {
  const aStr = normalizeForDiff(originalText);
  const bStr = normalizeForDiff(finalText);
  if (!aStr || !bStr || aStr === bStr) {
    return { wasEdited: false, editDistanceRatio: 0 };
  }

  const a = Array.from(aStr);
  const b = Array.from(bStr);
  const m = a.length;
  const n = b.length;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  const dist = prev[n];
  const ratio = Number((dist / Math.max(m, n, 1)).toFixed(3));
  return { wasEdited: dist > 0, editDistanceRatio: ratio };
}

export function scoreRepliesBatch(replies = [], recentTexts = [], tweetMeta = {}) {
  const texts = (Array.isArray(replies) ? replies : [])
    .map((r) => (typeof r === 'string' ? r : String(r?.text || '')).trim())
    .filter(Boolean);

  if (texts.length === 0) {
    return {
      totalScore: 0,
      breakdown: { aiSmell: 0, lengthRhythm: 0, diversity: 0, authenticity: 0 },
      issues: ['回复列表为空'],
      metrics: { avgLen: 0, emojiCount: 0, laughCount: 0, smellHits: 0, bracketCount: 0 },
    };
  }

  const issues = [];
  let aiSmell = 35;
  let lengthRhythm = 20;
  let diversity = 25;
  let authenticity = 20;

  let smellHits = 0;
  let bracketCount = 0;
  let totalEmojiCount = 0;
  let emojiReplies = 0;
  let laughInBatch = 0;

  const lengths = texts.map((t) => effectiveCharLen(t));
  const avgLen = Math.round(lengths.reduce((s, n) => s + n, 0) / lengths.length);
  let zhCount = 0;

  for (const t of texts) {
    if (!isMostlyLatinText(t)) zhCount += 1;
    const dashHits = countMatches(t, /——/g);
    if (dashHits > 0) {
      smellHits += dashHits;
      aiSmell -= 6 * dashHits;
      issues.push('包含破折号「——」');
    }
    const semiHits = countMatches(t, /；/g);
    if (semiHits > 0) {
      smellHits += semiHits;
      aiSmell -= 5 * semiHits;
      issues.push('包含书面分号「；」');
    }
    const transHits = countMatches(t, BANNED_TRANSITIONS_RE);
    if (transHits > 0) {
      smellHits += transHits;
      aiSmell -= 5 * transHits;
      issues.push('命中禁用书面过渡词/起跑词');
    }
    const flipHits = countMatches(t, FLIP_FLOP_RE);
    if (flipHits > 0) {
      smellHits += flipHits;
      aiSmell -= 6 * flipHits;
      issues.push('命中 AI 翻案腔（不是…而是 / 与其说…不如说）');
    }
    const buzzHits = countMatches(t, CRINGE_BUZZ_RE);
    if (buzzHits > 0) {
      smellHits += buzzHits;
      aiSmell -= 7 * buzzHits;
      issues.push('命中过时尬梗/营销号套话');
    }
    const secHits = countMatches(t, SECONDARY_AI_RE);
    if (secHits > 0) {
      smellHits += secHits;
      aiSmell -= 7 * secHits;
      issues.push('命中二次 AI 伪网感套话（确实香/太关键了/啃硬骨头/原地封号等）');
    }
    const interviewHits = countMatches(t, BINARY_INTERVIEW_RE);
    if (interviewHits > 0) {
      smellHits += interviewHits;
      aiSmell -= 5 * interviewHits;
      issues.push('命中采访式二选一追问模板（好奇问下…还是…）');
    }
    const urlHits = countMatches(t, URL_RE);
    if (urlHits > 0) {
      smellHits += urlHits;
      aiSmell -= 10 * urlHits;
      issues.push('评论中违规夹带链接');
    }
    if (countMatches(t, BRACKET_OS_RE) > 0) {
      bracketCount += 1;
    }

    const hedgeHits = countMatches(t, HEDGING_RE);
    if (hedgeHits > 0) {
      authenticity -= 8 * hedgeHits;
      issues.push('出现端水话术（各有千秋/取决于场景）');
    }
    const preachHits = countMatches(t, PREACHY_RE);
    if (preachHits > 0) {
      authenticity -= 8 * preachHits;
      issues.push('出现导师爹味说教');
    }
    const introHits = countMatches(t, SELF_INTRO_RE);
    if (introHits > 0) {
      authenticity -= 6 * introHits;
      issues.push('在评论里强行报家门');
    }
    if (charLen(t) <= 12 && /^(?:学到了|太强了|确实如此|说得太对了|赞同|顶一个|厉害|牛逼|支持)[！!。~]*$/.test(t)) {
      authenticity -= 6;
      issues.push('空洞彩虹屁回复');
    }

    const emojis = extractEmojis(t);
    totalEmojiCount += emojis.length;
    if (emojis.length > 0) emojiReplies += 1;
    if (emojis.length >= 2) {
      diversity -= 4;
      issues.push('单条回复堆砌多个 emoji');
    }
    if (t.includes('😂')) laughInBatch += 1;
  }

  if (bracketCount > 1) {
    aiSmell -= 5 * (bracketCount - 1);
    smellHits += bracketCount - 1;
    issues.push(`括号 OS 过度使用（4 条里有 ${bracketCount} 条带括号）`);
  }

  const rawTweet = String(tweetMeta?.tweetText || '').trim();
  const contentKind = String(tweetMeta?.contentKind || '');
  const isShortCasual =
    rawTweet.length > 0 &&
    rawTweet.length <= 65 &&
    contentKind !== 'article' &&
    contentKind !== 'thread';

  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i];
    const latin = isMostlyLatinText(texts[i]);
    if (len < 5) {
      lengthRhythm -= 5;
      issues.push('存在过短敷衍回复（<5字）');
    } else if (!latin && isShortCasual && len > 60) {
      lengthRhythm -= 4;
      issues.push(`短问帖回复偏长（${len}字 > 60字）`);
    } else if (len > 105) {
      lengthRhythm -= 4;
      issues.push(`回复偏长像小作文（等效 ${len} 字 > 105）`);
    }
  }
  if (zhCount >= 3 && isShortCasual && avgLen > 48) {
    lengthRhythm -= 4;
    issues.push(`短帖平均字数偏高（${avgLen}字）`);
  }
  if (lengths.length >= 4) {
    const spread = Math.max(...lengths) - Math.min(...lengths);
    if (spread < 8) {
      lengthRhythm -= 4;
      issues.push('4 条回复长度过于均匀，缺少长短节奏差');
    }
    if (zhCount >= 3 && lengths.every((n) => n > 24)) {
      lengthRhythm -= 5;
      issues.push('4 条中文回复全都超过 24 字，缺少 6–18 字极短秒回节奏');
    }
  }

  const uniqueNorm = new Set(texts.map((t) => normalizeForDiff(t).toLowerCase()));
  if (uniqueNorm.size < texts.length) {
    diversity -= 10 * (texts.length - uniqueNorm.size);
    issues.push('存在重复回复');
  }

  const prefixes = texts.map((t) => Array.from(t).slice(0, 4).join('').toLowerCase());
  const uniquePrefixes = new Set(prefixes);
  if (uniquePrefixes.size < prefixes.length) {
    diversity -= 4 * (prefixes.length - uniquePrefixes.size);
    issues.push('多条回复开头撞车');
  }

  if (emojiReplies > 2) {
    diversity -= 4 * (emojiReplies - 2);
    issues.push(`单批带 emoji 的回复过多（${emojiReplies}/4 条）`);
  }
  if (laughInBatch > 1) {
    diversity -= 6 * (laughInBatch - 1);
    issues.push(`单批出现 ${laughInBatch} 条「😂」复读`);
  }

  const cleanRecent = (Array.isArray(recentTexts) ? recentTexts : []).filter(Boolean);
  if (cleanRecent.length >= 4) {
    const recentLaughCount = cleanRecent.filter((t) => String(t).includes('😂')).length;
    const recentLaughRatio = recentLaughCount / cleanRecent.length;
    if (recentLaughRatio > 0.4 && laughInBatch > 1) {
      diversity -= 8;
      issues.push(
        `跨会话 😂 复读漂移：近期 ${Math.round(recentLaughRatio * 100)}% 带 😂，本批仍有 ${laughInBatch} 条`
      );
    } else if (recentLaughRatio > 0.4 && laughInBatch === 1) {
      diversity -= 3;
      issues.push(
        `近期回复 😂 占比已达 ${Math.round(recentLaughRatio * 100)}%，建议本批尽量纯文字收尾`
      );
    }
  }

  aiSmell = Math.max(0, Math.min(35, aiSmell));
  lengthRhythm = Math.max(0, Math.min(20, lengthRhythm));
  diversity = Math.max(0, Math.min(25, diversity));
  authenticity = Math.max(0, Math.min(20, authenticity));
  const totalScore = aiSmell + lengthRhythm + diversity + authenticity;

  return {
    totalScore,
    breakdown: { aiSmell, lengthRhythm, diversity, authenticity },
    issues: Array.from(new Set(issues)),
    metrics: {
      avgLen,
      emojiCount: totalEmojiCount,
      laughCount: laughInBatch,
      smellHits,
      bracketCount,
    },
  };
}

export function parseManagedBlocks(markdown = '') {
  const text = String(markdown || '');
  const extractLines = (startMarker, endMarker) => {
    const sIdx = text.indexOf(startMarker);
    const eIdx = text.indexOf(endMarker);
    if (sIdx === -1 || eIdx === -1 || eIdx <= sIdx) return [];
    const inner = text.slice(sIdx + startMarker.length, eIdx);
    return inner
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('<!--') && !line.endsWith('-->'))
      .map((line) => line.replace(/^(?:[-*•]|\d+[.)、])\s*/, '').trim())
      .filter(Boolean);
  };

  return {
    learnedRules: extractLines(LEARNED_RULES_START, LEARNED_RULES_END),
    curatedSamples: extractLines(SAMPLES_START, SAMPLES_END),
  };
}

export function patchRulebookContent(markdown = '', { learnedRules = [], curatedSamples = [] } = {}) {
  let out = String(markdown || '');
  const formattedRules = learnedRules.length
    ? learnedRules.map((r, i) => `${i + 1}. ${r.trim()}`).join('\n')
    : '<!-- 暂无自动习得规则 -->';
  const formattedSamples = curatedSamples.length
    ? curatedSamples.map((s) => `- ${s.trim()}`).join('\n')
    : '<!-- 暂无自动精选样本 -->';

  const replaceBlock = (src, startMarker, endMarker, body, fallbackSection) => {
    const sIdx = src.indexOf(startMarker);
    const eIdx = src.indexOf(endMarker);
    if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
      return `${src.slice(0, sIdx + startMarker.length)}\n${body}\n${src.slice(eIdx)}`;
    }
    return `${src.trimEnd()}\n\n${fallbackSection}\n\n${startMarker}\n${body}\n${endMarker}\n`;
  };

  out = replaceBlock(
    out,
    LEARNED_RULES_START,
    LEARNED_RULES_END,
    formattedRules,
    '---\n\n## 四、RSI 自动习得的动态避坑与个人偏好（自动维护，支持回滚）'
  );
  out = replaceBlock(
    out,
    SAMPLES_START,
    SAMPLES_END,
    formattedSamples,
    '---\n\n## 我的真实回复样本（可随时往这里贴 3–5 条你自己的满意回复，AI 会自动模仿你的语感）'
  );

  return out;
}

function readJsonSafe(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function readTelemetryEvents(telemetryPath) {
  if (!fs.existsSync(telemetryPath)) return [];
  try {
    return fs
      .readFileSync(telemetryPath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function appendTelemetryEvent(telemetryPath, eventObj) {
  fs.mkdirSync(path.dirname(telemetryPath), { recursive: true });
  fs.appendFileSync(telemetryPath, `${JSON.stringify(eventObj)}\n`, 'utf8');
}

function loadRsiState(statePath) {
  const def = { version: 0, lastEvolvedAt: null, runs: [], snapshots: [] };
  const saved = readJsonSafe(statePath, null);
  if (!saved || typeof saved !== 'object') return def;
  return {
    version: Number(saved.version) || 0,
    lastEvolvedAt: saved.lastEvolvedAt || null,
    runs: Array.isArray(saved.runs) ? saved.runs : [],
    snapshots: Array.isArray(saved.snapshots) ? saved.snapshots : [],
  };
}

function saveRsiState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export function logGenerationSession(payload = {}, opts = {}) {
  const { telemetryPath } = resolvePaths(opts);
  const entry = {
    type: 'generation',
    ts: new Date().toISOString(),
    sessionId: String(payload.sessionId || '').trim(),
    tweetText: String(payload.tweetText || '').slice(0, 600),
    authorHandle: String(payload.authorHandle || '').trim(),
    tweetUrl: String(payload.tweetUrl || '').trim(),
    contentKind: String(payload.contentKind || 'tweet'),
    engineUsed: String(payload.engineUsed || ''),
    fallbackFrom: payload.fallbackFrom || null,
    elapsedMs: Number(payload.elapsedMs) || 0,
    qualityScore: payload.qualityScore || null,
    replies: Array.isArray(payload.replies)
      ? payload.replies.map((r) => ({
          id: r.id || '',
          angleTitle: r.angleTitle || '',
          text: String(r.text || '').slice(0, 260),
        }))
      : [],
  };
  appendTelemetryEvent(telemetryPath, entry);
  return entry;
}

export function recordRsiFeedback(input = {}, opts = {}) {
  const action = String(input?.action || '').trim();
  if (!VALID_FEEDBACK_ACTIONS.includes(action)) {
    throw createHttpError(
      `无效的反馈动作 "${action}"，可选值：${VALID_FEEDBACK_ACTIONS.join(' / ')}`,
      400
    );
  }

  const originalText = String(input?.originalText || '').trim();
  const finalText = String(input?.finalText || originalText || '').trim();
  const { wasEdited, editDistanceRatio } = computeEditMetrics(originalText, finalText);

  const { telemetryPath } = resolvePaths(opts);
  appendTelemetryEvent(telemetryPath, {
    type: 'feedback',
    ts: new Date().toISOString(),
    sessionId: String(input?.sessionId || '').trim(),
    replyId: String(input?.replyId || '').trim(),
    action,
    originalText,
    finalText,
    wasEdited,
    editDistanceRatio,
    angleTitle: String(input?.angleTitle || '').trim(),
    dislikeReason: String(input?.dislikeReason || '').trim(),
    tweetUrl: String(input?.tweetUrl || '').trim(),
    authorHandle: String(input?.authorHandle || '').trim(),
    engineUsed: String(input?.engineUsed || '').trim(),
  });

  return {
    ok: true,
    wasEdited,
    editDistanceRatio,
    rsi: getRsiStatus(opts),
  };
}

function collectAdoptionDataset(opts = {}) {
  const { historyPath, telemetryPath } = resolvePaths(opts);
  const history = readJsonSafe(historyPath, { items: [] });
  const historyItems = Array.isArray(history?.items) ? history.items : [];
  const events = readTelemetryEvents(telemetryPath);

  const generations = events.filter((e) => e.type === 'generation');
  const feedbacks = events.filter((e) => e.type === 'feedback');
  const adoptionMap = new Map();

  for (const h of historyItems) {
    const text = String(h?.replyText || '').trim();
    if (!text) continue;
    const key = h.tweetUrl
      ? `url:${h.tweetUrl}|${normalizeForDiff(text).slice(0, 40)}`
      : `txt:${normalizeForDiff(text)}`;
    adoptionMap.set(key, {
      text,
      originalText: text,
      wasEdited: false,
      editDistanceRatio: 0,
      angleTitle: String(h.angleTitle || '').trim(),
      authorHandle: String(h.authorHandle || '').trim(),
      tweetUrl: String(h.tweetUrl || '').trim(),
      engineUsed: String(h.engineUsed || '').trim(),
      ts: h.createdAt || '',
      upvoted: false,
      source: 'history',
    });
  }

  const upvotes = [];
  const downvotes = [];
  const editDiffs = [];

  for (const fb of feedbacks) {
    if (fb.action === 'upvote') {
      upvotes.push(fb);
    } else if (fb.action === 'downvote') {
      downvotes.push(fb);
      continue;
    }

    if (fb.wasEdited && fb.originalText && fb.finalText) {
      editDiffs.push({
        originalText: fb.originalText,
        finalText: fb.finalText,
        editDistanceRatio: Number(fb.editDistanceRatio) || 0,
        ts: fb.ts || '',
      });
    }

    if (['copy', 'insert', 'record', 'upvote'].includes(fb.action)) {
      const text = String(fb.finalText || fb.originalText || '').trim();
      if (!text) continue;
      const key =
        fb.sessionId && fb.replyId
          ? `sess:${fb.sessionId}:${fb.replyId}`
          : fb.tweetUrl
            ? `url:${fb.tweetUrl}|${normalizeForDiff(text).slice(0, 40)}`
            : `txt:${normalizeForDiff(text)}`;
      const prev = adoptionMap.get(key);
      adoptionMap.set(key, {
        text,
        originalText: fb.originalText || prev?.originalText || text,
        wasEdited: Boolean(fb.wasEdited || prev?.wasEdited),
        editDistanceRatio: Math.max(Number(fb.editDistanceRatio) || 0, Number(prev?.editDistanceRatio) || 0),
        angleTitle: fb.angleTitle || prev?.angleTitle || '',
        authorHandle: fb.authorHandle || prev?.authorHandle || '',
        tweetUrl: fb.tweetUrl || prev?.tweetUrl || '',
        engineUsed: fb.engineUsed || prev?.engineUsed || '',
        ts: fb.ts || prev?.ts || '',
        upvoted: Boolean(prev?.upvoted || fb.action === 'upvote'),
        source: 'telemetry',
      });
    }
  }

  const byText = new Map();
  for (const item of adoptionMap.values()) {
    const norm = normalizeForDiff(item.text);
    const prev = byText.get(norm);
    if (!prev) {
      byText.set(norm, item);
    } else {
      byText.set(norm, {
        ...prev,
        ...item,
        wasEdited: Boolean(prev.wasEdited || item.wasEdited),
        editDistanceRatio: Math.max(prev.editDistanceRatio || 0, item.editDistanceRatio || 0),
        upvoted: Boolean(prev.upvoted || item.upvoted),
      });
    }
  }

  const adoptions = Array.from(byText.values()).sort((a, b) =>
    String(b.ts || '').localeCompare(String(a.ts || ''))
  );

  return { generations, feedbacks, adoptions, upvotes, downvotes, editDiffs };
}

export function getRecentAdoptedTexts(opts = {}, limit = 20) {
  const { adoptions } = collectAdoptionDataset(opts);
  return adoptions.slice(0, limit).map((a) => a.text);
}

export function buildLiveRsiGuardrail(opts = {}) {
  const { adoptions, downvotes, editDiffs } = collectAdoptionDataset(opts);
  const hints = [];

  const recent = adoptions.slice(0, 15);
  if (recent.length >= 4) {
    const laughCount = recent.filter((a) => a.text.includes('😂')).length;
    const ratio = laughCount / recent.length;
    if (ratio >= 0.4) {
      hints.push(
        `近期已采纳回复中「😂」占比偏高（${Math.round(ratio * 100)}%），本轮 4 条回复尽量不要用 😂（最多 0–1 条极克制使用，优先纯文字冷幽默收尾）。`
      );
    }
  }

  const recentDown = downvotes.slice(-8);
  if (recentDown.length > 0) {
    const reasonCounts = new Map();
    for (const d of recentDown) {
      const r = String(d.dislikeReason || '').trim();
      if (r) reasonCounts.set(r, (reasonCounts.get(r) || 0) + 1);
    }
    const topReasons = Array.from(reasonCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2);
    for (const [reason] of topReasons) {
      if (reason.includes('太长')) {
        hints.push('用户近期反馈偏长，本轮每条回复再压短 20%，1–2 短句说完就停。');
      } else if (reason.includes('太书面') || reason.includes('AI')) {
        hints.push('用户近期反馈偏书面，本轮口语再放松，像微信随手回朋友消息。');
      } else if (reason.includes('尬梗')) {
        hints.push('用户近期反馈尬梗，本轮别硬玩老梗，直说具体细节和大白话。');
      } else if (reason.includes('emoji')) {
        hints.push('用户近期反馈 emoji 太多，本轮 4 条全部纯文字不带 emoji。');
      }
    }
  }

  if (editDiffs.length >= 3) {
    const recentEdits = editDiffs.slice(-6);
    const shortened = recentEdits.filter(
      (e) => charLen(e.finalText) < charLen(e.originalText) * 0.85
    ).length;
    if (shortened >= Math.ceil(recentEdits.length / 2)) {
      hints.push('用户近期经常手动把生成结果删短，本轮默认更短平快。');
    }
  }

  return hints.slice(0, 2).join('\n');
}

export function getRsiStatus(opts = {}) {
  const { rulebookPath, statePath, snapshotsDir } = resolvePaths(opts);
  const { generations, adoptions, upvotes, downvotes, editDiffs } = collectAdoptionDataset(opts);
  const state = loadRsiState(statePath);
  const rulebookText = fs.existsSync(rulebookPath) ? fs.readFileSync(rulebookPath, 'utf8') : '';
  const { learnedRules, curatedSamples } = parseManagedBlocks(rulebookText);

  const totalAdoptions = adoptions.length;
  const zeroEditCount = adoptions.filter((a) => !a.wasEdited).length;
  const zeroEditRate = totalAdoptions > 0 ? Math.round((zeroEditCount / totalAdoptions) * 100) : 100;
  const avgEditRate =
    totalAdoptions > 0
      ? Number(
          (
            (adoptions.reduce((sum, a) => sum + (Number(a.editDistanceRatio) || 0), 0) /
              totalAdoptions) *
            100
          ).toFixed(1)
        )
      : 0;
  const avgReplyLen =
    totalAdoptions > 0
      ? Math.round(adoptions.reduce((sum, a) => sum + charLen(a.text), 0) / totalAdoptions)
      : 0;
  const laughAdoptions = adoptions.filter((a) => a.text.includes('😂')).length;
  const emojiRepeatRate =
    totalAdoptions > 0 ? Math.round((laughAdoptions / totalAdoptions) * 100) : 0;

  const latestGen = generations.length > 0 ? generations[generations.length - 1] : null;
  const latestQualityScore =
    typeof latestGen?.qualityScore?.totalScore === 'number'
      ? latestGen.qualityScore.totalScore
      : null;

  const diagnostics = [];
  if (totalAdoptions >= 3 && emojiRepeatRate >= 40) {
    diagnostics.push(
      `近期 ${totalAdoptions} 条采纳回复中「😂」占比达 ${emojiRepeatRate}%（阈值 40%），存在明显表情复读，已触发动态降温`
    );
  }
  if (totalAdoptions > 0) {
    const angleCounts = new Map();
    for (const a of adoptions) {
      if (a.angleTitle) angleCounts.set(a.angleTitle, (angleCounts.get(a.angleTitle) || 0) + 1);
    }
    const topAngle = Array.from(angleCounts.entries()).sort((a, b) => b[1] - a[1])[0];
    if (topAngle && topAngle[1] >= 3) {
      diagnostics.push(
        `高频偏好角度：「${topAngle[0]}」（${topAngle[1]}/${totalAdoptions}），均长约 ${avgReplyLen} 字`
      );
    }
  }
  if (avgReplyLen > 60) {
    diagnostics.push(`历史平均回复偏长（${avgReplyLen} 字），建议收紧至 20–48 字短平快节奏`);
  }
  if (avgEditRate >= 15 && editDiffs.length > 0) {
    diagnostics.push(`平均手动改写度 ${avgEditRate}%，建议进化一轮把你的改写偏好沉淀进规则书`);
  }
  if (downvotes.length > 0) {
    const reasonMap = new Map();
    for (const d of downvotes) {
      const k = d.dislikeReason || '其他';
      reasonMap.set(k, (reasonMap.get(k) || 0) + 1);
    }
    const topStr = Array.from(reasonMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k, v]) => `${k}(${v})`)
      .join('、');
    diagnostics.push(`踩雷反馈集中项：${topStr}`);
  }
  if (curatedSamples.length === 0 && totalAdoptions >= 3) {
    diagnostics.push(
      `已积累 ${totalAdoptions} 条真实回复，个人精选样本区尚为空，点击「立即进化一轮」即可自动提炼`
    );
  }
  if (diagnostics.length === 0) {
    diagnostics.push('各项活人感与多样性指标健康，多使用「复制 / 填入 / 👍👎」积累几条样本后即可开启 RSI 进化');
  }

  const validSnapshots = (state.snapshots || []).filter(
    (s) => s && s.file && fs.existsSync(path.join(snapshotsDir, path.basename(s.file)))
  );

  return {
    ok: true,
    version: state.version,
    lastEvolvedAt: state.lastEvolvedAt,
    canRollback: validSnapshots.length > 0,
    snapshotCount: validSnapshots.length,
    stats: {
      totalGenerations: generations.length,
      totalAdoptions,
      zeroEditRate,
      avgEditRate,
      avgReplyLen,
      upvoteCount: upvotes.length,
      downvoteCount: downvotes.length,
      emojiRepeatRate,
      latestQualityScore,
    },
    diagnostics,
    learnedRules,
    curatedSamplesCount: curatedSamples.length,
    recentRuns: (state.runs || []).slice(0, 10),
  };
}

export function curateUserSamples(adoptions = [], downvotes = [], maxSamples = 7) {
  const downvotedNorms = new Set(
    downvotes.map((d) => normalizeForDiff(d.originalText || d.finalText || '').toLowerCase())
  );

  const scored = [];
  for (const a of adoptions) {
    const text = String(a?.text || '').trim();
    const len = charLen(text);
    if (len < 8 || len > 95) continue;
    if (URL_RE.test(text)) continue;
    if (countMatches(text, CRINGE_BUZZ_RE) > 0 || countMatches(text, BANNED_TRANSITIONS_RE) > 0) continue;
    if (downvotedNorms.has(normalizeForDiff(text).toLowerCase())) continue;

    let priority = 1;
    if (a.upvoted) priority += 4;
    if (a.wasEdited) priority += 3;
    const hasLaugh = text.includes('😂');
    if (!hasLaugh) priority += 2.5;
    if (len >= 14 && len <= 65) priority += 1.5;
    if (/^[A-Za-z0-9\s.,!?'"😂👀-]+$/.test(text)) priority += 0.5;

    scored.push({
      text,
      hasLaugh,
      prefix: Array.from(text).slice(0, 4).join('').toLowerCase(),
      priority,
    });
  }

  scored.sort((a, b) => b.priority - a.priority);

  const selected = [];
  const usedPrefixes = new Set();
  let laughCount = 0;

  for (const item of scored) {
    if (selected.length >= maxSamples) break;
    if (item.hasLaugh && laughCount >= 2) continue;
    if (usedPrefixes.has(item.prefix)) continue;
    selected.push(item.text);
    usedPrefixes.add(item.prefix);
    if (item.hasLaugh) laughCount += 1;
  }

  return selected;
}

export function evaluateRulebookHealth(rulebookText = '', learnedRules = [], curatedSamples = []) {
  let score = 70;
  const issues = [];

  const hasCore =
    rulebookText.includes('## 一、') &&
    rulebookText.includes('## 二、') &&
    rulebookText.includes('## 三、') &&
    rulebookText.includes(LEARNED_RULES_START) &&
    rulebookText.includes(LEARNED_RULES_END) &&
    rulebookText.includes(SAMPLES_START) &&
    rulebookText.includes(SAMPLES_END);

  if (!hasCore) {
    return { passed: false, score: 0, issues: ['核心手写章节或 RSI 边界标记缺失'] };
  }

  if (learnedRules.length > 6) {
    return { passed: false, score: 30, issues: ['自动习得规则超出上限（>6条）'] };
  }
  if (curatedSamples.length > 8) {
    return { passed: false, score: 30, issues: ['精选样本超出上限（>8条）'] };
  }

  const managedLen = learnedRules.join('\n').length + curatedSamples.join('\n').length;
  if (managedLen > 2400) {
    return { passed: false, score: 35, issues: ['RSI 托管区块体积超限（>2400字符）'] };
  }

  if (learnedRules.length >= 3 && learnedRules.length <= 6) score += 12;
  else if (learnedRules.length > 0) score += 6;

  if (curatedSamples.length >= 4 && curatedSamples.length <= 8) score += 12;
  else if (curatedSamples.length > 0) score += 6;

  const laughSamples = curatedSamples.filter((s) => s.includes('😂')).length;
  if (laughSamples > 2) {
    score -= 15;
    issues.push(`精选样本中 😂 过多（${laughSamples}条 > 2条）`);
  } else if (curatedSamples.length >= 4) {
    score += 6;
  }

  for (const s of curatedSamples) {
    if (URL_RE.test(s) || countMatches(s, CRINGE_BUZZ_RE) > 0) {
      return { passed: false, score: 20, issues: ['精选样本包含违规链接或尬词'] };
    }
  }

  return {
    passed: issues.length === 0,
    score: Math.max(0, Math.min(100, score)),
    issues,
  };
}

function buildDeterministicLearnedRules(status, adoptions, downvotes, editDiffs) {
  const rules = [];
  const { avgReplyLen, emojiRepeatRate } = status.stats;

  if (emojiRepeatRate >= 40) {
    rules.push(
      `严控「😂」复读：近期实发记录里 😂 占比达 ${emojiRepeatRate}%，每批 4 条回复最多只允许 1 条带表情，优先用纯文字冷幽默干脆收尾，禁止每条吐槽都拿 😂 兜底`
    );
  } else {
    rules.push(
      '保持表情克制与轮换：4 条回复中至少 2–3 条用纯文字收尾，不重复使用同一枚 emoji'
    );
  }

  rules.push(
    '拉大 4 条字数参差：至少 1 条 6–18 字极短秒回，其余自然分布在 16–45 字，严禁 4 条全写成 40 字工整两半句'
  );

  const hasEnSample = adoptions.some((a) => /^[A-Za-z0-9\s.,!?'"😂👀-]+$/.test(a.text));
  if (hasEnSample) {
    rules.push(
      '英文推文回复保持同样短平快风格：1–2 句地道口语反差表达，绝不写长段书面英文'
    );
  }

  rules.push(
    '拉大 4 条候选的结构差异：第 1 条冷幽默玩梗不靠 😂 硬凑，第 2 条直给立场或反差算账，第 3 条补一线工程/落地细节，第 4 条极简追问，4 条开头词绝不撞车'
  );

  const reasonCounts = new Map();
  for (const d of downvotes) {
    const r = String(d.dislikeReason || '').trim();
    if (r) reasonCounts.set(r, (reasonCounts.get(r) || 0) + 1);
  }
  const topReason = Array.from(reasonCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  if (topReason) {
    rules.push(`重点避开近期踩雷点「${topReason[0]}」（已触发 ${topReason[1]} 次差评），生成后逐条复查再输出`);
  }

  if (editDiffs.length >= 2) {
    const shortened = editDiffs.filter((e) => charLen(e.finalText) < charLen(e.originalText) * 0.85).length;
    if (shortened >= Math.ceil(editDiffs.length / 2)) {
      rules.push('用户高频手动删减生成文案尾部解释句，意思点透后立刻截断，不写第二句补充说明');
    }
  }

  return rules.slice(0, 6);
}

async function maybeRefineRulesWithLlm({
  baseRules,
  status,
  adoptions,
  downvotes,
  editDiffs,
  engine,
  bins,
  cfg,
  callEngine,
}) {
  if (!engine || engine === 'builtin') return baseRules;
  const sys = `你是 X 评论系统的 RSI（自我进化）元规则提炼师。
请基于用户的真实采纳回复、诊断问题与踩雷记录，提炼 4–5 条极具体、可执行的中文评论写作修正规则。
硬性约束：
1. 每条规则 18–75 字，必须直指具体习惯或漂移问题（例如表情复读、字数区间、开头多样性、个人口吻节奏）。
2. 禁止出现任何空话套话（如「提升质量」「更有温度」「结合场景」），禁止包含破折号「——」或分号「；」。
3. 只输出严格 JSON：{"rules": ["规则1", "规则2", "规则3", "规则4"]}`;

  const samplePreview = adoptions
    .slice(0, 10)
    .map((a, i) => `${i + 1}. [${a.angleTitle || '未分类'}] ${a.text}`)
    .join('\n');
  const diffPreview = editDiffs
    .slice(-5)
    .map((e, i) => `${i + 1}. 原文「${e.originalText}」-> 改后「${e.finalText}」`)
    .join('\n');
  const downPreview = downvotes
    .slice(-5)
    .map((d, i) => `${i + 1}. 原因=${d.dislikeReason || '未填'}｜原文「${d.originalText}」`)
    .join('\n');

  const usr = `【当前统计】累计采纳 ${status.stats.totalAdoptions} 条，均长 ${status.stats.avgReplyLen} 字，😂 复读率 ${status.stats.emojiRepeatRate}%，零改直发率 ${status.stats.zeroEditRate}%。
【系统诊断】\n${status.diagnostics.join('\n')}
【真实采纳样本】\n${samplePreview || '暂无'}
${diffPreview ? `【用户手动改写记录】\n${diffPreview}\n` : ''}${downPreview ? `【近期踩雷反馈】\n${downPreview}\n` : ''}【候选基础规则（可在此基础上精炼或补强）】\n${baseRules.map((r, i) => `${i + 1}. ${r}`).join('\n')}`;

  try {
    const raw = await callEngine(engine, sys, usr, {
      binaries: bins,
      config: cfg,
      timeoutMs: 35000,
      useWarm: false,
      claudeArgs: ['--no-session-persistence', '--tools', ''],
      codexArgs: ['--ephemeral', '--color', 'never', '-c', 'model_reasoning_effort="low"'],
    });
    const parsed = extractJsonBlock(raw);
    if (!parsed || !Array.isArray(parsed.rules)) return baseRules;
    const cleaned = parsed.rules
      .map((r) => String(r || '').replace(/^[\d.)、\-*\s]+/, '').trim())
      .filter(
        (r) =>
          charLen(r) >= 14 &&
          charLen(r) <= 95 &&
          !r.includes('——') &&
          !r.includes('；') &&
          !URL_RE.test(r) &&
          countMatches(r, CRINGE_BUZZ_RE) === 0
      )
      .slice(0, 6);
    if (cleaned.length < 3) return baseRules;
    if (status.stats.emojiRepeatRate >= 40 && !cleaned.some((r) => r.includes('😂'))) {
      cleaned[0] = baseRules[0];
    }
    return cleaned;
  } catch {
    return baseRules;
  }
}

export async function runRsiBenchmark({
  rulebookText,
  engine = 'auto',
  liveEval = false,
  tweets,
  recentTexts,
  ...opts
} = {}) {
  const { rulebookPath } = resolvePaths(opts);
  const effectiveRulebook =
    typeof rulebookText === 'string'
      ? rulebookText
      : fs.existsSync(rulebookPath)
        ? fs.readFileSync(rulebookPath, 'utf8')
        : '';
  const { learnedRules, curatedSamples } = parseManagedBlocks(effectiveRulebook);
  const health = evaluateRulebookHealth(effectiveRulebook, learnedRules, curatedSamples);

  const recentPool = Array.isArray(recentTexts) ? recentTexts : getRecentAdoptedTexts(opts, 15);
  const copilot = await import('./reply_copilot.mjs');
  const bins = typeof opts.getBinaries === 'function' ? opts.getBinaries() : getBinaries();
  const cfg =
    typeof opts.loadAiConfig === 'function'
      ? opts.loadAiConfig()
      : loadAiConfig(resolvePaths(opts).configPath);

  const plan = copilot.resolveEnginePlan(engine, bins, cfg);
  const firstRealEngine = plan.candidates.find((c) => c !== 'builtin') || 'builtin';
  const useLive = Boolean(liveEval && firstRealEngine !== 'builtin');

  const evalTweets = Array.isArray(tweets) && tweets.length
    ? tweets
    : useLive
      ? [RSI_BENCHMARK_TWEETS[0], RSI_BENCHMARK_TWEETS[2]]
      : RSI_BENCHMARK_TWEETS;

  const evalOne = async (tw) => {
    if (useLive) {
      const res = await copilot.generateReplies(
        {
          tweetText: tw.tweetText,
          authorName: tw.authorName,
          authorHandle: tw.authorHandle,
          contentKind: tw.contentKind,
          engine: plan.mode === 'auto' ? 'auto' : firstRealEngine,
          includeMyPosts: false,
        },
        {
          ...opts,
          rulebookOverride: effectiveRulebook,
          skipTelemetry: true,
          skipLiveGuardrail: Boolean(opts.skipLiveGuardrail),
          llmOptions: {
            ...(opts.llmOptions || {}),
            useWarm: false,
          },
        }
      );
      const scored = scoreRepliesBatch(res.replies, recentPool, tw);
      return {
        id: tw.id,
        engineUsed: res.engineUsed,
        score: scored.totalScore,
        issues: scored.issues,
        metrics: scored.metrics,
        replies: res.replies,
      };
    }
    const built = copilot.buildBuiltinReplies(tw, []);
    const scored = scoreRepliesBatch(built.replies, recentPool, tw);
    return {
      id: tw.id,
      engineUsed: 'builtin',
      score: scored.totalScore,
      issues: scored.issues,
      metrics: scored.metrics,
    };
  };

  const perTweet = await Promise.all(evalTweets.map((tw) => evalOne(tw)));
  const avgReplyScore =
    perTweet.length > 0
      ? Number((perTweet.reduce((s, r) => s + r.score, 0) / perTweet.length).toFixed(1))
      : 0;
  const combinedScore = Number((avgReplyScore * 0.8 + health.score * 0.2).toFixed(1));

  return {
    ok: true,
    mode: useLive ? 'live' : 'deterministic',
    engineUsed: useLive ? firstRealEngine : 'builtin',
    avgReplyScore,
    rulebookHealthScore: health.score,
    healthPassed: health.passed,
    healthIssues: health.issues,
    combinedScore,
    perTweet,
  };
}

export async function runRsiEvolutionCycle({
  engine = 'auto',
  liveEval = true,
  dryRun = false,
  ...opts
} = {}) {
  const startedAt = Date.now();
  const paths = resolvePaths(opts);
  if (!fs.existsSync(paths.rulebookPath)) {
    throw createHttpError(`未找到规则书文件：${paths.rulebookPath}`, 404);
  }

  const currentRulebook = fs.readFileSync(paths.rulebookPath, 'utf8');
  const statusBefore = getRsiStatus(opts);
  const { adoptions, downvotes, editDiffs } = collectAdoptionDataset(opts);
  const recentTexts = adoptions.slice(0, 15).map((a) => a.text);
  const state = loadRsiState(paths.statePath);

  const curatedSamples = curateUserSamples(adoptions, downvotes, 7);
  const baseRules = buildDeterministicLearnedRules(statusBefore, adoptions, downvotes, editDiffs);
  const copilot = await import('./reply_copilot.mjs');
  const bins = typeof opts.getBinaries === 'function' ? opts.getBinaries() : getBinaries();
  const cfg =
    typeof opts.loadAiConfig === 'function' ? opts.loadAiConfig() : loadAiConfig(paths.configPath);
  const plan = copilot.resolveEnginePlan(engine, bins, cfg);
  const llmEngine = plan.candidates.find((c) => c !== 'builtin') || 'builtin';
  const callEngine = typeof opts.callLlmEngine === 'function' ? opts.callLlmEngine : callLlmEngine;

  const learnedRules =
    liveEval && llmEngine !== 'builtin'
      ? await maybeRefineRulesWithLlm({
          baseRules,
          status: statusBefore,
          adoptions,
          downvotes,
          editDiffs,
          engine: llmEngine,
          bins,
          cfg,
          callEngine,
        })
      : baseRules;

  const candidateRulebook = patchRulebookContent(currentRulebook, {
    learnedRules,
    curatedSamples,
  });

  if (candidateRulebook === currentRulebook) {
    const run = {
      version: state.version,
      at: new Date().toISOString(),
      status: 'no_change',
      baselineScore: 100,
      candidateScore: 100,
      scoreDelta: 0,
      summary: '规则书与精选样本已是最新状态，无需重复写入。',
      addedRules: [],
      curatedSamplesCount: curatedSamples.length,
      elapsedMs: Date.now() - startedAt,
    };
    return { ok: true, run, rsi: statusBefore };
  }

  const candidateHealth = evaluateRulebookHealth(candidateRulebook, learnedRules, curatedSamples);
  const baselineEval = await runRsiBenchmark({
    ...opts,
    rulebookText: currentRulebook,
    engine,
    liveEval,
    recentTexts,
    skipLiveGuardrail: true,
  });
  const candidateEval = await runRsiBenchmark({
    ...opts,
    rulebookText: candidateRulebook,
    engine,
    liveEval,
    recentTexts,
    skipLiveGuardrail: true,
  });

  const baselineScore = baselineEval.combinedScore;
  const candidateScore = candidateEval.combinedScore;
  const scoreDelta = Number((candidateScore - baselineScore).toFixed(1));
  const noLiveRegression =
    candidateEval.mode !== 'live' ||
    candidateEval.avgReplyScore >= baselineEval.avgReplyScore - 2;
  const shouldPromote =
    candidateHealth.passed && candidateScore >= baselineScore && noLiveRegression;

  const nowIso = new Date().toISOString();
  const prevRules = parseManagedBlocks(currentRulebook).learnedRules;
  const addedRules = learnedRules.filter((r) => !prevRules.includes(r));

  if (!shouldPromote) {
    const rejectReason = !candidateHealth.passed
      ? `规则书结构检查未通过（${candidateHealth.issues.join('；')}）`
      : `候选分 ${candidateScore} 低于基线 ${baselineScore}（实时回复分 ${candidateEval.avgReplyScore} vs ${baselineEval.avgReplyScore}）`;
    const run = {
      version: state.version,
      at: nowIso,
      status: 'rejected',
      baselineScore,
      candidateScore,
      scoreDelta,
      summary: `棘轮门禁已拦截本次变更：${rejectReason}，原规则书保持不变。`,
      addedRules: [],
      curatedSamplesCount: parseManagedBlocks(currentRulebook).curatedSamples.length,
      elapsedMs: Date.now() - startedAt,
    };
    if (!dryRun) {
      state.runs = [run, ...(state.runs || [])].slice(0, 30);
      saveRsiState(paths.statePath, state);
    }
    return { ok: true, run, rsi: getRsiStatus(opts) };
  }

  const nextVersion = state.version + 1;
  const run = {
    version: nextVersion,
    at: nowIso,
    status: 'promoted',
    baselineScore,
    candidateScore,
    scoreDelta,
    summary: `已晋升至 v${nextVersion}（综合分 ${baselineScore} → ${candidateScore}，${scoreDelta >= 0 ? '+' : ''}${scoreDelta}；提炼 ${learnedRules.length} 条动态规则 + ${curatedSamples.length} 条多样化个人样本）`,
    addedRules: addedRules.length ? addedRules : learnedRules,
    curatedSamplesCount: curatedSamples.length,
    elapsedMs: Date.now() - startedAt,
  };

  if (!dryRun) {
    fs.mkdirSync(paths.snapshotsDir, { recursive: true });
    const stamp = nowIso.replace(/[:.]/g, '-');
    const snapFile = `v${state.version}_${stamp}.md`;
    fs.writeFileSync(path.join(paths.snapshotsDir, snapFile), currentRulebook, 'utf8');
    fs.writeFileSync(paths.rulebookPath, candidateRulebook, 'utf8');

    state.version = nextVersion;
    state.lastEvolvedAt = nowIso;
    state.snapshots = [
      ...(state.snapshots || []),
      { version: nextVersion - 1, file: snapFile, createdAt: nowIso },
    ].slice(-20);
    state.runs = [run, ...(state.runs || [])].slice(0, 30);
    saveRsiState(paths.statePath, state);
  }

  return { ok: true, run, rsi: getRsiStatus(opts) };
}

export function rollbackRsiRulebook(opts = {}) {
  const paths = resolvePaths(opts);
  const state = loadRsiState(paths.statePath);
  const snapshots = Array.isArray(state.snapshots) ? [...state.snapshots] : [];

  let target = null;
  while (snapshots.length > 0) {
    const cand = snapshots.pop();
    if (cand && cand.file) {
      const full = path.join(paths.snapshotsDir, path.basename(cand.file));
      if (fs.existsSync(full)) {
        target = { ...cand, fullPath: full };
        break;
      }
    }
  }

  if (!target) {
    throw createHttpError('当前没有可回滚的历史快照', 400);
  }

  const prevContent = fs.readFileSync(target.fullPath, 'utf8');
  fs.writeFileSync(paths.rulebookPath, prevContent, 'utf8');

  const nowIso = new Date().toISOString();
  const restoredVersion = Number(target.version) || 0;
  state.version = restoredVersion;
  state.snapshots = snapshots;
  state.runs = [
    {
      version: restoredVersion,
      at: nowIso,
      status: 'rolled_back',
      baselineScore: null,
      candidateScore: null,
      scoreDelta: 0,
      summary: `已回滚规则书至 v${restoredVersion}（快照 ${target.file}）`,
    },
    ...(state.runs || []),
  ].slice(0, 30);
  saveRsiState(paths.statePath, state);

  return {
    ok: true,
    restoredVersion,
    rsi: getRsiStatus(opts),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || 'status';
  const args = process.argv.slice(3);
  const engineIdx = args.indexOf('--engine');
  const engine = engineIdx !== -1 && args[engineIdx + 1] ? args[engineIdx + 1] : 'auto';
  const liveEval = !args.includes('--no-live');
  const dryRun = args.includes('--dry-run');

  (async () => {
    if (cmd === 'status') {
      console.log(JSON.stringify(getRsiStatus(), null, 2));
    } else if (cmd === 'eval') {
      const res = await runRsiBenchmark({ engine, liveEval: args.includes('--live') });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'evolve') {
      const res = await runRsiEvolutionCycle({ engine, liveEval, dryRun });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'rollback') {
      const res = rollbackRsiRulebook();
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.error('Usage: node lib/reply_rsi.mjs <status|eval|evolve|rollback> [--no-live] [--dry-run] [--engine auto]');
      process.exitCode = 1;
    }
  })()
    .catch((err) => {
      console.error('RSI Error:', err.message);
      process.exitCode = 1;
    })
    .finally(() => {
      shutdownAgyWarm();
    });
}
