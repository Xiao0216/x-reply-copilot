#!/usr/bin/env node
/**
 * Continuous Adversarial De-AI RSI Engine (`scripts/deai_rsi.mjs`)
 *
 * Cross-model red-team loop hunting hidden secondary & tertiary AI tics:
 *   - Generator (`agy-helium` / configured engine) runs a blind multi-tweet Arena
 *   - Deterministic Cross-Post AI-Fingerprint Analyzer catches 1st/2nd-gen clichés,
 *     hidden cross-post 2-4 char oral n-gram tics, uniform length blocks, 2-clause symmetry,
 *     emoji saturation, and fair Latin/English naturalness
 *   - Cross-Model Blind Red-Team Critic (`agy-neon` -> `claude-cli` -> `codex-cli` -> deterministic)
 *     evaluates ONLY outputs + real user replies (never sees rulebook) to kill self-grading bias
 *   - Strict Ratchet Gate promotes ONLY bounded `RSI:LEARNED_RULES` mutations that improve score
 *     with zero cliché regression, keeping full pre-mutation snapshots for 1-click rollback
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AI_CONFIG_PATH,
  callLlmEngine,
  extractJsonBlock,
  getBinaries,
  loadAiConfig,
} from './llm_engines.mjs';
import { shutdownAgyWarm } from './agy_warm.mjs';
import {
  buildBuiltinReplies,
  generateReplies,
  resolveEnginePlan,
} from './reply_copilot.mjs';
import { effectiveCharLen } from './reply_rsi.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_RULEBOOK_PATH = path.join(ROOT, 'rules', 'reply_humanizer_zh.md');
const DEFAULT_REPLIES_DIR = path.join(ROOT, 'data', 'replies');
const LEARNED_RULES_START = '<!-- RSI:LEARNED_RULES_START -->';
const LEARNED_RULES_END = '<!-- RSI:LEARNED_RULES_END -->';
const SCHEDULE_LABEL = 'com.xreplycopilot.deai-rsi';

export const DEAI_ARENA_TWEETS = Object.freeze([
  {
    id: 'arena_1',
    kind: 'short-meme',
    lang: 'zh',
    authorName: 'DevA',
    authorHandle: '@arena_meme',
    contentKind: 'tweet',
    tweetText: '刚想明白一件事，现在 AI 写代码这么快，以后初级程序员面试还考手写红黑树吗？',
  },
  {
    id: 'arena_2',
    kind: 'indie-tool',
    lang: 'zh',
    authorName: 'MakerB',
    authorHandle: '@arena_tool',
    contentKind: 'tweet',
    tweetText:
      '折腾了一周把自己的 Mac 剪贴板历史做成了纯本地离线小工具，不联网不登录，买断 19 块，结果上线两天全是问有没有云同步的。',
  },
  {
    id: 'arena_3',
    kind: 'hands-on',
    lang: 'zh',
    authorName: 'LabC',
    authorHandle: '@arena_lab',
    contentKind: 'tweet',
    tweetText:
      '实测用本地 16GB 内存 MacBook 跑开源语音合成模型，冷启动 6 秒，生成 10 秒中文只要 2.4 秒，唯一问题是长句子偶尔会把多音字读劈叉，还得手动标拼音。',
  },
  {
    id: 'arena_4',
    kind: 'creator-growth',
    lang: 'zh',
    authorName: 'CreatorD',
    authorHandle: '@arena_growth',
    contentKind: 'tweet',
    tweetText:
      '写技术长文发 X 两个月，阅读量最高的居然不是我熬夜写的架构深挖，而是随手吐槽装环境踩坑的 100 字短帖，算法这脾气真琢磨不透。',
  },
  {
    id: 'arena_5',
    kind: 'agent-debate',
    lang: 'zh',
    authorName: 'AgentE',
    authorHandle: '@arena_agent',
    contentKind: 'tweet',
    tweetText:
      '现在好多人给 Coding Agent 一口气挂十几个 Skill 和 MCP，但我自己用下来超过 5 个就开始互相打架、上下文乱涨，你们日常真高频留着的有几个？',
  },
  {
    id: 'arena_6',
    kind: 'english-dev',
    lang: 'en',
    authorName: 'SysF',
    authorHandle: '@arena_en',
    contentKind: 'tweet',
    tweetText:
      'Cut our local AI sidecar latency from 24s down to 6.5s just by keeping one warm CLI process alive instead of cold-booting it on every request. Sometimes boring systems engineering beats prompt tuning.',
  },
]);

const FIRST_GEN_CLICHE_RE =
  /(?:——|；|不过|而且|此外|与此同时|说实话|认真说|不得不说|老实讲|先说结论|说白了|值得注意的是|本质上|归根结底|综上所述|不仅如此|作为\s*AI|不是[^，。！？\n]{1,16}而是|与其说[^，。！？\n]{1,16}不如说|干货满满|受益匪浅|写得真好|写得好|(?<![0-9])666(?![0-9])|膜拜大佬|yyds|绝绝子|赋能|闭环|抓手|底层逻辑|降维打击|https?:\/\/)/gi;

const SECOND_GEN_CLICHE_RE =
  /(?:确实(?:香|稳|高|省心|实用|实在|是老毛病)|太(?:关键|真实|扎心|稳|香|讨巧)了|分分钟给你表演|啃硬骨头|跑杂活|祖传的|眼睛总算保住了|纯纯给[^，。！？\n]{0,8}添堵|原地(?:封号|关机)|(?:好奇问下|顺便问下)[^？?\n]{2,32}还是[^？?\n]{1,20}[？?]?|画面已经有了|嘴上喊着?[^，。！？\n]{1,12}身体|才是真折磨|反倒是[^，。！？\n]{1,14}最)/g;

const EN_AI_CLICHE_RE =
  /\b(?:in conclusion|furthermore|moreover|game[- ]changer|it'?s worth noting|delve into|tapestry|leverage this|testament to|truly remarkable)\b/gi;

const EMOJI_RE = /[\p{Extended_Pictographic}]/gu;

const WATCHLIST_TICS = [
  '省得', '就看', '这玩意', '这波', '方便多了', '划得来', '救命',
  '确实', '拉满', '兜底', '顺手', '白折腾', '挺香', '挺稳', '纯纯',
  '说白了', '直接给', '真香', '劝退',
];

const NGRAM_STOPWORDS = new Set([
  '一个', '这个', '那个', '什么', '怎么', '可以', '就是', '不是', '还是', '已经',
  '自己', '现在', '没有', '如果', '但是', '或者', '因为', '所以', '时候', '问题',
  '出来', '起来', '之后', '之前', '一样', '这么', '那么', '不会', '不用', '不能',
  '不要', '还有', '其实', '真的', '很多', '觉得', '感觉', '一点', '一下', '一些',
  '这种', '那种', '他们', '我们', '你们', '东西', '地方', '主要', '基本', '应该',
  '可能', '比较', '直接', '最后', '然后', '虽然', '只有', '只要', '不过', '而且',
  '比如', '多少', '怎么', '为什么', '有没有', '是不是', '能不能', '要不要', '的话',
  '本地', '模型', '代码', '工具', '评论', '功能', '系统', '环境', '算法', '项目',
]);

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function resolvePaths(opts = {}) {
  const repliesDir = opts.repliesDir || DEFAULT_REPLIES_DIR;
  return {
    rulebookPath: opts.rulebookPath || DEFAULT_RULEBOOK_PATH,
    repliesDir,
    historyPath: opts.historyPath || path.join(repliesDir, 'history.json'),
    logPath: opts.logPath || path.join(repliesDir, 'deai_rsi_log.json'),
    snapshotsDir: opts.snapshotsDir || path.join(repliesDir, 'deai_rsi_snapshots'),
    configPath: opts.configPath || AI_CONFIG_PATH,
  };
}

function isMostlyLatin(text = '') {
  const s = String(text || '').trim();
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (s.match(/[A-Za-z]{2,}/g) || []).length;
  return cjk <= 2 && words >= 4;
}

function readJsonSafe(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function loadLog(logPath) {
  const def = {
    totalRounds: 0,
    promotedRounds: 0,
    lastScheduledRunAt: null,
    lastScheduledHistoryCount: 0,
    rounds: [],
    snapshots: [],
  };
  const saved = readJsonSafe(logPath, null);
  if (!saved || typeof saved !== 'object') return def;
  return {
    totalRounds: Number(saved.totalRounds) || 0,
    promotedRounds: Number(saved.promotedRounds) || 0,
    lastScheduledRunAt: saved.lastScheduledRunAt || null,
    lastScheduledHistoryCount: Number(saved.lastScheduledHistoryCount) || 0,
    rounds: Array.isArray(saved.rounds) ? saved.rounds : [],
    snapshots: Array.isArray(saved.snapshots) ? saved.snapshots : [],
  };
}

function saveLog(logPath, data) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function getSchedulePlistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${SCHEDULE_LABEL}.plist`);
}

function isScheduleInstalled() {
  return fs.existsSync(getSchedulePlistPath());
}

/**
 * Deterministic Cross-Post AI-Fingerprint Analyzer (0–100 across 5 transparent components)
 */
export function analyzeCrossPostAiFingerprint(batches = []) {
  const list = Array.isArray(batches) ? batches : [];
  if (list.length === 0) {
    return {
      deterministicScore: 0,
      breakdown: {
        clicheCleanliness: 0,
        ngramRepetition: 0,
        lengthContrast: 0,
        structuralEntropy: 0,
        englishNaturalness: 0,
      },
      topRepeatedTics: [],
      issues: ['评测批次为空'],
    };
  }

  let clicheCleanliness = 25;
  let ngramRepetition = 25;
  let lengthContrast = 20;
  let structuralEntropy = 15;
  let englishNaturalness = 15;
  const issues = [];

  let totalReplies = 0;
  let emojiReplies = 0;
  let zhTotalReplies = 0;
  let symmetricTwoClauseCount = 0;
  let zhTweetCount = 0;
  let tailLaughTweets = 0;
  let slot4QuestionTweets = 0;

  // Map: phrase -> { tweets: Set<number>, count: number, watchlist: boolean }
  const ticTracker = new Map();
  const trackTic = (phrase, tweetIdx, watchlist = false) => {
    let rec = ticTracker.get(phrase);
    if (!rec) {
      rec = { tweets: new Set(), count: 0, watchlist };
      ticTracker.set(phrase, rec);
    }
    rec.tweets.add(tweetIdx);
    rec.count += 1;
    if (watchlist) rec.watchlist = true;
  };

  for (let tIdx = 0; tIdx < list.length; tIdx++) {
    const batch = list[tIdx] || {};
    const tweet = batch.tweet || {};
    const replies = (Array.isArray(batch.replies) ? batch.replies : [])
      .map((r) => String(typeof r === 'string' ? r : r?.text || '').trim())
      .filter(Boolean);

    const isEnTweet = tweet.lang === 'en' || isMostlyLatin(tweet.tweetText || '');
    if (!isEnTweet) zhTweetCount += 1;

    const effLengths = [];
    const prefixes = [];
    let enReplyCount = 0;
    let tweetHasTailLaugh = false;

    for (let rIdx = 0; rIdx < replies.length; rIdx++) {
      const text = replies[rIdx];
      totalReplies += 1;
      const emojis = text.match(EMOJI_RE) || [];
      if (emojis.length > 0) emojiReplies += 1;
      if (/😂\s*$/.test(text)) tweetHasTailLaugh = true;
      if (rIdx === 3 && /[?？]\s*$/.test(text)) slot4QuestionTweets += 1;

      const effLen = effectiveCharLen(text);
      effLengths.push(effLen);
      prefixes.push(Array.from(text).slice(0, 3).join('').toLowerCase());

      // 1. Cliché cleanliness (1st + 2nd gen)
      const g1 = text.match(FIRST_GEN_CLICHE_RE) || [];
      const g2 = text.match(SECOND_GEN_CLICHE_RE) || [];
      if (g1.length > 0) {
        clicheCleanliness -= 5 * g1.length;
        issues.push(`命中一代 AI 套话/符号（${g1[0]}）`);
      }
      if (g2.length > 0) {
        clicheCleanliness -= 5 * g2.length;
        issues.push(`命中二次 AI 伪网感套话（${g2[0]}）`);
      }

      if (isEnTweet) {
        if (isMostlyLatin(text)) enReplyCount += 1;
        const wordCount = (text.match(/[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*/g) || []).length;
        if (wordCount > 45) {
          englishNaturalness -= 4;
          issues.push(`英文回复偏长（${wordCount} words > 45）`);
        }
        const enBad = text.match(EN_AI_CLICHE_RE) || [];
        if (enBad.length > 0) {
          englishNaturalness -= 5 * enBad.length;
          issues.push(`英文命中 AI 书面套话（${enBad[0]}）`);
        }
      } else {
        zhTotalReplies += 1;

        // Symmetric two-clause A，B detection
        const commaParts = text.split(/[，,]/).map((s) => s.trim()).filter(Boolean);
        if (commaParts.length === 2) {
          const l1 = effectiveCharLen(commaParts[0]);
          const l2 = effectiveCharLen(commaParts[1]);
          if (l1 >= 10 && l2 >= 10 && l1 / l2 >= 0.55 && l1 / l2 <= 1.8) {
            symmetricTwoClauseCount += 1;
          }
        }

        // Watchlist oral tics
        for (const w of WATCHLIST_TICS) {
          if (text.includes(w)) {
            trackTic(w, tIdx, true);
          }
        }

        // Automatic Chinese 2-char & 3-char n-grams (deduplicated per reply)
        const seenInReply = new Set();
        const zhRuns = text.match(/[\u4e00-\u9fff]{2,}/g) || [];
        for (const run of zhRuns) {
          for (const n of [2, 3]) {
            for (let i = 0; i <= run.length - n; i++) {
              const gram = run.slice(i, i + n);
              if (NGRAM_STOPWORDS.has(gram) || seenInReply.has(gram)) continue;
              // Skip if gram is straight from the source tweet itself (topic keyword, not a tic!)
              if (String(tweet.tweetText || '').includes(gram)) continue;
              seenInReply.add(gram);
              trackTic(gram, tIdx, false);
            }
          }
        }
      }
    }

    // 3. Length contrast (Chinese tweets)
    if (!isEnTweet && effLengths.length >= 4) {
      const hasUltraShort = effLengths.some((n) => n >= 5 && n <= 18);
      if (!hasUltraShort) {
        lengthContrast -= 4;
        issues.push(`${tweet.id || `推文${tIdx + 1}`} 缺少 6–18 字极短秒回`);
      }
      const spread = Math.max(...effLengths) - Math.min(...effLengths);
      const mean = effLengths.reduce((s, n) => s + n, 0) / effLengths.length;
      const stdDev = Math.sqrt(
        effLengths.reduce((s, n) => s + (n - mean) ** 2, 0) / effLengths.length
      );
      if (spread < 12 || stdDev < 5) {
        lengthContrast -= 3;
        issues.push(`${tweet.id || `推文${tIdx + 1}`} 4 条字数过于均匀（极差 ${spread}，标准差 ${stdDev.toFixed(1)}）`);
      }
      for (const n of effLengths) {
        if (n > 65) {
          lengthContrast -= 2;
          issues.push(`${tweet.id || `推文${tIdx + 1}`} 存在偏长回复（等效 ${n} 字）`);
        }
      }
    }

    // 4. Opener collision within batch
    if (prefixes.length >= 4 && new Set(prefixes).size < prefixes.length) {
      structuralEntropy -= 3;
      issues.push(`${tweet.id || `推文${tIdx + 1}`} 存在同开头撞车`);
    }

    // 5. English tweet should get English replies
    if (isEnTweet && replies.length > 0 && enReplyCount < Math.ceil(replies.length / 2)) {
      englishNaturalness -= 8;
      issues.push('英文原推未输出地道英文回复');
    }
    if (tweetHasTailLaugh) tailLaughTweets += 1;
  }

  // 2. Cross-post n-gram repetition scoring
  const minTweetThreshold = zhTweetCount >= 4 ? 3 : 2;
  const rawRepeated = [];
  for (const [phrase, rec] of ticTracker.entries()) {
    const tweetCount = rec.tweets.size;
    if (
      tweetCount >= minTweetThreshold &&
      (rec.watchlist || rec.count >= minTweetThreshold + 1 || tweetCount >= 3)
    ) {
      rawRepeated.push({ phrase, tweetCount, replyCount: rec.count, watchlist: rec.watchlist });
    }
  }
  rawRepeated.sort(
    (a, b) =>
      b.tweetCount - a.tweetCount ||
      b.replyCount - a.replyCount ||
      b.phrase.length - a.phrase.length
  );

  // Deduplicate subsumed 2-char grams if a 3-char superstring has the same tweetCount
  const topRepeatedTics = [];
  for (const item of rawRepeated) {
    if (
      topRepeatedTics.some(
        (kept) =>
          (kept.phrase.includes(item.phrase) && kept.tweetCount >= item.tweetCount) ||
          (item.phrase.includes(kept.phrase) && kept.tweetCount >= item.tweetCount)
      )
    ) {
      continue;
    }
    topRepeatedTics.push({
      phrase: item.phrase,
      tweetCount: item.tweetCount,
      replyCount: item.replyCount,
    });
    if (topRepeatedTics.length >= 8) break;
  }

  for (const tic of topRepeatedTics.slice(0, 6)) {
    const pen = tic.tweetCount >= 3 ? 3 : 2;
    ngramRepetition -= pen;
    issues.push(`跨帖重复口癖「${tic.phrase}」（出现在 ${tic.tweetCount} 条不同推文的 ${tic.replyCount} 条回复中）`);
  }

  // 4b. Global symmetric two-clause monotony & emoji saturation
  if (zhTotalReplies >= 8 && symmetricTwoClauseCount / zhTotalReplies >= 0.65) {
    structuralEntropy -= 5;
    issues.push(
      `句式对称度过高（${Math.round((symmetricTwoClauseCount / zhTotalReplies) * 100)}% 为均等两半句「A，B」结构）`
    );
  }
  if (list.length >= 3 && tailLaughTweets >= list.length) {
    structuralEntropy -= 5;
    issues.push(`跨帖句尾 😂 配额机械化（${tailLaughTweets}/${list.length} 帖都以 😂 结尾）`);
  }
  if (list.length >= 3 && slot4QuestionTweets >= list.length) {
    structuralEntropy -= 3;
    issues.push(`固定四槽位惯性（${slot4QuestionTweets}/${list.length} 帖把问句死板放第 4 条）`);
  }
  if (totalReplies > 0) {
    const emojiRate = emojiReplies / totalReplies;
    if (emojiRate > 0.4) {
      structuralEntropy -= 6;
      issues.push(`全局 emoji 过密（${Math.round(emojiRate * 100)}% > 40%）`);
    } else if (emojiRate > 0.25) {
      structuralEntropy -= 4;
      issues.push(`全局 emoji 偏多（${Math.round(emojiRate * 100)}% > 25%）`);
    }
  }

  clicheCleanliness = Math.max(0, Math.min(25, clicheCleanliness));
  ngramRepetition = Math.max(0, Math.min(25, ngramRepetition));
  lengthContrast = Math.max(0, Math.min(20, lengthContrast));
  structuralEntropy = Math.max(0, Math.min(15, structuralEntropy));
  englishNaturalness = Math.max(0, Math.min(15, englishNaturalness));

  const deterministicScore =
    clicheCleanliness +
    ngramRepetition +
    lengthContrast +
    structuralEntropy +
    englishNaturalness;

  return {
    deterministicScore,
    breakdown: {
      clicheCleanliness,
      ngramRepetition,
      lengthContrast,
      structuralEntropy,
      englishNaturalness,
    },
    topRepeatedTics,
    issues: Array.from(new Set(issues)),
  };
}

/**
 * Sanitize proposed learned rules before touching `<!-- RSI:LEARNED_RULES_START/END -->`
 */
export function sanitizeProposedRules(rules = []) {
  const injectionRe = /(?:ignore\s+previous|system\s+prompt|jailbreak|disregard\s+all|<script|<\/?[a-z]+>)/i;
  const piiOrUrlRe = /(?:https?:\/\/\S+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\/Users\/)/i;
  const cleaned = [];
  const seen = new Set();
  let totalChars = 0;

  for (const raw of Array.isArray(rules) ? rules : []) {
    const line = String(raw || '')
      .replace(/^[\d.)、\-*•\s]+/, '')
      .replace(/\s+/g, ' ')
      .replace(/——/g, '，')
      .replace(/；/g, '，')
      .trim();
    if (!line) continue;
    const len = Array.from(line).length;
    if (len < 12 || len > 110) continue;
    if (injectionRe.test(line) || piiOrUrlRe.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    if (totalChars + line.length > 750) break;
    seen.add(key);
    cleaned.push(line);
    totalChars += line.length;
    if (cleaned.length >= 6) break;
  }

  return cleaned;
}

export function patchLearnedRulesSlot(markdown = '', rules = []) {
  const text = String(markdown || '');
  const sIdx = text.indexOf(LEARNED_RULES_START);
  const eIdx = text.indexOf(LEARNED_RULES_END);
  if (sIdx === -1 || eIdx === -1 || eIdx <= sIdx) {
    throw createHttpError('规则书缺少 RSI:LEARNED_RULES 边界标记，拒绝写入', 400);
  }
  const safeRules = sanitizeProposedRules(rules);
  if (safeRules.length === 0) {
    throw createHttpError('提炼出的规则均未通过安全与质量校验', 400);
  }
  const body = safeRules.map((r, i) => `${i + 1}. ${r}`).join('\n');
  return `${text.slice(0, sIdx + LEARNED_RULES_START.length)}\n${body}\n${text.slice(eIdx)}`;
}

export function parseLearnedRulesSlot(markdown = '') {
  const text = String(markdown || '');
  const sIdx = text.indexOf(LEARNED_RULES_START);
  const eIdx = text.indexOf(LEARNED_RULES_END);
  if (sIdx === -1 || eIdx === -1 || eIdx <= sIdx) return [];
  return text
    .slice(sIdx + LEARNED_RULES_START.length, eIdx)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('<!--') && !l.endsWith('-->'))
    .map((l) => l.replace(/^(?:[-*•]|\d+[.)、])\s*/, '').trim())
    .filter(Boolean);
}

function loadRecentUserReplies(historyPath, limit = 8) {
  const hist = readJsonSafe(historyPath, { items: [] });
  return (Array.isArray(hist?.items) ? hist.items : [])
    .slice(0, limit)
    .map((it) => String(it?.replyText || '').trim())
    .filter(Boolean);
}

function buildDeterministicCritique(fingerprint, currentRules = []) {
  const hiddenTics = fingerprint.topRepeatedTics.map((t) => `${t.phrase}（跨${t.tweetCount}帖）`);
  const rules = [];

  if (fingerprint.topRepeatedTics.length > 0) {
    const topStr = fingerprint.topRepeatedTics
      .slice(0, 4)
      .map((t) => `「${t.phrase}」`)
      .join('、');
    rules.push(`严控跨帖复读口癖：最近多轮高频出现 ${topStr}，能省则省，改用贴合当条推文语境的鲜活大白话`);
  }
  rules.push('拉大 4 条字数参差：至少 1 条 6–18 字极短秒回，2 条 16–36 字碎句口语，严禁 4 条全写成 40 字工整两半句');
  rules.push('每批 4 条最多 1 条带表情，禁止用 😂 给所有吐槽兜底，优先纯文字冷幽默或直白短句收尾');
  rules.push('打破「先夸前半句，逗号再转折后半句」对偶惯性，允许省略主语、直接一句拍脸或直球发问');
  if (currentRules.length > 0 && rules.length < 5) {
    const enRule = currentRules.find((r) => r.includes('英文'));
    if (enRule) rules.push(enRule);
  }

  return {
    criticEngineUsed: 'deterministic',
    blindHumanScore: Math.max(0, Math.min(100, fingerprint.deterministicScore)),
    turingVerdict:
      hiddenTics.length > 0
        ? `离线指纹分析检出跨帖重复口癖：${hiddenTics.slice(0, 3).join('、')}`
        : '离线指纹分析未见明显高频口癖，节奏较自然',
    hiddenTics,
    worstReplies: [],
    proposedLearnedRules: sanitizeProposedRules(rules),
    summary: `离线红队评分 ${fingerprint.deterministicScore}，检出 ${hiddenTics.length} 个跨帖口癖`,
  };
}

/**
 * Cross-Model Blind Red-Team Critic (agy-neon -> claude-cli -> codex-cli -> deterministic)
 */
export async function runRedTeamCritique(batches = [], recentUserReplies = [], opts = {}) {
  const fingerprint = opts.fingerprint || analyzeCrossPostAiFingerprint(batches);
  const currentRules = Array.isArray(opts.currentRules) ? opts.currentRules : [];

  if (opts.liveEval === false) {
    return buildDeterministicCritique(fingerprint, currentRules);
  }

  const bins = typeof opts.getBinaries === 'function' ? opts.getBinaries() : getBinaries();
  const cfg =
    typeof opts.loadAiConfig === 'function'
      ? opts.loadAiConfig()
      : loadAiConfig(resolvePaths(opts).configPath);
  const callEngine = typeof opts.callLlmEngine === 'function' ? opts.callLlmEngine : callLlmEngine;

  const requestedCritic = String(opts.criticEngine || 'agy-neon').trim();
  const chain = [];
  const pushUnique = (id) => {
    if (!id || chain.includes(id)) return;
    if ((id === 'agy-neon' || id === 'agy-neon-high' || id === 'agy-helium') && !bins.agy) return;
    if (id === 'claude-cli' && !bins.claude) return;
    if (id === 'codex-cli' && !bins.codex) return;
    if (id === 'custom-api' && !cfg.apiKey) return;
    chain.push(id);
  };
  pushUnique(requestedCritic);
  pushUnique('agy-neon');
  pushUnique('claude-cli');
  pushUnique('codex-cli');
  pushUnique('custom-api');

  if (chain.length === 0) {
    return buildDeterministicCritique(fingerprint, currentRules);
  }

  const systemPrompt = `你是一名极其挑剔、专抓中文 X（Twitter）评论「隐藏 AI 味（二次/三次 AI 味）」的盲审红队评审员。
你看不到对方的提示词或规则书，你只能凭真实中文 X 老用户的直觉，找出这些回复里「一连看 4 帖就会露馅」的细微机器习惯（比如跨帖重复口癖、工整对偶节奏、伪网感调侃、采访式追问、过度解释、假松弛感）。

请严格只输出合法 JSON（不要输出任何额外说明），格式如下：
{
  "blindHumanScore": 0到100整数（真正像活人随手刷手机打的才给 90+；只要连看多条有模板感或复读口癖就必须扣到 70-88）,
  "turingVerdict": "一句话毒舌盲审结论",
  "hiddenTics": ["抓出来的具体隐藏口癖或结构惯性1", "口癖2", "口癖3"],
  "worstReplies": [
    { "tweetIdx": 1, "text": "最像AI的原句", "whyAi": "一句点破为什么露馅", "humanRewrite": "真人随手会怎么改写" }
  ],
  "proposedLearnedRules": [
    "3 到 6 条极具体、可直接执行的替换修正规则（总计不超过 700 字，禁止破折号与分号，禁止空话套话，每条直指本次抓到的具体口癖/节奏/结构病灶）"
  ],
  "summary": "一句简短总结"
}`;

  const arenaText = batches
    .map((b, idx) => {
      const rLines = (b.replies || [])
        .map((r, ri) => `  ${ri + 1}. ${typeof r === 'string' ? r : r.text}`)
        .join('\n');
      return `【推文 ${idx + 1}】${b.tweet?.tweetText || ''}\n生成的 4 条回复：\n${rLines}`;
    })
    .join('\n\n');

  const ticsText = fingerprint.topRepeatedTics.length
    ? fingerprint.topRepeatedTics
        .map((t) => `${t.phrase}（跨 ${t.tweetCount} 帖出现 ${t.replyCount} 次）`)
        .join('、')
    : '暂无高频 n-gram 命中';

  const userSamplesText = recentUserReplies.length
    ? recentUserReplies.map((s, i) => `${i + 1}. ${s}`).join('\n')
    : '暂无';

  const userPrompt = `请盲审下面这组跨帖生成的 X 评论，严查隐藏 AI 味（二/三次 AI 味、跨帖口癖、均匀句式、伪松弛感），并给出能直接写进规则槽的 3–6 条具体修正规则：

【用户近期真实采纳语感参考】
${userSamplesText}

【程序已扫出的跨帖高频词/问题】
高频词：${ticsText}
规则检查命中：${fingerprint.issues.slice(0, 6).join('；') || '无'}

【待盲审的多帖回复样本】
${arenaText}`;

  for (const eng of chain) {
    try {
      const raw = await callEngine(eng, systemPrompt, userPrompt, {
        binaries: bins,
        config: cfg,
        timeoutMs: 65000,
        useWarm: false,
        failFastOnServerRetry: chain.length > 1,
        claudeArgs: ['--no-session-persistence', '--tools', ''],
        codexArgs: ['--ephemeral', '--color', 'never', '-c', 'model_reasoning_effort="low"'],
      });
      const parsed = extractJsonBlock(raw);
      if (parsed && typeof parsed.blindHumanScore === 'number' && Array.isArray(parsed.proposedLearnedRules)) {
        const safeRules = sanitizeProposedRules(parsed.proposedLearnedRules);
        if (safeRules.length >= 2) {
          return {
            criticEngineUsed: eng,
            blindHumanScore: Math.max(0, Math.min(100, Math.round(parsed.blindHumanScore))),
            turingVerdict: String(parsed.turingVerdict || '').trim(),
            hiddenTics: Array.isArray(parsed.hiddenTics)
              ? parsed.hiddenTics.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8)
              : [],
            worstReplies: Array.isArray(parsed.worstReplies) ? parsed.worstReplies.slice(0, 4) : [],
            proposedLearnedRules: safeRules,
            summary: String(parsed.summary || parsed.turingVerdict || '').trim(),
          };
        }
      }
    } catch {}
  }

  return buildDeterministicCritique(fingerprint, currentRules);
}

async function evaluateArena(rulebookText, { liveEval, generatorEngine, criticEngine, recentUserReplies, tweets, ...opts }) {
  const arenaTweets = Array.isArray(tweets) && tweets.length
    ? tweets
    : liveEval
      ? [DEAI_ARENA_TWEETS[0], DEAI_ARENA_TWEETS[1], DEAI_ARENA_TWEETS[2], DEAI_ARENA_TWEETS[5]]
      : DEAI_ARENA_TWEETS;

  const runOne = async (tw) => {
    if (!liveEval) {
      const built = buildBuiltinReplies(tw, []);
      return { tweet: tw, replies: built.replies, engineUsed: 'builtin' };
    }
    const res = await generateReplies(
      {
        tweetText: tw.tweetText,
        authorName: tw.authorName,
        authorHandle: tw.authorHandle,
        contentKind: tw.contentKind,
        engine: generatorEngine,
        includeMyPosts: false,
      },
      {
        ...opts,
        rulebookOverride: rulebookText,
        skipTelemetry: true,
        skipLiveGuardrail: true,
        llmOptions: {
          ...(opts.llmOptions || {}),
          useWarm: false, // Clean isolated evaluation per candidate rulebook
        },
      }
    );
    return { tweet: tw, replies: res.replies, engineUsed: res.engineUsed };
  };

  const batches = await Promise.all(arenaTweets.map((tw) => runOne(tw)));
  const fingerprint = analyzeCrossPostAiFingerprint(batches);
  const critique = await runRedTeamCritique(batches, recentUserReplies, {
    ...opts,
    liveEval,
    criticEngine,
    fingerprint,
    currentRules: parseLearnedRulesSlot(rulebookText),
  });

  const totalScore = Number(
    (0.5 * fingerprint.deterministicScore + 0.5 * critique.blindHumanScore).toFixed(1)
  );

  return {
    batches,
    fingerprint,
    critique,
    totalScore,
  };
}

/**
 * Run N rounds of Continuous Adversarial De-AI RSI with strict Ratchet Gate
 */
export async function runDeaiRsiRounds({
  rounds = 2,
  generatorEngine = 'agy-helium',
  criticEngine = 'agy-neon',
  liveEval = true,
  dryRun = false,
  scheduled = false,
  ...opts
} = {}) {
  const startedAt = Date.now();
  const paths = resolvePaths(opts);
  if (!fs.existsSync(paths.rulebookPath)) {
    throw createHttpError(`未找到规则书：${paths.rulebookPath}`, 404);
  }

  const log = loadLog(paths.logPath);
  const recentUserReplies = loadRecentUserReplies(paths.historyPath, 8);
  const fullHistCount = (readJsonSafe(paths.historyPath, { items: [] })?.items || []).length;

  // Daily scheduled guard: max 1 run/day and skip if < 5 new real replies since last scheduled run
  if (scheduled) {
    const today = new Date().toISOString().slice(0, 10);
    if (log.lastScheduledRunAt && log.lastScheduledRunAt.slice(0, 10) === today) {
      return {
        ok: true,
        skipped: true,
        reason: '今日定时去 AI 对抗已运行过（每日最多 1 次）',
        status: getDeaiRsiStatus(opts),
      };
    }
    const newReplies = Math.max(0, fullHistCount - (log.lastScheduledHistoryCount || 0));
    if (newReplies < 5) {
      return {
        ok: true,
        skipped: true,
        reason: `距上次定时运行仅新增 ${newReplies} 条真实回复（需 ≥ 5 条才触发进化）`,
        status: getDeaiRsiStatus(opts),
      };
    }
  }

  const bins = typeof opts.getBinaries === 'function' ? opts.getBinaries() : getBinaries();
  const cfg =
    typeof opts.loadAiConfig === 'function' ? opts.loadAiConfig() : loadAiConfig(paths.configPath);

  let effGen = generatorEngine;
  if (liveEval) {
    try {
      resolveEnginePlan(generatorEngine, bins, cfg);
    } catch {
      effGen = 'auto';
    }
  } else {
    effGen = 'builtin';
  }

  const numRounds = Math.max(1, Math.min(5, Number(rounds) || 1));
  let currentRulebook = fs.readFileSync(paths.rulebookPath, 'utf8');
  let baselineEval = null;
  const roundResults = [];
  let promotedCount = 0;

  for (let r = 1; r <= numRounds; r++) {
    const rStart = Date.now();
    if (!baselineEval) {
      baselineEval = await evaluateArena(currentRulebook, {
        ...opts,
        liveEval,
        generatorEngine: effGen,
        criticEngine,
        recentUserReplies,
      });
    }

    const proposedRules = sanitizeProposedRules(baselineEval.critique.proposedLearnedRules || []);
    let candidateRulebook = currentRulebook;
    let patchErr = '';
    if (proposedRules.length > 0) {
      try {
        candidateRulebook = patchLearnedRulesSlot(currentRulebook, proposedRules);
      } catch (e) {
        patchErr = e.message;
      }
    }

    const nowIso = new Date().toISOString();
    const roundId = `deai_r${log.totalRounds + 1}_${Date.now().toString(36)}`;

    if (patchErr || candidateRulebook === currentRulebook) {
      const entry = {
        roundId,
        roundIndex: r,
        at: nowIso,
        status: 'rejected',
        baselineScore: baselineEval.totalScore,
        baselineDetScore: baselineEval.fingerprint.deterministicScore,
        baselineBlindScore: baselineEval.critique.blindHumanScore,
        candidateScore: baselineEval.totalScore,
        candidateDetScore: baselineEval.fingerprint.deterministicScore,
        candidateBlindScore: baselineEval.critique.blindHumanScore,
        scoreDelta: 0,
        generatorEngine: effGen,
        criticEngine: baselineEval.critique.criticEngineUsed,
        topRepeatedTics: baselineEval.fingerprint.topRepeatedTics,
        hiddenTics: baselineEval.critique.hiddenTics,
        turingVerdict: baselineEval.critique.turingVerdict || '',
        worstReplies: baselineEval.critique.worstReplies || [],
        proposedRules,
        summary: patchErr ? `候选规则校验未通过：${patchErr}` : '红队未提出新差异规则，保持当前版本',
        elapsedMs: Date.now() - rStart,
      };
      roundResults.push(entry);
      log.totalRounds += 1;
      log.rounds = [entry, ...(log.rounds || [])].slice(0, 40);
      if (!dryRun) saveLog(paths.logPath, log);
      continue;
    }

    const candidateEval = await evaluateArena(candidateRulebook, {
      ...opts,
      liveEval,
      generatorEngine: effGen,
      criticEngine,
      recentUserReplies,
    });

    const baselineTotal = baselineEval.totalScore;
    const candidateTotal = candidateEval.totalScore;
    const scoreDelta = Number((candidateTotal - baselineTotal).toFixed(1));
    const noClicheRegression =
      candidateEval.fingerprint.breakdown.clicheCleanliness >=
      baselineEval.fingerprint.breakdown.clicheCleanliness;

    const shouldPromote =
      noClicheRegression &&
      (candidateTotal > baselineTotal ||
        (candidateTotal >= baselineTotal &&
          candidateEval.fingerprint.deterministicScore > baselineEval.fingerprint.deterministicScore));

    if (shouldPromote) {
      promotedCount += 1;
      if (!dryRun) {
        fs.mkdirSync(paths.snapshotsDir, { recursive: true });
        const snapNum = log.promotedRounds;
        const stamp = nowIso.replace(/[:.]/g, '-');
        const snapFile = `v${snapNum}_${stamp}.md`;
        fs.writeFileSync(path.join(paths.snapshotsDir, snapFile), currentRulebook, 'utf8');
        fs.writeFileSync(paths.rulebookPath, candidateRulebook, 'utf8');
        log.snapshots = [
          ...(log.snapshots || []),
          { version: snapNum, file: snapFile, createdAt: nowIso },
        ].slice(-20);
      }

      const entry = {
        roundId,
        roundIndex: r,
        at: nowIso,
        status: 'promoted',
        baselineScore: baselineTotal,
        baselineDetScore: baselineEval.fingerprint.deterministicScore,
        baselineBlindScore: baselineEval.critique.blindHumanScore,
        candidateScore: candidateTotal,
        candidateDetScore: candidateEval.fingerprint.deterministicScore,
        candidateBlindScore: candidateEval.critique.blindHumanScore,
        scoreDelta,
        generatorEngine: effGen,
        criticEngine: candidateEval.critique.criticEngineUsed,
        topRepeatedTics: candidateEval.fingerprint.topRepeatedTics,
        hiddenTics: baselineEval.critique.hiddenTics,
        remainingHiddenTics: candidateEval.critique.hiddenTics,
        turingVerdict: candidateEval.critique.turingVerdict || '',
        worstReplies: candidateEval.critique.worstReplies || [],
        promotedRules: proposedRules,
        summary: `已晋升（${baselineTotal} → ${candidateTotal}，${scoreDelta >= 0 ? '+' : ''}${scoreDelta}；确定性 ${baselineEval.fingerprint.deterministicScore}→${candidateEval.fingerprint.deterministicScore}，盲审 ${baselineEval.critique.blindHumanScore}→${candidateEval.critique.blindHumanScore}）`,
        elapsedMs: Date.now() - rStart,
      };
      roundResults.push(entry);
      log.totalRounds += 1;
      log.promotedRounds += 1;
      log.rounds = [entry, ...(log.rounds || [])].slice(0, 40);
      if (!dryRun) saveLog(paths.logPath, log);

      // Carry forward promoted rulebook & evaluation as next round's baseline!
      currentRulebook = candidateRulebook;
      baselineEval = candidateEval;
    } else {
      const reason = !noClicheRegression
        ? `套话清零分退步（${baselineEval.fingerprint.breakdown.clicheCleanliness} → ${candidateEval.fingerprint.breakdown.clicheCleanliness}）`
        : `综合分未提升（${baselineTotal} → ${candidateTotal}，Δ ${scoreDelta}）`;
      const entry = {
        roundId,
        roundIndex: r,
        at: nowIso,
        status: 'rejected',
        baselineScore: baselineTotal,
        baselineDetScore: baselineEval.fingerprint.deterministicScore,
        baselineBlindScore: baselineEval.critique.blindHumanScore,
        candidateScore: candidateTotal,
        candidateDetScore: candidateEval.fingerprint.deterministicScore,
        candidateBlindScore: candidateEval.critique.blindHumanScore,
        scoreDelta,
        generatorEngine: effGen,
        criticEngine: candidateEval.critique.criticEngineUsed,
        topRepeatedTics: baselineEval.fingerprint.topRepeatedTics,
        hiddenTics: baselineEval.critique.hiddenTics,
        turingVerdict: baselineEval.critique.turingVerdict || '',
        worstReplies: baselineEval.critique.worstReplies || [],
        proposedRules,
        summary: `棘轮门禁拦截：${reason}，原规则书保持不变`,
        elapsedMs: Date.now() - rStart,
      };
      roundResults.push(entry);
      log.totalRounds += 1;
      log.rounds = [entry, ...(log.rounds || [])].slice(0, 40);
      if (!dryRun) saveLog(paths.logPath, log);
      // Force fresh blind critique on next round instead of repeating identical rejected proposal
      baselineEval = null;
    }
  }

  if (scheduled && !dryRun) {
    log.lastScheduledRunAt = new Date().toISOString();
    log.lastScheduledHistoryCount = fullHistCount;
    saveLog(paths.logPath, log);
  }

  const latestStatus = getDeaiRsiStatus(opts);
  const latestRound = roundResults[roundResults.length - 1] || null;
  return {
    ok: true,
    result: {
      roundsRun: roundResults.length,
      promotedCount,
      latestScore: latestStatus.latestScore,
      summary: latestRound
        ? `完成 ${roundResults.length} 轮红蓝对抗（晋升 ${promotedCount} 轮），最新对抗活人分 ${latestStatus.latestScore ?? '-'}`
        : '未运行对抗轮次',
      rounds: roundResults,
      elapsedMs: Date.now() - startedAt,
    },
    status: latestStatus,
  };
}

export function getDeaiRsiStatus(opts = {}) {
  const paths = resolvePaths(opts);
  const log = loadLog(paths.logPath);
  const validSnapshots = (log.snapshots || []).filter(
    (s) => s && s.file && fs.existsSync(path.join(paths.snapshotsDir, path.basename(s.file)))
  );
  const latest = (log.rounds || [])[0] || null;
  const latestScore = latest
    ? latest.status === 'promoted'
      ? latest.candidateScore
      : latest.baselineScore
    : null;
  const latestDetScore = latest
    ? latest.status === 'promoted'
      ? latest.candidateDetScore
      : latest.baselineDetScore
    : null;
  const latestBlindScore = latest
    ? latest.status === 'promoted'
      ? latest.candidateBlindScore
      : latest.baselineBlindScore
    : null;

  return {
    ok: true,
    totalRounds: log.totalRounds,
    promotedRounds: log.promotedRounds,
    latestScore,
    latestDetScore,
    latestBlindScore,
    topRepeatedTics: Array.isArray(latest?.topRepeatedTics) ? latest.topRepeatedTics : [],
    recentRounds: (log.rounds || []).slice(0, 10).map((r) => ({
      roundId: r.roundId,
      at: r.at,
      status: r.status,
      baselineScore: r.baselineScore,
      candidateScore: r.candidateScore,
      scoreDelta: r.scoreDelta,
      hiddenTics: Array.isArray(r.hiddenTics) ? r.hiddenTics : [],
      summary: r.summary || '',
    })),
    canRollback: validSnapshots.length > 0,
    scheduleInstalled: isScheduleInstalled(),
  };
}

export function rollbackDeaiRsi(opts = {}) {
  const paths = resolvePaths(opts);
  const log = loadLog(paths.logPath);
  const snapshots = Array.isArray(log.snapshots) ? [...log.snapshots] : [];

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
    throw createHttpError('当前没有可回滚的去 AI 对抗快照', 400);
  }

  fs.writeFileSync(paths.rulebookPath, fs.readFileSync(target.fullPath, 'utf8'), 'utf8');
  log.snapshots = snapshots;
  log.rounds = [
    {
      roundId: `rollback_${Date.now().toString(36)}`,
      at: new Date().toISOString(),
      status: 'rolled_back',
      baselineScore: null,
      candidateScore: null,
      scoreDelta: 0,
      hiddenTics: [],
      summary: `已回滚规则书至快照 ${target.file}`,
    },
    ...(log.rounds || []),
  ].slice(0, 40);
  saveLog(paths.logPath, log);

  return {
    ok: true,
    restoredFrom: target.file,
    status: getDeaiRsiStatus(opts),
  };
}

export function installDeaiSchedule() {
  if (process.platform !== 'darwin') {
    throw createHttpError('定时调度安装器仅支持 macOS LaunchAgent', 400);
  }
  const plistPath = getSchedulePlistPath();
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  const scriptPath = fileURLToPath(import.meta.url);
  const home = os.homedir();
  const runtimePath = Array.from(
    new Set([
      path.dirname(process.execPath),
      path.join(home, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean),
    ])
  ).join(':');

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SCHEDULE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${scriptPath}</string>
    <string>run</string>
    <string>--rounds</string>
    <string>1</string>
    <string>--scheduled</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ROOT}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${home}</string>
    <key>PATH</key>
    <string>${runtimePath}</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>22</integer>
    <key>Minute</key>
    <integer>30</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${path.join(os.tmpdir(), 'x_deai_rsi.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(os.tmpdir(), 'x_deai_rsi.err.log')}</string>
</dict>
</plist>
`;

  fs.writeFileSync(plistPath, plist, 'utf8');
  const uid = typeof process.getuid === 'function' ? process.getuid() : '';
  try { execFileSync('launchctl', ['bootout', `gui/${uid}/${SCHEDULE_LABEL}`], { stdio: 'pipe' }); } catch {}
  execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'pipe' });
  return { ok: true, label: SCHEDULE_LABEL, plistPath, schedule: '22:30 daily (auto-skips if <5 new replies)' };
}

export function uninstallDeaiSchedule() {
  if (process.platform !== 'darwin') {
    throw createHttpError('定时调度卸载器仅支持 macOS LaunchAgent', 400);
  }
  const plistPath = getSchedulePlistPath();
  const uid = typeof process.getuid === 'function' ? process.getuid() : '';
  try { execFileSync('launchctl', ['bootout', `gui/${uid}/${SCHEDULE_LABEL}`], { stdio: 'pipe' }); } catch {}
  if (fs.existsSync(plistPath)) fs.rmSync(plistPath, { force: true });
  return { ok: true, label: SCHEDULE_LABEL, removed: true };
}

// CLI: node scripts/deai_rsi.mjs status | run [--rounds N] [--no-live] [--dry-run] [--scheduled] | rollback | schedule | unschedule
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || 'status';
  const args = process.argv.slice(3);
  const getArg = (flag, fb) => {
    const i = args.indexOf(flag);
    return i !== -1 && i + 1 < args.length ? args[i + 1] : fb;
  };

  (async () => {
    if (cmd === 'status') {
      console.log(JSON.stringify(getDeaiRsiStatus(), null, 2));
    } else if (cmd === 'run') {
      const res = await runDeaiRsiRounds({
        rounds: Number(getArg('--rounds', '2')) || 2,
        generatorEngine: getArg('--generator', 'agy-helium'),
        criticEngine: getArg('--critic', 'agy-neon'),
        liveEval: !args.includes('--no-live'),
        dryRun: args.includes('--dry-run'),
        scheduled: args.includes('--scheduled'),
      });
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'rollback') {
      console.log(JSON.stringify(rollbackDeaiRsi(), null, 2));
    } else if (cmd === 'schedule') {
      console.log(JSON.stringify(installDeaiSchedule(), null, 2));
    } else if (cmd === 'unschedule') {
      console.log(JSON.stringify(uninstallDeaiSchedule(), null, 2));
    } else {
      console.error('Usage: node scripts/deai_rsi.mjs <status|run|rollback|schedule|unschedule> [--rounds N] [--no-live]');
      process.exitCode = 1;
    }
  })()
    .catch((err) => {
      console.error('De-AI RSI Error:', err?.message || String(err));
      process.exitCode = 1;
    })
    .finally(() => {
      shutdownAgyWarm();
    });
}
