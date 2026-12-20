#!/usr/bin/env node
/**
 * X Reply Copilot — Core Reply Generation Engine (Standalone Open-Source Edition)
 * - Comment-only v1 (text-only, zero auto-send / auto-like / auto-follow)
 * - Default priority (auto): agy-helium -> agy-neon -> claude-cli -> codex-cli -> custom-api -> builtin
 * - Reads user-editable `rules/persona.md` + `rules/reply_humanizer_zh.md` dynamically from disk
 * - Optional local `posts/` folder context matching (gracefully skipped when absent/empty)
 * - Integrated with RSI live anti-drift guardrail, 0–100 quality scoring, and telemetry logging
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shutdownAgyWarm } from './agy_warm.mjs';
import {
  AI_CONFIG_PATH,
  callLlmEngine,
  extractJsonBlock,
  getBinaries,
  loadAiConfig,
} from './llm_engines.mjs';
import {
  buildLiveRsiGuardrail,
  getRecentAdoptedTexts,
  logGenerationSession,
  scoreRepliesBatch,
} from './reply_rsi.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_POSTS_DIR = path.join(ROOT, 'posts');
const DEFAULT_REPLIES_DIR = path.join(ROOT, 'data', 'replies');
const DEFAULT_PERSONA_PATH = path.join(ROOT, 'rules', 'persona.md');
const DEFAULT_RULEBOOK_PATH = path.join(ROOT, 'rules', 'reply_humanizer_zh.md');

export const VALID_REPLY_ENGINES = Object.freeze([
  'auto',
  'agy-helium',
  'agy-neon',
  'agy-neon-high',
  'claude-cli',
  'codex-cli',
  'custom-api',
  'builtin',
]);

export const DEFAULT_ANGLES = Object.freeze([
  {
    id: 'opt_1',
    angleTitle: '懂梗吐槽 / 接住抛球',
    angleTag: '最容易吸路人赞',
  },
  {
    id: 'opt_2',
    angleTitle: '具体细节 / 站队大实话',
    angleTag: '容易被作者点赞/回复',
  },
  {
    id: 'opt_3',
    angleTitle: '脑洞延展 / 务实同行视角',
    angleTag: '有体感，引发同行共鸣',
  },
  {
    id: 'opt_4',
    angleTitle: '顺手反问 / 极简追问',
    angleTag: '自然、有活人感',
  },
]);

const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'have', 'has', 'are', 'was', 'were',
  'will', 'would', 'could', 'should', 'about', 'into', 'your', 'just', 'like', 'more', 'some',
  'what', 'when', 'where', 'which', 'how', 'why', 'not', 'but', 'all', 'can', 'out', 'you',
  'our', 'their', 'they', 'them', 'been', 'being', 'also', 'than', 'then', 'only', 'very',
  'day', 'days', 'new', 'use', 'using', 'used', 'make', 'made', 'get', 'got', 'one', 'two',
  'http', 'https', 'www', 'com', 'org', 'net', 'status', 'twitter', 'post', 'posts',
  'ai', 'vs', 'to', 'in', 'on', 'of', 'at', 'by', 'is', 'it', 'as', 'be', 'or', 'an', 'no',
]);

const ZH_STOPWORDS = new Set([
  '今天', '昨天', '明天', '刚刚', '最近', '这个', '那个', '什么', '怎么', '为什么', '如何',
  '可以', '就是', '一个', '一些', '我们', '你们', '他们', '自己', '已经', '还是', '但是',
  '因为', '所以', '如果', '虽然', '其实', '真的', '非常', '比较', '直接', '完全', '所有',
  '实测', '真机', '开源', '工具', '长文', '文章', '教程', '避坑', '公开', '实验', '系列',
  '测试', '分享', '一下', '看看', '大家', '感觉', '觉得', '可能', '应该', '需要', '知道',
]);

const ZH_DOMAIN_TERMS = [
  '工作台', '创作者', '互动圈', '富文本', '零依赖', '手搓',
  '上下文', '省上下文', '失忆', '压缩',
  '视频', '动效', '渲染', '字幕', '配音', '翻唱', '音乐', '唇语', '短剧', '剪辑', '剪映', '飞书',
  '盲测', '跑分', '对比', '基准', '显存', '并发', '调度', '分区', '迁移', '吞吐',
  '提示词', '复刻', '爆款', '变现', '副业', '涨粉', '冷启动', '自引用', '增长',
  '前端', '后端', '全栈', '插件', '脚本', '工作流', '多agent', '智能体', '模型',
  '开源协议', '收费', '免费', '免费档', '旗舰', '本地部署', '本地跑',
];

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getLocalDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resolvePaths(opts = {}) {
  const repliesDir = opts.repliesDir || DEFAULT_REPLIES_DIR;
  return {
    configPath: opts.configPath || AI_CONFIG_PATH,
    postsDir: opts.postsDir || DEFAULT_POSTS_DIR,
    repliesDir,
    historyPath: opts.historyPath || path.join(repliesDir, 'history.json'),
    statsPath: opts.statsPath || path.join(repliesDir, 'stats.json'),
    personaPath: opts.personaPath || DEFAULT_PERSONA_PATH,
    rulebookPath: opts.rulebookPath || DEFAULT_RULEBOOK_PATH,
  };
}

function readTextFileSafe(filePath, maxLen = 8000) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    return fs.readFileSync(filePath, 'utf8').slice(0, maxLen);
  } catch {
    return '';
  }
}

function getRuleCacheKey(rulebookPath, personaPath) {
  const parts = [];
  for (const [tag, fp] of [['humanizer', rulebookPath], ['persona', personaPath]]) {
    try {
      const stat = fs.statSync(fp);
      parts.push(`${tag}:${Math.trunc(stat.mtimeMs)}:${stat.size}`);
    } catch {
      parts.push(`${tag}:missing`);
    }
  }
  return parts.join('|');
}

function getBins(opts = {}) {
  return typeof opts.getBinaries === 'function' ? opts.getBinaries() : getBinaries();
}

function getCfg(opts = {}) {
  const { configPath } = resolvePaths(opts);
  return typeof opts.loadAiConfig === 'function' ? opts.loadAiConfig() : loadAiConfig(configPath);
}

export function loadDailyStats(opts = {}) {
  const { statsPath } = resolvePaths(opts);
  const today = getLocalDateStr();
  if (!fs.existsSync(statsPath)) {
    return { date: today, dailyCommentsDone: 0 };
  }
  try {
    const saved = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
    if (saved?.date !== today) {
      return { date: today, dailyCommentsDone: 0 };
    }
    return {
      date: today,
      dailyCommentsDone: Math.max(0, Number(saved.dailyCommentsDone) || 0),
    };
  } catch {
    return { date: today, dailyCommentsDone: 0 };
  }
}

function saveDailyStats(nextCount, opts = {}) {
  const { statsPath } = resolvePaths(opts);
  fs.mkdirSync(path.dirname(statsPath), { recursive: true });
  const data = {
    date: getLocalDateStr(),
    dailyCommentsDone: Math.max(0, Number(nextCount) || 0),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(statsPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return data;
}

export function getRecommendedEngine(bins, cfg) {
  if (bins?.agy) return 'agy-helium';
  if (bins?.claude) return 'claude-cli';
  if (bins?.codex) return 'codex-cli';
  if (cfg?.apiKey) return 'custom-api';
  return 'builtin';
}

export function resolveAutoChain(bins, cfg) {
  const chain = [];
  if (bins?.agy) {
    chain.push('agy-helium');
    chain.push('agy-neon');
  }
  if (bins?.claude) chain.push('claude-cli');
  if (bins?.codex) chain.push('codex-cli');
  if (cfg?.apiKey) chain.push('custom-api');
  chain.push('builtin');
  return chain;
}

export function resolveEnginePlan(requestedEngine, bins, cfg) {
  const req = String(requestedEngine || '').trim();
  const savedDefault = VALID_REPLY_ENGINES.includes(cfg?.replyDefaultEngine)
    ? cfg.replyDefaultEngine
    : 'auto';
  const effective = req || savedDefault;

  if (!VALID_REPLY_ENGINES.includes(effective)) {
    throw createHttpError(
      `不支持的引擎 "${effective}"，可选值：${VALID_REPLY_ENGINES.join(' / ')}`,
      400
    );
  }

  if (effective === 'auto') {
    return {
      mode: 'auto',
      requested: 'auto',
      candidates: resolveAutoChain(bins, cfg),
    };
  }

  if ((effective === 'agy-helium' || effective === 'agy-neon' || effective === 'agy-neon-high') && !bins?.agy) {
    throw createHttpError(
      '本机未检测到 agy CLI，请先安装登录 Antigravity CLI，或切换为「自动优先 / Claude CLI / Codex CLI / 自定义 API / 内置极速」。',
      400
    );
  }
  if (effective === 'claude-cli' && !bins?.claude) {
    throw createHttpError(
      '本机未检测到 claude CLI，请先安装登录 Claude Code，或切换为「自动优先 / Codex CLI / 自定义 API / 内置极速」。',
      400
    );
  }
  if (effective === 'codex-cli' && !bins?.codex) {
    throw createHttpError(
      '本机未检测到 codex CLI，请先安装登录 Codex CLI，或切换为「自动优先 / Claude CLI / 自定义 API / 内置极速」。',
      400
    );
  }
  if (effective === 'custom-api' && !cfg?.apiKey) {
    throw createHttpError(
      '尚未配置自定义 API Key，请先点击右上角「⚙️」填写 Base URL / Model / API Key，或切换为本机 CLI。',
      400
    );
  }

  return {
    mode: 'explicit',
    requested: effective,
    candidates: [effective],
  };
}

/**
 * Optional local posts indexing (gracefully returns [] when posts/ is absent or empty)
 */
export function indexMyPosts(opts = {}) {
  const { postsDir } = resolvePaths(opts);
  if (!postsDir || !fs.existsSync(postsDir)) return [];

  const byId = new Map();
  const indexPath = path.join(postsDir, 'index.json');
  if (fs.existsSync(indexPath)) {
    try {
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      for (const p of idx.posts || []) {
        if (!p || !p.id) continue;
        byId.set(p.id, {
          id: p.id,
          day: Number(p.day) || null,
          date: p.date || '',
          shortTitle: p.shortTitle || '',
          articleTitle: p.articleTitle || '',
          category: p.category || '',
          series: p.series || '',
          status: p.status || '',
          xUrl: p.xUrl || '',
          tags: Array.isArray(p.tags) ? p.tags : [],
          coverSubZh: '',
          coverSubEn: '',
          teaser: '',
        });
      }
    } catch {}
  }

  let dirs = [];
  try {
    dirs = fs.readdirSync(postsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {}
  for (const d of dirs) {
    const metaPath = path.join(postsDir, d.name, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (!meta || meta.type === 'short-post') continue;
      const id = meta.id || d.name;
      const prev = byId.get(id) || {};
      byId.set(id, {
        id,
        day: Number(meta.day) || prev.day || null,
        date: meta.date || prev.date || '',
        shortTitle: meta.shortTitle || prev.shortTitle || '',
        articleTitle: meta.articleTitle || prev.articleTitle || '',
        category: meta.category || prev.category || '',
        series: meta.series || prev.series || '',
        status: meta.status || prev.status || '',
        xUrl: meta.xUrl || prev.xUrl || '',
        tags: Array.isArray(meta.tags) ? meta.tags : (prev.tags || []),
        coverSubZh: meta.cover?.subZh || meta.coverSubtitle || '',
        coverSubEn: meta.cover?.subEn || meta.coverSubtitleEn || '',
        teaser: Array.isArray(meta.teasers) && meta.teasers[0] ? String(meta.teasers[0]).slice(0, 220) : '',
      });
    } catch {}
  }

  const posts = Array.from(byId.values()).map((p) => {
    const searchable = [
      p.shortTitle,
      p.articleTitle,
      p.category,
      p.series,
      p.coverSubZh,
      p.coverSubEn,
      ...(p.tags || []),
    ].join(' ');
    return {
      ...p,
      keywords: extractKeywords(searchable),
    };
  });

  posts.sort((a, b) => (b.day || 0) - (a.day || 0) || b.id.localeCompare(a.id));
  return posts;
}

export function extractKeywords(text = '') {
  const raw = String(text || '');
  const lower = raw.toLowerCase();
  const terms = new Map();

  const enMatches = lower.match(/[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*/g) || [];
  for (const tok of enMatches) {
    if (tok.length < 2 || EN_STOPWORDS.has(tok)) continue;
    const weight = tok.length >= 4 || tok.includes('-') ? 3 : 2;
    terms.set(tok, Math.max(terms.get(tok) || 0, weight));
    if (tok.includes('-')) {
      for (const part of tok.split('-')) {
        if (part.length >= 3 && !EN_STOPWORDS.has(part)) {
          terms.set(part, Math.max(terms.get(part) || 0, 2));
        }
      }
    }
  }

  for (const term of ZH_DOMAIN_TERMS) {
    if (lower.includes(term.toLowerCase())) {
      terms.set(term, Math.max(terms.get(term) || 0, 2.5));
    }
  }

  const zhRuns = raw.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const run of zhRuns) {
    if (run.length <= 4 && !ZH_STOPWORDS.has(run)) {
      terms.set(run, Math.max(terms.get(run) || 0, 1.5));
    }
    for (let i = 0; i <= run.length - 2; i++) {
      const bi = run.slice(i, i + 2);
      if (!ZH_STOPWORDS.has(bi)) {
        terms.set(bi, Math.max(terms.get(bi) || 0, 1));
      }
    }
  }

  return terms;
}

export function matchRelevantMyPosts(queryText = '', posts = [], limit = 2) {
  const cleanQuery = String(queryText || '').trim();
  if (!cleanQuery || !Array.isArray(posts) || posts.length === 0) return [];

  const qLower = cleanQuery.toLowerCase();
  const qTerms = extractKeywords(cleanQuery);
  const scored = [];

  for (const post of posts) {
    const pKeywords = post.keywords instanceof Map ? post.keywords : extractKeywords(
      `${post.shortTitle || ''} ${post.articleTitle || ''} ${post.category || ''}`
    );

    const matchedTerms = [];
    for (const [term, pWeight] of pKeywords.entries()) {
      const isAscii = /^[a-z0-9.-]+$/.test(term);
      let hit = false;
      if (isAscii) {
        if (qTerms.has(term)) {
          hit = true;
        } else if (term.length >= 4) {
          const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(qLower)) {
            hit = true;
          }
        }
      } else if (qTerms.has(term) || (term.length >= 2 && qLower.includes(term.toLowerCase()))) {
        if (term.length >= 2 && !ZH_STOPWORDS.has(term)) {
          hit = true;
        }
      }

      if (hit) matchedTerms.push({ term, weight: pWeight });
    }

    matchedTerms.sort((a, b) => b.weight - a.weight || b.term.length - a.term.length);
    const deduped = [];
    for (const m of matchedTerms) {
      if (deduped.some((d) => d.term.includes(m.term) && d.term !== m.term)) continue;
      deduped.push(m);
    }

    const strongScore = deduped.reduce((sum, item) => sum + item.weight, 0);
    if (strongScore >= 2.5) {
      scored.push({
        post,
        score: strongScore,
        terms: deduped.map((d) => d.term).slice(0, 4),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || (b.post.day || 0) - (a.post.day || 0));

  return scored.slice(0, limit).map(({ post, terms }) => ({
    id: post.id,
    day: post.day || null,
    title: post.articleTitle || post.shortTitle || post.id,
    reason: `命中关键词：${terms.join('、')}`,
    _summary: [
      post.day ? `Day ${post.day}` : '',
      post.articleTitle || post.shortTitle,
      post.coverSubZh ? `（${post.coverSubZh}）` : '',
    ].filter(Boolean).join(' '),
  }));
}

export function getReplyCopilotStatus(opts = {}) {
  const bins = getBins(opts);
  const cfg = getCfg(opts);
  const stats = loadDailyStats(opts);
  const posts = Array.isArray(opts.posts) ? opts.posts : indexMyPosts(opts);

  const recommendedEngine = getRecommendedEngine(bins, cfg);
  const defaultEngine = VALID_REPLY_ENGINES.includes(cfg.replyDefaultEngine)
    ? cfg.replyDefaultEngine
    : 'auto';

  return {
    ok: true,
    recommendedEngine,
    defaultEngine,
    engines: [
      {
        id: 'auto',
        label: '⚡ 自动优先（Helium / 本机 CLI）',
        available: true,
        desc: '按 agy-helium → agy-neon → claude-cli → codex-cli → custom-api → builtin 依次调用，异常自动无缝降级。',
      },
      {
        id: 'agy-helium',
        label: 'Gemini Helium（极速 · 本机 agy）',
        available: Boolean(bins.agy),
        desc: bins.agy
          ? `已检测到本机 CLI (${path.basename(bins.agy)})，常驻暖机调用 gemini-helium-low（约 7s 极速直出）。`
          : '未检测到本机 agy CLI',
      },
      {
        id: 'agy-neon',
        label: 'Gemini Neon（均衡 · 本机 agy）',
        available: Boolean(bins.agy),
        desc: bins.agy
          ? `已检测到本机 CLI (${path.basename(bins.agy)})，调用 gemini-4-neon-low 均衡生成。`
          : '未检测到本机 agy CLI',
      },
      {
        id: 'agy-neon-high',
        label: 'Gemini Neon High（深度 · 本机 agy）',
        available: Boolean(bins.agy),
        desc: bins.agy
          ? `已检测到本机 CLI (${path.basename(bins.agy)})，调用 gemini-4-neon-high 深度推理。`
          : '未检测到本机 agy CLI',
      },
      {
        id: 'claude-cli',
        label: 'Claude CLI（本机免 Key）',
        available: Boolean(bins.claude),
        desc: bins.claude
          ? `已检测到本机 CLI (${path.basename(bins.claude)})，免配 Key 直出。`
          : '未检测到本机 claude CLI',
      },
      {
        id: 'codex-cli',
        label: 'Codex CLI（本机免 Key）',
        available: Boolean(bins.codex),
        desc: bins.codex
          ? `已检测到本机 CLI (${path.basename(bins.codex)})，免配 Key 直出。`
          : '未检测到本机 codex CLI',
      },
      {
        id: 'custom-api',
        label: `自定义 API (${cfg.model || 'OpenAI 兼容'})`,
        available: Boolean(cfg.apiKey),
        desc: cfg.apiKey
          ? `已配置本地 Key (${cfg.baseUrl})，仅存本地 .gitignore 不上传。`
          : '点击「⚙️」填入 DeepSeek / OpenAI / Ollama 兼容 Key 即可启用。',
      },
      {
        id: 'builtin',
        label: '内置极速规则（0 延迟兜底）',
        available: true,
        desc: '纯本地规则引擎，离线或所有 LLM 不可用时即时生成 4 角度候选。',
      },
    ],
    customConfig: {
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      hasApiKey: Boolean(cfg.apiKey),
    },
    myPostsCount: posts.length,
    dailyCommentsDone: Number(stats.dailyCommentsDone) || 0,
  };
}

export function saveReplyCopilotConfig(
  { baseUrl, model, apiKey, clearApiKey, defaultEngine } = {},
  opts = {}
) {
  const { configPath } = resolvePaths(opts);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const cur = loadAiConfig(configPath);

  const cleanBaseUrl = baseUrl !== undefined ? String(baseUrl).trim() : '';
  const cleanModel = model !== undefined ? String(model).trim() : '';
  const cleanKey = apiKey !== undefined ? String(apiKey).trim() : '';

  let nextApiKey = cur.apiKey || '';
  if (clearApiKey === true) {
    nextApiKey = '';
  } else if (cleanKey && cleanKey !== '********') {
    nextApiKey = cleanKey;
  }

  let nextReplyDefault = VALID_REPLY_ENGINES.includes(cur.replyDefaultEngine)
    ? cur.replyDefaultEngine
    : 'auto';
  if (defaultEngine !== undefined && String(defaultEngine).trim() !== '') {
    const candidate = String(defaultEngine).trim();
    if (!VALID_REPLY_ENGINES.includes(candidate)) {
      throw createHttpError(
        `无效的默认引擎 "${candidate}"，可选值：${VALID_REPLY_ENGINES.join(' / ')}`,
        400
      );
    }
    nextReplyDefault = candidate;
  }

  const next = {
    ...cur,
    baseUrl: cleanBaseUrl || cur.baseUrl,
    model: cleanModel || cur.model,
    apiKey: nextApiKey,
    replyDefaultEngine: nextReplyDefault,
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(configPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return getReplyCopilotStatus({ ...opts, configPath });
}

export function sanitizeReplyText(text = '') {
  let out = String(text || '').trim();
  const pairs = [
    ['"', '"'],
    ['“', '”'],
    ['「', '」'],
    ["'", "'"],
  ];
  for (const [open, close] of pairs) {
    if (out.startsWith(open) && out.endsWith(close) && out.length > 4) {
      const inner = out.slice(open.length, out.length - close.length).trim();
      if (!inner.includes(open) && !inner.includes(close)) {
        out = inner;
      }
    }
  }
  return out.replace(/\r\n/g, '\n').trim();
}

function stripAnsi(text = '') {
  return String(text || '').replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

function findBalancedJsonObjects(text = '') {
  const results = [];
  let inString = false;
  let escape = false;
  let depth = 0;
  let start = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          results.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return results;
}

export function parseReplyJson(rawText = '') {
  const cleaned = stripAnsi(rawText).trim();
  if (!cleaned) return null;

  const candidates = [];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(cleaned)) !== null) {
    candidates.push(m[1].trim());
  }

  const direct = extractJsonBlock(cleaned);
  if (direct && typeof direct === 'object') {
    const norm = normalizeParsedPayload(direct);
    if (norm) return norm;
  }

  for (const block of [...candidates, ...findBalancedJsonObjects(cleaned)]) {
    try {
      const obj = JSON.parse(block);
      const norm = normalizeParsedPayload(obj);
      if (norm) return norm;
    } catch {}
  }

  return null;
}

function normalizeParsedPayload(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const hookAnalysis = String(obj.hookAnalysis || obj.analysis || '').replace(/\s+/g, ' ').trim();
  const rawReplies = Array.isArray(obj.replies) ? obj.replies : [];
  if (!hookAnalysis || hookAnalysis.length < 8 || rawReplies.length < 4) {
    return null;
  }

  const replies = [];
  for (let i = 0; i < Math.min(rawReplies.length, 4); i++) {
    const item = rawReplies[i];
    const def = DEFAULT_ANGLES[i];
    const text = sanitizeReplyText(typeof item === 'string' ? item : item?.text || item?.reply || '');
    if (!text) return null;
    replies.push({
      id: (typeof item === 'object' && item?.id ? String(item.id).trim() : '') || def.id,
      angleTitle:
        (typeof item === 'object' && item?.angleTitle ? String(item.angleTitle).trim() : '') ||
        def.angleTitle,
      angleTag:
        (typeof item === 'object' && item?.angleTag ? String(item.angleTag).trim() : '') ||
        def.angleTag,
      text,
    });
  }

  if (replies.length !== 4) return null;
  return { hookAnalysis, replies };
}

export function compactLongTweetText(rawText = '', maxChars = 6000) {
  const text = String(rawText || '').trim();
  if (text.length <= maxChars) return text;
  const marker = '\n\n[…长文中段略，已完整保留开头钩子、中段干货与结尾结论/提问…]\n\n';
  let headLen;
  let tailLen;
  if (maxChars === 6000) {
    headLen = 3800;
    tailLen = 2000;
  } else {
    const budget = Math.max(20, maxChars - marker.length);
    headLen = Math.floor(budget * 0.65);
    tailLen = Math.max(0, budget - headLen);
  }
  const head = text.slice(0, headLen).trimEnd();
  const tail = tailLen > 0 ? text.slice(text.length - tailLen).trimStart() : '';
  return tail ? `${head}${marker}${tail}` : head;
}

function buildPrompts(input, matchedMyPosts, opts = {}) {
  const { personaPath, rulebookPath } = resolvePaths(opts);
  const personaText =
    readTextFileSafe(personaPath, 1500).trim() ||
    '一线开发者 / AI 工具折腾者，说话直白接地气、像同行在手机上随手留评；绝不在评论里主动报家门。';
  const humanizerGuide =
    typeof opts.rulebookOverride === 'string'
      ? opts.rulebookOverride.slice(0, 10000)
      : readTextFileSafe(rulebookPath, 10000);
  const liveGuardrail = opts.skipLiveGuardrail ? '' : buildLiveRsiGuardrail(opts);

  const systemPrompt = `你是刷 X 的真实同行，说话直白、随手、带点真实生活感和轻微自嘲；绝不在评论里主动报家门，绝不端着当架构师或评委。

【人设锚点】
${personaText}

严格遵守下面这份实时生效的《中文 X 评论区去 AI 味与活人感指南》：
${humanizerGuide}

【生成顺序与硬性约束（最关键）】
1. **先写活人正文 text，再补极简标签**：每条回复先像单手刷手机一样直接写出最像真人的 text，再顺手补 2–6 字的 angleTitle 和简短 angleTag；绝不为了迎合角度标签去硬演固定四件套。
2. **打散顺序与节奏**：4 条必须长短参差（含 1 条 6–18 字随口短评，也有自然展开的口语），但**严禁每帖把短句固定放同一个序号**，也不要把长句全写成「前半句铺垫，后半句结论」工整两半句。
3. **直接、具体、不演段子手**：禁止复读题干再给安全好评，禁止三段式说理与工整对偶，禁止背程序员/知乎过时罐头梗（如拧螺丝、能把人熬秃/逼疯、风扇起飞）；同一帖别连续用同一第一人称起手（别老写我这边/我这台/我现在/反而）。
4. **干净格式与语言**：text 禁止 http/https 链接、禁止首尾引号和全角双引号“”；中文原推用口语中文，纯英文原推默认用具体克制的地道英文（禁用句尾 lol / literally just / so real 装松弛，除非「用户额外指令」另有要求）；angleTitle / angleTag / hookAnalysis 用简洁中文。

【输出格式要求】
必须只输出严格合法的 JSON（不要任何额外说明、Markdown 标题或寒暄），**先输出 replies（且每条先写 text），最后再输出 hookAnalysis**：
{
  "replies": [
    {
      "id": "opt_1",
      "text": "真人单手刷手机随手打出的回复正文",
      "angleTitle": "2-6字极简短签（如：直球吐槽 / 自己体感 / 接梗 / 顺口问）",
      "angleTag": "简短标签（如：活人感强）"
    },
    {
      "id": "opt_2",
      "text": "回复正文（与上条切入点和长短自然错开）",
      "angleTitle": "2-6字短签",
      "angleTag": "简短标签"
    },
    {
      "id": "opt_3",
      "text": "回复正文",
      "angleTitle": "2-6字短签",
      "angleTag": "简短标签"
    },
    {
      "id": "opt_4",
      "text": "回复正文",
      "angleTitle": "2-6字短签",
      "angleTag": "简短标签"
    }
  ],
  "hookAnalysis": "1-2 句大白话中文拆解：点出这条推文为什么容易让人想回、评论切在哪个点最容易拿赞或让作者接话。"
}`;

  const sections = [];
  const rawTweetText = String(input.tweetText || '').trim();
  const isLongForm = input.contentKind === 'article' || rawTweetText.length >= 600;
  if (isLongForm) {
    sections.push(
      '【原推类型】X 长文 / 深度长帖（请重点抓住开头钩子、文中 1-2 个最硬核的具体细节，以及结尾结论/提问）'
    );
  } else if (input.contentKind === 'thread') {
    sections.push('【原推类型】作者连载串（Thread，请结合完整上下文与结尾观点切入）');
  }
  if (input.authorName || input.authorHandle) {
    sections.push(`【原推作者】${[input.authorName, input.authorHandle].filter(Boolean).join(' ')}`);
  }
  sections.push(`【原推正文】\n${compactLongTweetText(rawTweetText, 6000)}`);
  if (input.quotedText && String(input.quotedText).trim()) {
    sections.push(`【引用的原推】\n${String(input.quotedText).trim().slice(0, 900)}`);
  }
  if (input.threadContext && String(input.threadContext).trim()) {
    sections.push(`【上下文前情】\n${String(input.threadContext).trim().slice(0, 800)}`);
  }
  if (input.customHint && String(input.customHint).trim()) {
    sections.push(`【用户额外指令（请优先满足）】\n${String(input.customHint).trim().slice(0, 300)}`);
  }
  if (Array.isArray(matchedMyPosts) && matchedMyPosts.length > 0) {
    const lines = matchedMyPosts.map((p, idx) => `${idx + 1}. ${p._summary || p.title}（${p.reason}）`);
    sections.push(
      `【可选背景参考：我最近自己实测写过的相关帖】\n${lines.join('\n')}\n（仅当某条回复里顺口提一句确实自然加分时才轻描淡写带过；绝不贴链接、绝不硬广、绝不强行每条都提。）`
    );
  }
  if (liveGuardrail) {
    sections.push(`【RSI 动态纠偏提醒（本轮务必遵守）】\n${liveGuardrail}`);
  }

  const rhythmVariants = [
    '把最简短那条（6–18 字）放在第 1 位，其余 3 条长短自然错开，本组可以 0 提问。',
    '第 1 条直接聊具体体感或踩坑细节，把极短随口短评放到第 3 位，别用工整两半句。',
    '把极短随口短评放到第 4 位收尾，前面 3 条自然切入不同具体点，允许 1 条轻带自然情绪或问句。',
    '两条走直球短评（其中 1 条 6–18 字放第 1 或第 3 位），另外两条聊真实日常判断，不要每条都逗号对半开。',
  ];
  let hash = 0;
  for (let i = 0; i < rawTweetText.length; i++) {
    hash = ((hash * 31) + rawTweetText.charCodeAt(i)) >>> 0;
  }
  const rhythmHint = rhythmVariants[hash % rhythmVariants.length];

  const userPrompt = `像平时刷 X 看到这条推文一样，直接写出 4 条真人随手打出来的回复（先写 text，说完就停；本帖节奏：${rhythmHint}），严格只输出 JSON：\n\n${sections.join('\n\n')}`;
  return { systemPrompt, userPrompt };
}

function cleanSnippet(text = '', maxLen = 28) {
  const cleaned = String(text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/@[A-Za-z0-9_]+/g, '')
    .replace(/#\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '这个做法';
  const firstPart = cleaned.split(/[。！？!?\n]/).map((s) => s.trim()).find((s) => s.length >= 4) || cleaned;
  return firstPart.length > maxLen ? `${firstPart.slice(0, maxLen)}…` : firstPart;
}

function detectQuestionTail(text = '') {
  const trimmed = String(text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/@[A-Za-z0-9_]+/g, '')
    .trim();
  const sentences = trimmed
    .split(/(?<=[。！？!?])|\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const lastSentence = sentences[sentences.length - 1] || trimmed;
  const hasQuestion =
    /[?？]\s*$/.test(lastSentence) ||
    /(?:你们|大家|你会|有没有|选哪个|怎么看|怎么选|想听|猜猜|来聊聊|谁试过|是什么|哪一个)/.test(lastSentence);
  const cleanTail = lastSentence.replace(/[?？。！!]+$/, '').trim();
  return {
    hasQuestion,
    tail: cleanTail.length > 26 ? `${cleanTail.slice(0, 26)}…` : (cleanTail || '这个问题'),
  };
}

function detectTopicDomain(text = '') {
  const lower = String(text || '').toLowerCase();
  if (/(claude|codex|cursor|agent|mcp|cli|github|开源|代码|前端|部署|报错|debug|skill)/i.test(lower)) {
    return 'dev-ai';
  }
  if (/(视频|剪辑|渲染|动效|html|mv|配音|字幕|ui|设计|海报|封面|画风)/i.test(lower)) {
    return 'visual-video';
  }
  if (/(涨粉|曝光|长文|变现|副业|独立开发|起号|流量|互动|复盘|写作|内容)/i.test(lower)) {
    return 'growth';
  }
  if (/(模型|跑分|盲测|gpt|gemini|deepseek|token|延迟|显存|benchmark|推理)/i.test(lower)) {
    return 'model';
  }
  return 'general';
}

export function buildBuiltinReplies(input = {}, matchedMyPosts = []) {
  const tweetText = String(input.tweetText || '').trim();
  const quotedText = String(input.quotedText || '').trim();
  const combined = `${tweetText}\n${quotedText}`.trim();
  const customHint = String(input.customHint || '').trim();
  const snippet = cleanSnippet(tweetText, 20);
  const { hasQuestion, tail } = detectQuestionTail(tweetText);
  const domain = detectTopicDomain(combined);

  const isShortCasual =
    tweetText.length <= 65 &&
    !quotedText &&
    input.contentKind !== 'article' &&
    input.contentKind !== 'thread';
  const mentionsBigThree = /(御三家|openai|claude|gemini|google|anthropic)/i.test(combined);
  const matched = Array.isArray(matchedMyPosts) && matchedMyPosts[0] ? matchedMyPosts[0] : null;
  const hintTag = customHint ? `（${customHint.slice(0, 10)}）` : '';

  if (isShortCasual) {
    const hookAnalysis = hasQuestion
      ? '一条直球短问帖，自带立场分歧和玩梗空间。评论越短越脆越好，直接站队、抖厂牌梗或顺手抛个新槽点，最容易吸赞和接出二楼。'
      : '这条短帖信息很聚焦，适合顺着话题补一刀短平快吐槽或抛个轻量追问，别写小作文。';

    if (mentionsBigThree) {
      return {
        hookAnalysis,
        replies: [
          {
            id: 'opt_1',
            angleTitle: '懂圈内梗一刀见血吐槽',
            angleTag: '最容易吸路人赞',
            text: `OpenAI 先发期货等半年，Google 刚用顺手就砍项目，Claude 干活前先给你讲安全伦理 😂${hintTag}`,
          },
          {
            id: 'opt_2',
            angleTitle: '极简站队 / 务实大实话',
            angleTag: '短平快，活人感强',
            text: '先观望，第一代谁买谁当小白鼠',
          },
          {
            id: 'opt_3',
            angleTitle: '脑洞续写 / 具体小画面',
            angleTag: '画面感强，容易被转发',
            text: '最怕买回家还得按月续 Pro 订阅，断费直接躺地板罢工',
          },
          {
            id: 'opt_4',
            angleTitle: '顺手反问抛新槽点',
            angleTag: '容易接出二楼互动',
            text: '要是得配个售后团队常驻，你最敢先买哪家的？',
          },
        ],
      };
    }

    return {
      hookAnalysis,
      replies: [
        {
          id: 'opt_1',
          angleTitle: '懂圈内梗一刀见血吐槽',
          angleTag: '最容易吸路人赞',
          text: `${hasQuestion ? '这题我先举手投观望票' : `看到「${snippet}」一下绷不住了`}，真落到日常用起来全是细节${hintTag}`,
        },
        {
          id: 'opt_2',
          angleTitle: '极简站队 / 务实大实话',
          angleTag: '短平快，活人感强',
          text: hasQuestion ? '先看稳不稳再看快不快，钱包顶不住试错' : '能省事就真香，要折腾半天直接劝退',
        },
        {
          id: 'opt_3',
          angleTitle: '脑洞续写 / 具体小画面',
          angleTag: '有画面感',
          text: '脑子里已经有画面了，看着省十分钟，配环境先搭进去两小时',
        },
        {
          id: 'opt_4',
          angleTitle: '顺手反问抛新槽点',
          angleTag: '自然、有活人感',
          text: hasQuestion ? '你心里其实已经有答案了吧，先说说你站哪边？' : '这波你自己是准备直接上，还是先观望一阵？',
        },
      ],
    };
  }

  const hasNumbers = /\d+(?:\.\d+)?\s*(?:%|倍|秒|分钟|小时|天|万|k|ms|gb|mb|fps|星|行)/i.test(combined);
  const hookAnalysis = [
    hasNumbers
      ? '正文带了具体数据和实操细节，抓其中一个具体点延展或算笔账，比泛泛附和更容易让作者回复。'
      : '这条推文信息量比较实，评论直接切进落地细节或边界条件最容易跳出来。',
    hasQuestion
      ? `结尾留了互动口子（${tail}），直接接这句顺手抛个轻量追问最稳。`
      : '结尾没直接抛问题，补一句同行体感或简短好奇追问，更容易把对话接下去。',
  ].join('');

  const domainMap = {
    'dev-ai': {
      opt1: hasQuestion ? '先开隔离目录保命' : '配完环境又半夜两点了',
      opt2: `把「${snippet}」跑进日常流程少了来回切窗口复制，顺手很多`,
      opt3: '落地最容易翻车的还是版本依赖和长对话失忆，先拿小任务试跑两天',
      opt4: '卡点主要在前期配置还是后面维护？',
    },
    'visual-video': {
      opt1: hasQuestion ? '选不用反复抽卡的' : '最后全在抠字号和对齐上加班',
      opt2: `把「${snippet}」固定成模板后面改文案省掉一大半返工`,
      opt3: '批量出片最容易踩字体回退和时长读不完的坑，质检前置省时间',
      opt4: '单条出片现在压到多久了？',
    },
    growth: {
      opt1: hasQuestion ? '先把能抄作业的发出来' : '光收藏方法论真到动笔还是拖',
      opt2: `冷启动把「${snippet}」这类具体痛点讲透比追热点管用`,
      opt3: '跑正循环最怕半途跑偏主线，更新慢点无所谓，把收藏率稳住更值',
      opt4: '转粉主要靠单篇爆款还是评论区互动？',
    },
    model: {
      opt1: hasQuestion ? '先看速度和出错率' : '新模型出得比我清下载目录还快',
      opt2: `把「${snippet}」拉出来实测，日常主力还是得看稳不稳`,
      opt3: '短提示词看着都行，一塞长上下文差距就出来了，拿高频任务盲测最准',
      opt4: '长上下文里有没有明显掉链子？',
    },
    general: {
      opt1: hasQuestion ? '先拿个小场景试水' : '看着简单上手全是细节',
      opt2: `你提到「${snippet}」这个点落到日常里能少走不少弯路`,
      opt3: '前期门槛不高，能不能长期用下来主要看那几个边界条件',
      opt4: '用下来最超出预期的是哪一块？',
    },
  };

  const base = domainMap[domain] || domainMap.general;
  let opt3Text = base.opt3;
  if (matched) {
    const dayPrefix = matched.day ? `前几天测 Day ${matched.day} 那篇时` : '之前自己测类似方案时';
    opt3Text = `${dayPrefix}也有同感，${base.opt3}`;
  }

  return {
    hookAnalysis,
    replies: [
      {
        id: 'opt_1',
        angleTitle: hasQuestion ? '接结尾问题 + 轻松玩梗' : '接住切口 + 轻松吐槽',
        angleTag: '最容易吸路人赞',
        text: `${base.opt1}${hintTag}`,
      },
      {
        id: 'opt_2',
        angleTitle: '抓具体细节延展',
        angleTag: '容易被作者点赞/回复',
        text: base.opt2,
      },
      {
        id: 'opt_3',
        angleTitle: '务实同行视角',
        angleTag: '有干货感，引发同行共鸣',
        text: opt3Text,
      },
      {
        id: 'opt_4',
        angleTitle: '极简好奇追问',
        angleTag: '自然、有活人感',
        text: base.opt4,
      },
    ],
  };
}

export async function generateReplies(input = {}, opts = {}) {
  const startedAt = Date.now();
  const tweetText = typeof input?.tweetText === 'string' ? input.tweetText.trim() : '';
  if (!tweetText) {
    throw createHttpError('推文内容不能为空（tweetText 必填）', 400);
  }

  const paths = resolvePaths(opts);
  const bins = getBins(opts);
  const cfg = getCfg(opts);
  const plan = resolveEnginePlan(input.engine, bins, cfg);

  const includeMyPosts = input.includeMyPosts !== false;
  const posts = includeMyPosts
    ? (Array.isArray(opts.posts) ? opts.posts : indexMyPosts(opts))
    : [];
  const queryForPosts = [tweetText, input.quotedText || ''].filter(Boolean).join('\n');
  const rawMatched = includeMyPosts ? matchRelevantMyPosts(queryForPosts, posts, 2) : [];
  const matchedMyPosts = rawMatched.map(({ id, day, title, reason }) => ({
    id,
    day,
    title,
    reason,
  }));

  const finalizeResponse = ({ hookAnalysis, replies, engineUsed, fallbackFrom }) => {
    const elapsedMs = Date.now() - startedAt;
    const sessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let recentTexts = [];
    try {
      recentTexts = getRecentAdoptedTexts(opts, 15);
    } catch {}
    const scored = scoreRepliesBatch(replies, recentTexts, {
      tweetText,
      contentKind: input.contentKind || 'tweet',
    });
    const qualityScore = {
      totalScore: scored.totalScore,
      issues: scored.issues,
    };
    if (!opts.skipTelemetry) {
      try {
        logGenerationSession(
          {
            sessionId,
            tweetText,
            authorHandle: input.authorHandle || '',
            tweetUrl: input.tweetUrl || '',
            contentKind: input.contentKind || 'tweet',
            engineUsed,
            fallbackFrom,
            elapsedMs,
            qualityScore,
            replies,
          },
          opts
        );
      } catch {}
    }
    return {
      ok: true,
      sessionId,
      qualityScore,
      hookAnalysis,
      replies,
      matchedMyPosts,
      engineUsed,
      fallbackFrom,
      elapsedMs,
    };
  };

  if (plan.mode === 'explicit' && plan.requested === 'builtin') {
    const built = buildBuiltinReplies(input, rawMatched);
    return finalizeResponse({
      hookAnalysis: built.hookAnalysis,
      replies: built.replies,
      engineUsed: 'builtin',
      fallbackFrom: null,
    });
  }

  const { systemPrompt, userPrompt } = buildPrompts(input, rawMatched, opts);
  const callEngine = typeof opts.callLlmEngine === 'function' ? opts.callLlmEngine : callLlmEngine;
  const failedEngines = [];

  for (let i = 0; i < plan.candidates.length; i++) {
    const candidate = plan.candidates[i];
    const remainingCandidates = plan.candidates.slice(i + 1);
    const hasNextRealLlm = remainingCandidates.some((c) => c !== 'builtin');

    if (candidate === 'builtin') {
      const built = buildBuiltinReplies(input, rawMatched);
      return finalizeResponse({
        hookAnalysis: built.hookAnalysis,
        replies: built.replies,
        engineUsed: 'builtin',
        fallbackFrom: failedEngines.length ? failedEngines.map((f) => f.engine).join(' → ') : null,
      });
    }

    try {
      let defaultTimeout = 65000;
      if (candidate === 'agy-helium') {
        defaultTimeout = plan.mode === 'auto' && hasNextRealLlm ? 35000 : 60000;
      } else if (candidate === 'agy-neon-high') {
        defaultTimeout = 120000;
      } else if (candidate === 'agy-neon') {
        defaultTimeout = plan.mode === 'auto' && hasNextRealLlm ? 45000 : 90000;
      } else if (plan.mode === 'auto' && hasNextRealLlm) {
        defaultTimeout = 20000;
      }
      const llmOpts = {
        binaries: bins,
        config: cfg,
        timeoutMs: opts.timeoutMs || defaultTimeout,
        failFastOnServerRetry: plan.mode === 'auto' && hasNextRealLlm,
        cacheKey: getRuleCacheKey(paths.rulebookPath, paths.personaPath),
        claudeArgs: ['--no-session-persistence', '--tools', ''],
        codexArgs: ['--ephemeral', '--color', 'never', '-c', 'model_reasoning_effort="low"'],
        ...(opts.llmOptions || {}),
      };
      const rawOut = await callEngine(candidate, systemPrompt, userPrompt, llmOpts);
      const parsed = parseReplyJson(rawOut);
      if (!parsed) {
        throw new Error('模型输出未能解析为包含 hookAnalysis 与 4 条 replies 的规范 JSON');
      }
      return finalizeResponse({
        hookAnalysis: parsed.hookAnalysis,
        replies: parsed.replies,
        engineUsed: candidate,
        fallbackFrom: failedEngines.length ? failedEngines.map((f) => f.engine).join(' → ') : null,
      });
    } catch (err) {
      const reason = String(err?.message || err || '未知错误').slice(0, 220);
      if (plan.mode === 'explicit') {
        throw createHttpError(
          `引擎 ${candidate} 生成失败：${reason}（可切换为「自动优先」或其它可用引擎重试）`,
          502
        );
      }
      failedEngines.push({ engine: candidate, reason });
    }
  }

  const built = buildBuiltinReplies(input, rawMatched);
  return finalizeResponse({
    hookAnalysis: built.hookAnalysis,
    replies: built.replies,
    engineUsed: 'builtin',
    fallbackFrom: failedEngines.length ? failedEngines.map((f) => f.engine).join(' → ') : null,
  });
}

export function recordReplyInteraction(
  { authorHandle = '', tweetUrl = '', angleTitle = '', replyText = '', engineUsed = '' } = {},
  opts = {}
) {
  const { historyPath } = resolvePaths(opts);
  fs.mkdirSync(path.dirname(historyPath), { recursive: true });

  let store = { updatedAt: '', items: [] };
  if (fs.existsSync(historyPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
      if (parsed && Array.isArray(parsed.items)) {
        store = parsed;
      }
    } catch {}
  }

  const nowIso = new Date().toISOString();
  const entry = {
    id: `rep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: nowIso,
    authorHandle: String(authorHandle || '').trim(),
    tweetUrl: String(tweetUrl || '').trim(),
    angleTitle: String(angleTitle || '').trim(),
    replyText: String(replyText || '').trim(),
    engineUsed: String(engineUsed || '').trim(),
  };

  store.updatedAt = nowIso;
  store.items = [entry, ...store.items].slice(0, 500);
  fs.writeFileSync(historyPath, JSON.stringify(store, null, 2) + '\n', 'utf8');

  const curStats = loadDailyStats(opts);
  const nextCount = (Number(curStats.dailyCommentsDone) || 0) + 1;
  const saved = saveDailyStats(nextCount, opts);

  return {
    ok: true,
    dailyCommentsDone: saved.dailyCommentsDone,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback = '') => {
    const idx = args.indexOf(flag);
    return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : fallback;
  };
  if (args.includes('--status')) {
    console.log(JSON.stringify(getReplyCopilotStatus(), null, 2));
  } else {
    const tweetText = getArg('--text');
    if (!tweetText) {
      console.error('Usage: node lib/reply_copilot.mjs --text "<tweet>" [--engine auto] [--author "@handle"] [--hint "..."]');
      process.exit(1);
    }
    generateReplies({
      tweetText,
      authorHandle: getArg('--author'),
      engine: getArg('--engine', 'auto'),
      customHint: getArg('--hint'),
      includeMyPosts: !args.includes('--no-my-posts'),
    })
      .then((res) => console.log(JSON.stringify(res, null, 2)))
      .catch((err) => {
        console.error('Error:', err.message);
        process.exitCode = 1;
      })
      .finally(() => {
        shutdownAgyWarm();
      });
  }
}
