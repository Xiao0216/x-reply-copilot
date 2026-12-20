#!/usr/bin/env node
/**
 * X Reply Copilot — Standalone Local Server (http://127.0.0.1:4310)
 * Zero npm dependencies, Node >= 20 ESM.
 */
import http from 'node:http';
import { getBinaries } from './lib/llm_engines.mjs';
import { prewarmAgy, shutdownAgyWarm } from './lib/agy_warm.mjs';
import {
  generateReplies,
  getReplyCopilotStatus,
  recordReplyInteraction,
  saveReplyCopilotConfig,
} from './lib/reply_copilot.mjs';
import {
  getRsiStatus,
  recordRsiFeedback,
  rollbackRsiRulebook,
  runRsiEvolutionCycle,
} from './lib/reply_rsi.mjs';
import {
  getDeaiRsiStatus,
  rollbackDeaiRsi,
  runDeaiRsiRounds,
} from './lib/deai_rsi.mjs';

const PORT = Number(process.env.PORT || 4310);

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function parseJsonBody(req) {
  const raw = await readBody(req);
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('请求体必须是 JSON 对象');
      err.statusCode = 400;
      throw err;
    }
    return parsed;
  } catch (err) {
    if (err?.statusCode) throw err;
    const parseErr = new Error('无效的 JSON 请求体');
    parseErr.statusCode = 400;
    throw parseErr;
  }
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  return (
    /^chrome-extension:\/\//i.test(origin) ||
    origin === 'http://127.0.0.1:4310' ||
    origin === 'http://localhost:4310' ||
    origin === `http://127.0.0.1:${PORT}` ||
    origin === `http://localhost:${PORT}`
  );
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
  const pathname = urlObj.pathname;

  // Safe CORS & Chrome Private Network Access headers for extension + localhost
  if (pathname.startsWith('/api/reply-copilot/') || pathname === '/health') {
    const origin = req.headers.origin;
    const allowed = isAllowedOrigin(origin);
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (origin && !allowed) {
        sendJson(res, 403, { ok: false, error: 'Origin not allowed' });
        return;
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
      res.writeHead(204);
      res.end();
      return;
    }
  }

  try {
    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { ok: true, service: 'x-reply-copilot', port: PORT });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/reply-copilot/status') {
      sendJson(res, 200, getReplyCopilotStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/generate') {
      const body = await parseJsonBody(req);
      const result = await generateReplies(body);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/config') {
      const body = await parseJsonBody(req);
      const status = saveReplyCopilotConfig(body);
      sendJson(res, 200, status);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/record') {
      const body = await parseJsonBody(req);
      const result = recordReplyInteraction(body);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/reply-copilot/rsi/status') {
      sendJson(res, 200, getRsiStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/rsi/feedback') {
      const body = await parseJsonBody(req);
      const result = recordRsiFeedback(body);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/rsi/evolve') {
      const body = await parseJsonBody(req);
      const result = await runRsiEvolutionCycle({
        engine: body.engine || 'auto',
        liveEval: body.liveEval !== false,
        dryRun: Boolean(body.dryRun),
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/rsi/rollback') {
      const result = rollbackRsiRulebook();
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/reply-copilot/deai-rsi/status') {
      sendJson(res, 200, getDeaiRsiStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/deai-rsi/run') {
      const body = await parseJsonBody(req);
      const rounds = Math.max(1, Math.min(2, Number(body.rounds) || 1));
      const result = await runDeaiRsiRounds({
        rounds,
        generatorEngine: body.generatorEngine || 'agy-helium',
        criticEngine: body.criticEngine || 'agy-neon',
        liveEval: body.liveEval !== false,
        dryRun: Boolean(body.dryRun),
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reply-copilot/deai-rsi/rollback') {
      const result = rollbackDeaiRsi();
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    const code = Number(err?.statusCode) || 500;
    sendJson(res, code, { ok: false, error: err?.message || String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  if (process.env.SKIP_AGY_PREWARM !== '1') {
    try {
      const bins = getBinaries();
      if (bins.agy) {
        prewarmAgy('gemini-helium-low', { bin: bins.agy });
      }
    } catch {}
  }
  console.log(`✨ X Reply Copilot local server running at http://127.0.0.1:${PORT}`);
});

const handleShutdown = () => {
  try { shutdownAgyWarm(); } catch {}
  try { server.close(() => process.exit(0)); } catch { process.exit(0); }
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
