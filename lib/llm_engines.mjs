#!/usr/bin/env node
/**
 * Zero-dependency multi-engine LLM adapter for X Reply Copilot:
 *   - agy-helium / agy-neon / agy-neon-high (local Antigravity `agy` CLI with warm pooling)
 *   - claude-cli (local Claude Code CLI)
 *   - codex-cli (local OpenAI Codex CLI)
 *   - custom-api (any OpenAI-compatible HTTP API: DeepSeek, OpenAI, Ollama, OpenRouter, etc.)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { callAgyWarm } from './agy_warm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const AI_DIR = path.join(ROOT, 'data', 'ai');
export const AI_CONFIG_PATH = path.join(AI_DIR, 'config.json');

function getNvmBinDirs() {
  const nvmDir = path.join(os.homedir(), '.nvm', 'versions', 'node');
  if (!fs.existsSync(nvmDir)) return [];
  try {
    return fs
      .readdirSync(nvmDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse()
      .map((v) => path.join(nvmDir, v, 'bin'));
  } catch {
    return [];
  }
}

function findBinary(name, extraDirs = []) {
  const home = os.homedir();
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const searchDirs = [
    ...extraDirs,
    path.join(home, '.local', 'bin'),
    ...pathDirs,
    ...getNvmBinDirs(),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  const seen = new Set();
  for (const dir of searchDirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  return '';
}

export function getBinaries() {
  const agy = findBinary('agy');
  const claude = findBinary('claude');
  const codex = findBinary('codex');
  return { agy, claude, codex };
}

export function loadAiConfig(configPath = AI_CONFIG_PATH) {
  const defaults = {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
    replyDefaultEngine: 'auto',
  };
  if (!fs.existsSync(configPath)) {
    return { ...defaults };
  }
  try {
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return {
      ...saved,
      baseUrl: saved.baseUrl || defaults.baseUrl,
      model: saved.model || defaults.model,
      apiKey: saved.apiKey || '',
      replyDefaultEngine: saved.replyDefaultEngine || defaults.replyDefaultEngine,
    };
  } catch {
    return { ...defaults };
  }
}

function runExecText(bin, args, timeoutMs = 95000, opts = {}) {
  const maxBuffer = 4 * 1024 * 1024;
  const failFastOnServerRetry = Boolean(opts.failFastOnServerRetry);
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const child = spawn(bin, args, {
      cwd: opts.cwd || os.tmpdir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };

    const killChild = () => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
      }, 1500).unref();
    };

    const timer = setTimeout(() => {
      killChild();
      finish(new Error(`CLI 执行超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    const checkFailFast = (text) => {
      if (!failFastOnServerRetry) return;
      const plain = text.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
      if (/(?:Server error\s*·\s*retrying|Overloaded|rate[_ ]limit).*attempt\s+[2-9]/i.test(plain)) {
        killChild();
        finish(new Error(`上游服务暂时异常重试中: ${plain.trim().slice(-200)}`));
      }
    };

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > maxBuffer) {
        killChild();
        finish(new Error('CLI 输出超过缓冲区限制'));
      }
      checkFailFast(stdout);
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > maxBuffer) {
        stderr = stderr.slice(-maxBuffer);
      }
      checkFailFast(stderr);
    });

    child.on('error', (err) => {
      finish(new Error((err.message || 'CLI 启动失败').slice(0, 320)));
    });

    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error((stderr || stdout || `CLI 退出码 ${code}`).trim().slice(0, 320)));
        return;
      }
      finish(null, stdout.trim());
    });
  });
}

export async function callLlmEngine(engine, systemPrompt, userPrompt, options = {}) {
  const bins = options.binaries || getBinaries();
  const fullPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  const hasExplicitTimeout = Number(options.timeoutMs) > 0;
  const timeoutMs = hasExplicitTimeout ? Number(options.timeoutMs) : 110000;

  const agyModels = {
    'agy-helium': { model: 'gemini-helium-low', printTimeout: '55s', defaultTimeout: 60000 },
    'agy-neon': { model: 'gemini-4-neon-low', printTimeout: '75s', defaultTimeout: 85000 },
    'agy-neon-high': { model: 'gemini-4-neon-high', printTimeout: '110s', defaultTimeout: 120000 },
  };

  if (agyModels[engine]) {
    if (!bins.agy) throw new Error('本机未检测到 agy CLI');
    const spec = agyModels[engine];
    const effTimeout = hasExplicitTimeout ? timeoutMs : spec.defaultTimeout;
    if (options.useWarm !== false) {
      return await callAgyWarm({
        bin: bins.agy,
        model: spec.model,
        systemPrompt,
        userPrompt,
        timeoutMs: effTimeout,
        cacheKey: options.cacheKey || '',
      });
    }
    const extraArgs = Array.isArray(options.agyArgs) ? options.agyArgs : [];
    return await runExecText(
      bins.agy,
      [
        '-p',
        fullPrompt,
        '--model',
        spec.model,
        '--disable-slash-commands',
        '--output-format',
        'text',
        '--print-timeout',
        spec.printTimeout,
        ...extraArgs,
      ],
      effTimeout,
      { failFastOnServerRetry: Boolean(options.failFastOnServerRetry), cwd: os.tmpdir() }
    );
  }

  if (engine === 'claude-cli') {
    if (!bins.claude) throw new Error('本机未检测到 claude CLI');
    const extraArgs = Array.isArray(options.claudeArgs) ? options.claudeArgs : [];
    return await runExecText(
      bins.claude,
      ['-p', fullPrompt, '--output-format', 'text', ...extraArgs],
      timeoutMs,
      { failFastOnServerRetry: Boolean(options.failFastOnServerRetry) }
    );
  }

  if (engine === 'codex-cli') {
    if (!bins.codex) throw new Error('本机未检测到 codex CLI');
    const extraArgs = Array.isArray(options.codexArgs) ? options.codexArgs : [];
    return await runExecText(
      bins.codex,
      ['exec', '--skip-git-repo-check', ...extraArgs, fullPrompt],
      timeoutMs,
      { failFastOnServerRetry: Boolean(options.failFastOnServerRetry) }
    );
  }

  if (engine === 'custom-api') {
    const cfg = options.config || loadAiConfig();
    if (!cfg.apiKey) throw new Error('请先点击「⚙️」填写自定义 API Key');
    const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const ctrl = new AbortController();
    const apiTimeout = hasExplicitTimeout ? timeoutMs : 90000;
    const timer = setTimeout(() => ctrl.abort(), apiTimeout);
    try {
      const fetchImpl = options.fetchImpl || fetch;
      const res = await fetchImpl(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model || 'deepseek-chat',
          temperature: options.temperature ?? 0.7,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`API HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }
      const data = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error('API 返回内容为空');
      return String(content).trim();
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`未知生成引擎: ${engine}`);
}

export function extractJsonBlock(text = '') {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}
