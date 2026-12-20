#!/usr/bin/env node
/**
 * Persistent warm `agy` CLI runner (--input-format stream-json --output-format stream-json).
 * Eliminates the ~4.7s cold CLI boot overhead and reuses prompt caching across turns.
 * - At most 1 active warm worker process at a time (switching models cleanly closes the old one).
 * - Serializes calls via a FIFO queue.
 * - Auto-recycles after MAX_TURNS (8), IDLE_TTL_MS (10 min), or cacheKey/systemPrompt change.
 * - Transparently retries ONCE via one-shot `agy -p` if the warm worker crashes or times out.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MAX_TURNS = 8;
const IDLE_TTL_MS = 10 * 60 * 1000;
const READY_TIMEOUT_MS = 20000;
const MULTI_TURN_PREFIX =
  '【新任务：请完全忽略上一轮的推文，仅针对下面这条新推文严格按要求输出 JSON】\n\n';
const MULTI_TURN_REMINDER =
  '\n\n（继续严格遵守上一轮的规则与 JSON 输出格式，只输出严格合法的 JSON，不要输出任何额外说明）';

let activeWorker = null;
let fifoTail = Promise.resolve();

function findDefaultAgyBin() {
  const home = os.homedir();
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    path.join(home, '.local', 'bin', 'agy'),
    ...pathDirs.map((d) => path.join(d, 'agy')),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return '';
}

function hashText(text = '') {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 12);
}

function closeWorker(worker, reason = 'closed') {
  if (!worker || worker.closed) return;
  worker.closed = true;
  if (worker.idleTimer) {
    clearTimeout(worker.idleTimer);
    worker.idleTimer = null;
  }
  if (activeWorker === worker) {
    activeWorker = null;
  }
  if (worker.pendingTurn) {
    const pt = worker.pendingTurn;
    worker.pendingTurn = null;
    clearTimeout(pt.timer);
    pt.reject(new Error(`agy warm worker interrupted (${reason})`));
  }
  if (worker.readyReject && !worker.readySettled) {
    worker.readySettled = true;
    clearTimeout(worker.readyTimer);
    worker.readyReject(new Error(`agy warm worker closed before ready (${reason})`));
  }
  try {
    worker.child.stdin?.end();
  } catch {}
  try {
    worker.child.kill('SIGTERM');
  } catch {}
  const killTimer = setTimeout(() => {
    try {
      worker.child.kill('SIGKILL');
    } catch {}
  }, 1000);
  killTimer.unref();
}

function resetIdleTimer(worker) {
  if (!worker || worker.closed) return;
  if (worker.idleTimer) clearTimeout(worker.idleTimer);
  worker.idleTimer = setTimeout(() => {
    closeWorker(worker, 'idle-timeout');
  }, IDLE_TTL_MS);
  worker.idleTimer.unref();
}

function spawnWarmWorker(bin, model, cacheKey = null) {
  if (activeWorker) {
    closeWorker(activeWorker, 'replaced');
  }

  const child = spawn(
    bin,
    [
      '--model',
      model,
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '-p',
      '',
    ],
    {
      cwd: os.tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    }
  );

  const worker = {
    bin,
    model,
    cacheKey,
    child,
    turns: 0,
    lastUsedAt: Date.now(),
    idleTimer: null,
    lineBuf: '',
    stderrBuf: '',
    pendingTurn: null,
    readySettled: false,
    readyResolve: null,
    readyReject: null,
    readyTimer: null,
    readyPromise: null,
    closed: false,
  };

  worker.readyPromise = new Promise((resolve, reject) => {
    worker.readyResolve = resolve;
    worker.readyReject = reject;
    worker.readyTimer = setTimeout(() => {
      if (!worker.readySettled) {
        worker.readySettled = true;
        reject(new Error(`agy warm init 超时 (${Math.round(READY_TIMEOUT_MS / 1000)}s)`));
        closeWorker(worker, 'init-timeout');
      }
    }, READY_TIMEOUT_MS);
    worker.readyTimer.unref();
  });

  worker.readyPromise.catch(() => {});

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');

  const handleLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (msg.event === 'init') {
      if (!worker.readySettled) {
        worker.readySettled = true;
        clearTimeout(worker.readyTimer);
        worker.readyResolve(true);
      }
      return;
    }

    if (msg.event === 'result' && worker.pendingTurn) {
      const pt = worker.pendingTurn;
      worker.pendingTurn = null;
      clearTimeout(pt.timer);
      const result = msg.result || {};
      if (result.status === 'SUCCESS' && typeof result.response === 'string' && result.response.trim()) {
        pt.resolve(result.response.trim());
      } else {
        const errMsg = result.error || `agy stream-json 返回异常状态: ${result.status || 'UNKNOWN'}`;
        pt.reject(new Error(String(errMsg).slice(0, 320)));
      }
    }
  };

  child.stdout.on('data', (chunk) => {
    worker.lineBuf += chunk;
    let idx;
    while ((idx = worker.lineBuf.indexOf('\n')) !== -1) {
      const line = worker.lineBuf.slice(0, idx);
      worker.lineBuf = worker.lineBuf.slice(idx + 1);
      handleLine(line);
    }
  });

  child.stderr.on('data', (chunk) => {
    worker.stderrBuf = (worker.stderrBuf + chunk).slice(-4096);
  });

  child.on('error', (err) => {
    closeWorker(worker, `spawn-error: ${err.message}`);
  });

  child.on('close', (code) => {
    const detail = worker.stderrBuf.trim().slice(-200) || `exit code ${code}`;
    closeWorker(worker, detail);
  });

  activeWorker = worker;
  resetIdleTimer(worker);
  return worker;
}

function runOneShotAgy(bin, model, fullPrompt, timeoutMs = 75000) {
  const printTimeoutSec = Math.max(15, Math.floor((timeoutMs - 5000) / 1000));
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const child = spawn(
      bin,
      [
        '-p',
        fullPrompt,
        '--model',
        model,
        '--disable-slash-commands',
        '--output-format',
        'text',
        '--print-timeout',
        `${printTimeoutSec}s`,
      ],
      {
        cwd: os.tmpdir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      }
    );

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
      }, 1500).unref();
      finish(new Error(`agy one-shot 执行超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-4096); });
    child.on('error', (err) => finish(new Error((err.message || 'agy 启动失败').slice(0, 320))));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error((stderr || stdout || `agy 退出码 ${code}`).trim().slice(0, 320)));
        return;
      }
      const out = stdout.trim();
      if (!out) {
        finish(new Error('agy one-shot 返回内容为空'));
        return;
      }
      finish(null, out);
    });
  });
}

async function runWarmTurn({ bin, model, systemPrompt, userPrompt, prompt, timeoutMs, effectiveCacheKey }) {
  const canReuse =
    activeWorker &&
    !activeWorker.closed &&
    activeWorker.bin === bin &&
    activeWorker.model === model &&
    activeWorker.turns < MAX_TURNS &&
    (activeWorker.turns === 0 || activeWorker.cacheKey === effectiveCacheKey);

  const worker = canReuse ? activeWorker : spawnWarmWorker(bin, model, effectiveCacheKey);
  if (worker.turns === 0) {
    worker.cacheKey = effectiveCacheKey;
  }

  await worker.readyPromise;

  const isFollowUpTurn = worker.turns >= 1;
  let contentToSend;
  if (prompt !== undefined) {
    contentToSend = isFollowUpTurn ? `${MULTI_TURN_PREFIX}${prompt}` : String(prompt);
  } else if (isFollowUpTurn) {
    contentToSend = `${MULTI_TURN_PREFIX}${userPrompt}${MULTI_TURN_REMINDER}`;
  } else {
    contentToSend = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  }

  const response = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (worker.pendingTurn) {
        worker.pendingTurn = null;
        reject(new Error(`agy warm 执行超时 (${Math.round(timeoutMs / 1000)}s)`));
        closeWorker(worker, 'turn-timeout');
      }
    }, timeoutMs);

    worker.pendingTurn = { resolve, reject, timer };
    try {
      const payload = JSON.stringify({
        event: 'user',
        message: { role: 'user', content: contentToSend },
      });
      worker.child.stdin.write(`${payload}\n`);
    } catch (err) {
      worker.pendingTurn = null;
      clearTimeout(timer);
      reject(err);
      closeWorker(worker, 'stdin-write-error');
    }
  });

  worker.turns += 1;
  worker.lastUsedAt = Date.now();
  if (worker.turns >= MAX_TURNS) {
    closeWorker(worker, 'max-turns-recycled');
  } else {
    resetIdleTimer(worker);
  }

  return response;
}

export function prewarmAgy(model = 'gemini-helium-low', opts = {}) {
  try {
    const bin = opts.bin || findDefaultAgyBin();
    if (!bin) return false;
    if (activeWorker && !activeWorker.closed && activeWorker.model === model) {
      return true;
    }
    spawnWarmWorker(bin, model, null);
    return true;
  } catch {
    return false;
  }
}

export function shutdownAgyWarm() {
  if (activeWorker) {
    closeWorker(activeWorker, 'shutdown');
  }
}

export function getAgyWarmState() {
  if (!activeWorker || activeWorker.closed) {
    return { active: false, model: null, turns: 0, cacheKey: null };
  }
  return {
    active: true,
    model: activeWorker.model,
    turns: activeWorker.turns,
    cacheKey: activeWorker.cacheKey,
  };
}

export function callAgyWarm({
  bin = '',
  model = 'gemini-helium-low',
  systemPrompt = '',
  userPrompt = '',
  prompt,
  timeoutMs = 60000,
  cacheKey = '',
} = {}) {
  const resolvedBin = bin || findDefaultAgyBin();
  if (!resolvedBin) {
    return Promise.reject(new Error('本机未检测到 agy CLI'));
  }

  const effectiveCacheKey = `${String(cacheKey || '')}|${hashText(systemPrompt)}`;
  const fullPrompt =
    prompt !== undefined ? String(prompt) : `${systemPrompt}\n\n---\n\n${userPrompt}`;

  const task = async () => {
    try {
      return await runWarmTurn({
        bin: resolvedBin,
        model,
        systemPrompt,
        userPrompt,
        prompt,
        timeoutMs,
        effectiveCacheKey,
      });
    } catch {
      if (activeWorker) closeWorker(activeWorker, 'retry-fallback');
      return await runOneShotAgy(resolvedBin, model, fullPrompt, Math.max(timeoutMs, 75000));
    }
  };

  const resultPromise = fifoTail.then(task, task);
  fifoTail = resultPromise.then(
    () => {},
    () => {}
  );
  return resultPromise;
}
