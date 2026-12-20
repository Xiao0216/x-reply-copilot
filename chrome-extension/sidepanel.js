'use strict';

const API_BASE = 'http://127.0.0.1:4310';
const MAX_DISPLAY_TEXT_CHARS = 12000;

const ENGINE_LABELS = {
  auto: '自动优先（Helium / CLI）',
  'agy-helium': 'Gemini Helium（极速 · 本机 agy）',
  'agy-neon': 'Gemini Neon（均衡 · 本机 agy）',
  'agy-neon-high': 'Gemini Neon High（深度 · 本机 agy）',
  'claude-cli': 'Claude CLI',
  'codex-cli': 'Codex CLI',
  'custom-api': '自定义 API',
  builtin: '内置极速',
};

const ENGINE_SHORT_LABELS = {
  auto: '自动优先',
  'agy-helium': 'Gemini Helium',
  'agy-neon': 'Gemini Neon',
  'agy-neon-high': 'Gemini Neon High',
  'claude-cli': 'Claude CLI',
  'codex-cli': 'Codex CLI',
  'custom-api': '自定义 API',
  builtin: '内置极速',
};

const DISLIKE_REASONS = ['太长', '太书面', '尬梗', 'emoji太多', '其他'];

const RSI_STATUS_LABELS = {
  promoted: '已晋升',
  rejected: '已拦截',
  rolled_back: '已回滚',
  no_change: '无变化',
};

const state = {
  online: false,
  healthMode: 'checking',
  errorKind: null,
  reconnectTimerId: null,
  statusInFlight: null,
  status: null,
  rsi: null,
  rsiBusy: false,
  rsiTimerId: null,
  deaiRsi: null,
  deaiBusy: false,
  deaiTimerId: null,
  selectedEngine: 'auto',
  tweet: {
    tweetText: '',
    authorName: '',
    authorHandle: '',
    tweetUrl: '',
    quotedText: '',
    threadContext: '',
    contentKind: 'tweet',
    isTruncated: false,
    tabId: null,
  },
  lastProcessedPickAt: 0,
  generating: false,
  requestSeq: 0,
  abortController: null,
  timerId: null,
  lastSessionId: '',
  lastResult: null,
};

const dom = {
  healthPill: document.getElementById('healthPill'),
  healthText: document.getElementById('healthText'),
  dailyCountBadge: document.getElementById('dailyCountBadge'),
  engineSelect: document.getElementById('engineSelect'),
  rsiToggleBtn: document.getElementById('rsiToggleBtn'),
  rsiBtnVersion: document.getElementById('rsiBtnVersion'),
  rsiDrawer: document.getElementById('rsiDrawer'),
  rsiVersionPill: document.getElementById('rsiVersionPill'),
  rsiSampleCountPill: document.getElementById('rsiSampleCountPill'),
  rsiMetricAdoptions: document.getElementById('rsiMetricAdoptions'),
  rsiMetricZeroEdit: document.getElementById('rsiMetricZeroEdit'),
  rsiMetricAvgLen: document.getElementById('rsiMetricAvgLen'),
  rsiMetricEmojiRepeat: document.getElementById('rsiMetricEmojiRepeat'),
  rsiDiagnosticsWrap: document.getElementById('rsiDiagnosticsWrap'),
  rsiDiagnosticsList: document.getElementById('rsiDiagnosticsList'),
  rsiLearnedWrap: document.getElementById('rsiLearnedWrap'),
  rsiLearnedSummary: document.getElementById('rsiLearnedSummary'),
  rsiLearnedList: document.getElementById('rsiLearnedList'),
  rsiEvolveBtn: document.getElementById('rsiEvolveBtn'),
  rsiRollbackBtn: document.getElementById('rsiRollbackBtn'),
  rsiRunsWrap: document.getElementById('rsiRunsWrap'),
  rsiRunsList: document.getElementById('rsiRunsList'),
  deaiScorePill: document.getElementById('deaiScorePill'),
  deaiTicsWrap: document.getElementById('deaiTicsWrap'),
  deaiTicsChips: document.getElementById('deaiTicsChips'),
  runDeaiRsiBtn: document.getElementById('runDeaiRsiBtn'),
  deaiRollbackBtn: document.getElementById('deaiRollbackBtn'),
  deaiRoundsWrap: document.getElementById('deaiRoundsWrap'),
  deaiRoundsList: document.getElementById('deaiRoundsList'),
  configToggleBtn: document.getElementById('configToggleBtn'),
  configDrawer: document.getElementById('configDrawer'),
  apiKeyStatusPill: document.getElementById('apiKeyStatusPill'),
  cfgBaseUrl: document.getElementById('cfgBaseUrl'),
  cfgModel: document.getElementById('cfgModel'),
  cfgApiKey: document.getElementById('cfgApiKey'),
  clearApiKeyBtn: document.getElementById('clearApiKeyBtn'),
  saveConfigBtn: document.getElementById('saveConfigBtn'),
  configSaveMsg: document.getElementById('configSaveMsg'),

  authorHandleBadge: document.getElementById('authorHandleBadge'),
  tweetUrlLink: document.getElementById('tweetUrlLink'),
  grabTweetBtn: document.getElementById('grabTweetBtn'),
  contentMetaRow: document.getElementById('contentMetaRow'),
  contentKindBadge: document.getElementById('contentKindBadge'),
  truncatedHint: document.getElementById('truncatedHint'),
  tweetTextInput: document.getElementById('tweetTextInput'),
  contextDetails: document.getElementById('contextDetails'),
  contextSummary: document.getElementById('contextSummary'),
  quotedBlock: document.getElementById('quotedBlock'),
  quotedTextPreview: document.getElementById('quotedTextPreview'),
  threadBlock: document.getElementById('threadBlock'),
  threadTextPreview: document.getElementById('threadTextPreview'),
  clearContextBtn: document.getElementById('clearContextBtn'),
  customHintInput: document.getElementById('customHintInput'),
  includeMyPostsToggle: document.getElementById('includeMyPostsToggle'),
  myPostsCountHint: document.getElementById('myPostsCountHint'),
  generateBtn: document.getElementById('generateBtn'),

  errorBanner: document.getElementById('errorBanner'),
  errorTitle: document.getElementById('errorTitle'),
  errorDesc: document.getElementById('errorDesc'),
  retryBtn: document.getElementById('retryBtn'),
  fallbackBanner: document.getElementById('fallbackBanner'),
  fallbackText: document.getElementById('fallbackText'),

  loadingSection: document.getElementById('loadingSection'),
  loadingLabel: document.getElementById('loadingLabel'),
  loadingTimer: document.getElementById('loadingTimer'),
  emptyState: document.getElementById('emptyState'),

  resultsSection: document.getElementById('resultsSection'),
  resultEngineMeta: document.getElementById('resultEngineMeta'),
  regenerateBtn: document.getElementById('regenerateBtn'),
  hookAnalysisEl: document.getElementById('hookAnalysisEl'),
  repliesList: document.getElementById('repliesList'),
  matchedPostsWrap: document.getElementById('matchedPostsWrap'),
  matchedPostsChips: document.getElementById('matchedPostsChips'),

  toast: document.getElementById('toast'),
};

let toastTimer = null;

function showToast(message, durationMs = 2400) {
  dom.toast.textContent = message;
  dom.toast.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.classList.add('hidden');
  }, durationMs);
}

function getSessionStorage() {
  return chrome.storage && chrome.storage.session ? chrome.storage.session : chrome.storage.local;
}

function engineDisplayName(id) {
  if (!id) return '';
  if (state.status && Array.isArray(state.status.engines)) {
    const found = state.status.engines.find((e) => e.id === id);
    if (found && found.label) return found.label;
  }
  return ENGINE_LABELS[id] || id;
}

function engineShortName(id) {
  if (!id) return '';
  return ENGINE_SHORT_LABELS[id] || engineDisplayName(id);
}

// ---------- Backend HTTP Helpers ----------

async function apiGet(path) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error || data.message || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function apiPost(path, body, signal) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body || {}),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error || data.message || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Status & Config Sync ----------

function stopReconnectLoop() {
  if (state.reconnectTimerId) {
    clearInterval(state.reconnectTimerId);
    state.reconnectTimerId = null;
  }
}

function syncReconnectLoop() {
  const needsReconnect = state.healthMode === 'offline' || state.healthMode === 'stale';
  if (!needsReconnect || state.online || document.hidden) {
    stopReconnectLoop();
    return;
  }
  if (!state.reconnectTimerId) {
    state.reconnectTimerId = setInterval(() => {
      if (document.hidden || state.online) {
        stopReconnectLoop();
        return;
      }
      if (state.generating || state.statusInFlight) return;
      fetchStatus();
    }, 4000);
  }
}

function renderHealth(mode) {
  const normalized =
    mode === true ? 'online' : mode === false ? 'offline' : mode || 'offline';
  state.healthMode = normalized;
  state.online = normalized === 'online';
  dom.healthPill.classList.remove('is-checking', 'is-online', 'is-offline', 'is-stale');

  if (normalized === 'online') {
    dom.healthPill.classList.add('is-online');
    dom.healthText.textContent = '已连接';
    dom.healthPill.title = '本地引擎已连接 (127.0.0.1:4310)，点击刷新';
  } else if (normalized === 'checking') {
    dom.healthPill.classList.add('is-checking');
    dom.healthText.textContent = '检测中…';
    dom.healthPill.title = '正在检测本地工作台服务…';
  } else if (normalized === 'stale') {
    dom.healthPill.classList.add('is-stale');
    dom.healthText.textContent = '需重启工作台';
    dom.healthPill.title = '检测到旧版工作台进程，请重启 npm start 后点击重试';
  } else {
    dom.healthPill.classList.add('is-offline');
    dom.healthText.textContent = '未连接 · 重试';
    dom.healthPill.title = '未连接本地工作台 — 请运行/重启 npm start，点击重试';
  }

  syncReconnectLoop();
}

function applyStatusPayload(payload) {
  state.status = payload;
  renderHealth(true);

  const count = Number.isFinite(Number(payload.dailyCommentsDone)) ? Number(payload.dailyCommentsDone) : 0;
  dom.dailyCountBadge.textContent = `今日已评 ${count}`;

  if (Number.isFinite(Number(payload.myPostsCount)) && Number(payload.myPostsCount) > 0) {
    dom.myPostsCountHint.textContent = `(${payload.myPostsCount} 篇)`;
  } else {
    dom.myPostsCountHint.textContent = '';
  }

  // Update engine dropdown options with availability hints
  const enginesById = new Map();
  if (Array.isArray(payload.engines)) {
    for (const eng of payload.engines) {
      enginesById.set(eng.id, eng);
    }
  }

  const rec = payload.recommendedEngine;
  const order = ['auto', 'agy-helium', 'agy-neon', 'agy-neon-high', 'claude-cli', 'codex-cli', 'custom-api', 'builtin'];
  const currentVal = payload.defaultEngine || state.selectedEngine || 'auto';

  dom.engineSelect.innerHTML = '';
  for (const id of order) {
    const opt = document.createElement('option');
    opt.value = id;
    if (id === 'auto') {
      opt.textContent = rec ? `自动优先（${engineShortName(rec)}）` : '自动优先（Helium / CLI）';
    } else {
      const info = enginesById.get(id);
      const baseLabel = (info && info.label) || ENGINE_LABELS[id] || id;
      if (info && info.available === false) {
        opt.textContent = `${baseLabel}（未就绪）`;
      } else if (id === rec) {
        opt.textContent = `${baseLabel}（推荐）`;
      } else {
        opt.textContent = baseLabel;
      }
    }
    dom.engineSelect.appendChild(opt);
  }

  const validChoice = order.includes(currentVal) ? currentVal : 'auto';
  state.selectedEngine = validChoice;
  dom.engineSelect.value = validChoice;

  // Populate custom API config fields
  const cfg = payload.customConfig || {};
  dom.cfgBaseUrl.value = cfg.baseUrl || '';
  dom.cfgModel.value = cfg.model || '';
  dom.cfgApiKey.value = '';
  if (cfg.hasApiKey) {
    dom.cfgApiKey.placeholder = '已配置 API Key（留空保持不变）';
    dom.apiKeyStatusPill.textContent = '已配置 Key';
    dom.apiKeyStatusPill.classList.add('has-key');
  } else {
    dom.cfgApiKey.placeholder = 'sk-...';
    dom.apiKeyStatusPill.textContent = '未配置 Key';
    dom.apiKeyStatusPill.classList.remove('has-key');
  }
}

async function fetchStatus() {
  if (state.statusInFlight) {
    return state.statusInFlight;
  }

  state.statusInFlight = (async () => {
    try {
      const data = await apiGet('/api/reply-copilot/status');
      applyStatusPayload(data);
      if (state.errorKind === 'connection' || state.errorKind === 'stale') {
        hideError();
      }
      fetchRsiStatus();
      return true;
    } catch (err) {
      if (err && err.status === 404) {
        renderHealth('stale');
        showError(
          '需重启本地工作台',
          '检测到旧版工作台进程，请重启 npm start 后点击重试',
          'stale'
        );
      } else {
        renderHealth('offline');
      }
      return false;
    } finally {
      state.statusInFlight = null;
    }
  })();

  return state.statusInFlight;
}

async function saveConfig({ clearApiKey = false, engineOnly = false } = {}) {
  const payload = {
    defaultEngine: dom.engineSelect.value || 'auto',
  };

  if (!engineOnly) {
    payload.baseUrl = dom.cfgBaseUrl.value.trim();
    payload.model = dom.cfgModel.value.trim();
    if (clearApiKey) {
      payload.clearApiKey = true;
    } else if (dom.cfgApiKey.value.trim()) {
      payload.apiKey = dom.cfgApiKey.value.trim();
    }
  }

  try {
    dom.saveConfigBtn.disabled = true;
    dom.clearApiKeyBtn.disabled = true;
    const data = await apiPost('/api/reply-copilot/config', payload);
    applyStatusPayload(data);
    if (!engineOnly) {
      dom.configSaveMsg.textContent = clearApiKey ? '已清空 Key' : '配置已保存';
      showToast(clearApiKey ? '已清空自定义 API Key' : '配置已保存');
      setTimeout(() => {
        dom.configSaveMsg.textContent = '';
      }, 2200);
    }
  } catch (err) {
    showToast(`保存失败：${err.message}`);
  } finally {
    dom.saveConfigBtn.disabled = false;
    dom.clearApiKeyBtn.disabled = false;
  }
}

// ---------- RSI Telemetry, Diagnostics & Evolution Drawer ----------

function formatPctMetric(val) {
  if (val === null || val === undefined || val === '') return '-';
  const num = Number(val);
  if (!Number.isFinite(num)) return '-';
  return `${Math.round(num)}%`;
}

function applyRsiStatus(rsi) {
  if (!rsi || typeof rsi !== 'object') return;
  state.rsi = rsi;

  const ver = Number.isFinite(Number(rsi.version)) ? Number(rsi.version) : 0;
  const verLabel = `v${ver}`;
  dom.rsiBtnVersion.textContent = verLabel;
  dom.rsiVersionPill.textContent = verLabel;

  const sampleCount = Number.isFinite(Number(rsi.curatedSamplesCount))
    ? Number(rsi.curatedSamplesCount)
    : 0;
  dom.rsiSampleCountPill.textContent = `样本 ${sampleCount} 条`;

  const stats = rsi.stats || {};
  const adoptions = Number.isFinite(Number(stats.totalAdoptions)) ? Number(stats.totalAdoptions) : 0;
  dom.rsiMetricAdoptions.textContent = String(adoptions);
  dom.rsiMetricZeroEdit.textContent = formatPctMetric(stats.zeroEditRate);
  dom.rsiMetricAvgLen.textContent =
    Number.isFinite(Number(stats.avgReplyLen)) && Number(stats.avgReplyLen) > 0
      ? `${Math.round(Number(stats.avgReplyLen))} 字`
      : '-';

  const hasEmojiPct = stats.emojiRepeatRate != null && stats.emojiRepeatRate !== '' && Number.isFinite(Number(stats.emojiRepeatRate));
  const emojiPct = hasEmojiPct ? Number(stats.emojiRepeatRate) : NaN;
  dom.rsiMetricEmojiRepeat.textContent = formatPctMetric(stats.emojiRepeatRate);
  dom.rsiMetricEmojiRepeat.classList.toggle('is-warn', hasEmojiPct && emojiPct > 40);

  // Diagnostics list
  const diagnostics = Array.isArray(rsi.diagnostics) ? rsi.diagnostics.filter(Boolean) : [];
  dom.rsiDiagnosticsList.innerHTML = '';
  if (diagnostics.length > 0) {
    for (const item of diagnostics) {
      const li = document.createElement('li');
      li.textContent = String(item);
      dom.rsiDiagnosticsList.appendChild(li);
    }
    dom.rsiDiagnosticsWrap.classList.remove('hidden');
  } else {
    dom.rsiDiagnosticsWrap.classList.add('hidden');
  }

  // Active learned rules preview
  const learnedRules = Array.isArray(rsi.learnedRules) ? rsi.learnedRules.filter(Boolean) : [];
  dom.rsiLearnedList.innerHTML = '';
  dom.rsiLearnedSummary.textContent = `已习得动态规则 (${learnedRules.length})`;
  if (learnedRules.length > 0) {
    for (const rule of learnedRules) {
      const li = document.createElement('li');
      li.textContent = String(rule);
      dom.rsiLearnedList.appendChild(li);
    }
    dom.rsiLearnedWrap.classList.remove('hidden');
  } else {
    dom.rsiLearnedWrap.classList.add('hidden');
  }

  // Rollback button availability
  if (!state.rsiBusy) {
    dom.rsiRollbackBtn.disabled = !rsi.canRollback;
  }

  // Recent runs log (last 3)
  const runs = Array.isArray(rsi.recentRuns) ? rsi.recentRuns.slice(0, 3) : [];
  dom.rsiRunsList.innerHTML = '';
  if (runs.length > 0) {
    for (const run of runs) {
      const li = document.createElement('li');
      li.className = 'rsi-run-item';

      const head = document.createElement('div');
      head.className = 'rsi-run-head';

      const verSpan = document.createElement('strong');
      verSpan.textContent = run.version !== undefined ? `v${run.version}` : 'Run';

      const statusSpan = document.createElement('span');
      const st = String(run.status || '');
      statusSpan.className = `rsi-run-status is-${st}`;
      statusSpan.textContent = RSI_STATUS_LABELS[st] || st || '完成';

      head.appendChild(verSpan);
      head.appendChild(statusSpan);

      const hasScoreDelta =
        st !== 'rolled_back' && run.scoreDelta != null && Number.isFinite(Number(run.scoreDelta));
      if (hasScoreDelta) {
        const delta = Number(run.scoreDelta);
        const deltaSpan = document.createElement('span');
        deltaSpan.className = 'rsi-run-delta';
        const sign = delta > 0 ? '+' : '';
        const hasBothScores =
          run.baselineScore != null &&
          run.candidateScore != null &&
          Number.isFinite(Number(run.baselineScore)) &&
          Number.isFinite(Number(run.candidateScore));
        if (hasBothScores) {
          deltaSpan.textContent = `${Math.round(Number(run.baselineScore))}→${Math.round(Number(run.candidateScore))} (${sign}${delta.toFixed(1)})`;
        } else {
          deltaSpan.textContent = `${sign}${delta.toFixed(1)}`;
        }
        head.appendChild(deltaSpan);
      }

      li.appendChild(head);

      if (run.summary) {
        const sumDiv = document.createElement('div');
        sumDiv.className = 'rsi-run-summary';
        sumDiv.textContent = String(run.summary);
        li.appendChild(sumDiv);
      }

      dom.rsiRunsList.appendChild(li);
    }
    dom.rsiRunsWrap.classList.remove('hidden');
  } else {
    dom.rsiRunsWrap.classList.add('hidden');
  }
}

async function fetchRsiStatus() {
  try {
    const data = await apiGet('/api/reply-copilot/rsi/status');
    applyRsiStatus(data);
    return data;
  } catch (_err) {
    return null;
  }
}

function sendRsiFeedback(payload) {
  if (!state.online) return;
  const body = {
    sessionId: state.lastSessionId || '',
    replyId: payload.replyId || '',
    action: payload.action || '',
    originalText: payload.originalText || '',
    finalText: payload.finalText || '',
    angleTitle: payload.angleTitle || '',
    dislikeReason: payload.dislikeReason || '',
    tweetUrl: state.tweet.tweetUrl || '',
    authorHandle: state.tweet.authorHandle || '',
    engineUsed: payload.engineUsed || (state.lastResult && state.lastResult.engineUsed) || state.selectedEngine || 'auto',
  };

  apiPost('/api/reply-copilot/rsi/feedback', body)
    .then((res) => {
      if (res && res.rsi) {
        applyRsiStatus(res.rsi);
      }
    })
    .catch(() => {
      // Fire-and-forget telemetry never interrupts user workflow.
    });
}

async function runRsiEvolution() {
  if (state.rsiBusy) return;
  if (!state.online) {
    showToast('本地引擎未连接，请先启动 npm start');
    return;
  }

  state.rsiBusy = true;
  dom.rsiEvolveBtn.disabled = true;
  dom.rsiRollbackBtn.disabled = true;

  const startedAt = performance.now();
  dom.rsiEvolveBtn.textContent = '🧬 进化评测中… 0.0s';
  if (state.rsiTimerId) clearInterval(state.rsiTimerId);
  state.rsiTimerId = setInterval(() => {
    const sec = ((performance.now() - startedAt) / 1000).toFixed(1);
    dom.rsiEvolveBtn.textContent = `🧬 进化评测中… ${sec}s`;
  }, 150);

  try {
    const res = await apiPost('/api/reply-copilot/rsi/evolve', {
      engine: 'auto',
      liveEval: true,
    });
    if (res && res.rsi) {
      applyRsiStatus(res.rsi);
    }
    const run = (res && res.run) || {};
    const statusLabel = RSI_STATUS_LABELS[run.status] || run.status || '完成';
    const deltaStr =
      run.scoreDelta != null && Number.isFinite(Number(run.scoreDelta))
        ? `（${Number(run.scoreDelta) >= 0 ? '+' : ''}${Number(run.scoreDelta).toFixed(1)} 分）`
        : '';
    if (run.status === 'promoted') {
      showToast(`进化已晋升 v${run.version ?? ''}${deltaStr}`, 3400);
    } else if (run.status === 'rejected') {
      showToast(`门禁已拦截${deltaStr}，保持当前规则未改动`, 3400);
    } else {
      showToast(`进化完成：${statusLabel}${deltaStr}`, 3000);
    }
  } catch (err) {
    showToast(`进化失败：${err.message}`, 3200);
  } finally {
    if (state.rsiTimerId) {
      clearInterval(state.rsiTimerId);
      state.rsiTimerId = null;
    }
    state.rsiBusy = false;
    dom.rsiEvolveBtn.disabled = false;
    dom.rsiEvolveBtn.textContent = '🧬 立即进化一轮';
    dom.rsiRollbackBtn.disabled = !(state.rsi && state.rsi.canRollback);
  }
}

async function runRsiRollback() {
  if (state.rsiBusy) return;
  if (!state.online) {
    showToast('本地引擎未连接');
    return;
  }

  state.rsiBusy = true;
  dom.rsiEvolveBtn.disabled = true;
  dom.rsiRollbackBtn.disabled = true;
  dom.rsiRollbackBtn.textContent = '回滚中…';

  try {
    const res = await apiPost('/api/reply-copilot/rsi/rollback', {});
    if (res && res.rsi) {
      applyRsiStatus(res.rsi);
    }
    showToast(`已回滚至 v${res.restoredVersion ?? ''}`, 2600);
  } catch (err) {
    showToast(`回滚失败：${err.message}`, 3000);
  } finally {
    state.rsiBusy = false;
    dom.rsiEvolveBtn.disabled = false;
    dom.rsiRollbackBtn.textContent = '↩️ 回滚上一版';
    dom.rsiRollbackBtn.disabled = !(state.rsi && state.rsi.canRollback);
  }
}

// ---------- Adversarial De-AI RSI Section ----------

function applyDeaiRsiStatus(data) {
  if (!data || typeof data !== 'object') return;
  state.deaiRsi = data;

  const hasScore = data.latestScore != null && Number.isFinite(Number(data.latestScore));
  if (hasScore) {
    const score = Number(data.latestScore);
    dom.deaiScorePill.textContent = `对抗活人分 ${score.toFixed(1)}`;
    dom.deaiScorePill.classList.add('has-key');
    const detPart =
      data.latestDetScore != null && Number.isFinite(Number(data.latestDetScore))
        ? `确定性 ${Number(data.latestDetScore).toFixed(1)}`
        : '';
    const blindPart =
      data.latestBlindScore != null && Number.isFinite(Number(data.latestBlindScore))
        ? `盲评 ${Number(data.latestBlindScore).toFixed(1)}`
        : '';
    const details = [detPart, blindPart].filter(Boolean).join(' · ');
    dom.deaiScorePill.title = details
      ? `累计 ${data.totalRounds || 0} 轮（晋升 ${data.promotedRounds || 0} 轮）· ${details}`
      : `累计 ${data.totalRounds || 0} 轮`;
  } else {
    dom.deaiScorePill.textContent = '待首跑';
    dom.deaiScorePill.classList.remove('has-key');
    dom.deaiScorePill.title = '尚未运行去AI红蓝对抗';
  }

  // Top repeated cross-post tics chips
  const tics = Array.isArray(data.topRepeatedTics) ? data.topRepeatedTics.filter((t) => t && t.phrase) : [];
  dom.deaiTicsChips.innerHTML = '';
  if (tics.length > 0) {
    for (const t of tics.slice(0, 6)) {
      const chip = document.createElement('span');
      chip.className = 'deai-tic-chip';
      const cnt = t.tweetCount != null && Number.isFinite(Number(t.tweetCount)) ? `×${Number(t.tweetCount)}` : '';
      chip.textContent = `${t.phrase}${cnt}`;
      dom.deaiTicsChips.appendChild(chip);
    }
    dom.deaiTicsWrap.classList.remove('hidden');
  } else {
    dom.deaiTicsWrap.classList.add('hidden');
  }

  if (!state.deaiBusy) {
    dom.deaiRollbackBtn.disabled = !data.canRollback;
  }

  // Latest 2 adversarial round entries
  const rounds = Array.isArray(data.recentRounds) ? data.recentRounds.slice(0, 2) : [];
  dom.deaiRoundsList.innerHTML = '';
  if (rounds.length > 0) {
    for (const r of rounds) {
      const li = document.createElement('li');
      li.className = 'rsi-run-item';

      const head = document.createElement('div');
      head.className = 'rsi-run-head';

      const idSpan = document.createElement('strong');
      idSpan.textContent = r.roundId ? String(r.roundId) : '对抗';

      const st = String(r.status || '');
      const statusSpan = document.createElement('span');
      statusSpan.className = `rsi-run-status is-${st}`;
      statusSpan.textContent = RSI_STATUS_LABELS[st] || st || '完成';

      head.appendChild(idSpan);
      head.appendChild(statusSpan);

      const hasBoth =
        r.baselineScore != null &&
        r.candidateScore != null &&
        Number.isFinite(Number(r.baselineScore)) &&
        Number.isFinite(Number(r.candidateScore));
      const hasDelta =
        st !== 'rolled_back' && r.scoreDelta != null && Number.isFinite(Number(r.scoreDelta));

      if (hasBoth || hasDelta) {
        const deltaSpan = document.createElement('span');
        deltaSpan.className = 'rsi-run-delta';
        const deltaNum = hasDelta ? Number(r.scoreDelta) : Number(r.candidateScore) - Number(r.baselineScore);
        const sign = deltaNum > 0 ? '+' : '';
        if (hasBoth) {
          deltaSpan.textContent = `${Number(r.baselineScore).toFixed(1)}→${Number(r.candidateScore).toFixed(1)} (${sign}${deltaNum.toFixed(1)})`;
        } else {
          deltaSpan.textContent = `${sign}${deltaNum.toFixed(1)}`;
        }
        head.appendChild(deltaSpan);
      }

      li.appendChild(head);

      if (r.summary) {
        const sumDiv = document.createElement('div');
        sumDiv.className = 'rsi-run-summary';
        sumDiv.textContent = String(r.summary);
        li.appendChild(sumDiv);
      }

      dom.deaiRoundsList.appendChild(li);
    }
    dom.deaiRoundsWrap.classList.remove('hidden');
  } else {
    dom.deaiRoundsWrap.classList.add('hidden');
  }
}

async function fetchDeaiRsiStatus() {
  try {
    const data = await apiGet('/api/reply-copilot/deai-rsi/status');
    applyDeaiRsiStatus(data);
    return data;
  } catch (_err) {
    // Gracefully ignore 404 or offline errors when talking to an older server.
    return null;
  }
}

async function runDeaiRsiRound() {
  if (state.deaiBusy) return;
  if (!state.online) {
    showToast('本地引擎未连接，请先启动本地服务');
    return;
  }

  state.deaiBusy = true;
  dom.runDeaiRsiBtn.disabled = true;
  dom.deaiRollbackBtn.disabled = true;

  const startedAt = performance.now();
  dom.runDeaiRsiBtn.textContent = '🥊 红蓝对抗中… 0.0s';
  if (state.deaiTimerId) clearInterval(state.deaiTimerId);
  state.deaiTimerId = setInterval(() => {
    const sec = ((performance.now() - startedAt) / 1000).toFixed(1);
    dom.runDeaiRsiBtn.textContent = `🥊 红蓝对抗中… ${sec}s`;
  }, 150);

  try {
    const res = await apiPost('/api/reply-copilot/deai-rsi/run', { rounds: 1 });
    if (res && res.status) {
      applyDeaiRsiStatus(res.status);
    }
    await Promise.all([fetchRsiStatus(), fetchDeaiRsiStatus()]);

    const result = (res && res.result) || {};
    const latestRound =
      res && res.status && Array.isArray(res.status.recentRounds) && res.status.recentRounds[0]
        ? res.status.recentRounds[0]
        : null;
    const deltaPart =
      latestRound && latestRound.scoreDelta != null && Number.isFinite(Number(latestRound.scoreDelta))
        ? `（${Number(latestRound.scoreDelta) >= 0 ? '+' : ''}${Number(latestRound.scoreDelta).toFixed(1)} 分）`
        : '';
    const ticsArr =
      latestRound && Array.isArray(latestRound.hiddenTics) && latestRound.hiddenTics.length > 0
        ? latestRound.hiddenTics.slice(0, 3).join('、')
        : '';
    const ticsNote = ticsArr ? ` · 抓出：${ticsArr}` : '';

    if (result.promotedCount > 0 || (latestRound && latestRound.status === 'promoted')) {
      showToast(`去AI红蓝对抗已晋升${deltaPart}${ticsNote}`, 3800);
    } else if (latestRound && latestRound.status === 'rejected') {
      showToast(`门禁已拦截${deltaPart}，保持当前规则未改动${ticsNote}`, 3800);
    } else {
      showToast(result.summary || `去AI红蓝对抗完成${deltaPart}`, 3400);
    }
  } catch (err) {
    showToast(`红蓝对抗失败：${err.message}`, 3400);
  } finally {
    if (state.deaiTimerId) {
      clearInterval(state.deaiTimerId);
      state.deaiTimerId = null;
    }
    state.deaiBusy = false;
    dom.runDeaiRsiBtn.disabled = false;
    dom.runDeaiRsiBtn.textContent = '🥊 跑一轮去AI红蓝对抗';
    dom.deaiRollbackBtn.disabled = !(state.deaiRsi && state.deaiRsi.canRollback);
  }
}

async function runDeaiRsiRollback() {
  if (state.deaiBusy) return;
  if (!state.online) {
    showToast('本地引擎未连接');
    return;
  }

  state.deaiBusy = true;
  dom.runDeaiRsiBtn.disabled = true;
  dom.deaiRollbackBtn.disabled = true;
  dom.deaiRollbackBtn.textContent = '回滚中…';

  try {
    const res = await apiPost('/api/reply-copilot/deai-rsi/rollback', {});
    if (res && res.status) {
      applyDeaiRsiStatus(res.status);
    }
    await fetchRsiStatus();
    showToast(`已回滚去AI对抗规则${res && res.restoredFrom ? `（${res.restoredFrom}）` : ''}`, 2800);
  } catch (err) {
    showToast(`回滚失败：${err.message}`, 3000);
  } finally {
    state.deaiBusy = false;
    dom.runDeaiRsiBtn.disabled = false;
    dom.deaiRollbackBtn.textContent = '↩️ 回滚';
    dom.deaiRollbackBtn.disabled = !(state.deaiRsi && state.deaiRsi.canRollback);
  }
}

// ---------- Captured Tweet UI ----------

function clampDisplayText(raw) {
  const clean = String(raw || '').trim();
  if (clean.length <= MAX_DISPLAY_TEXT_CHARS) return clean;
  const headLen = Math.floor(MAX_DISPLAY_TEXT_CHARS * 0.65);
  const tailLen = MAX_DISPLAY_TEXT_CHARS - headLen - 40;
  return `${clean.slice(0, headLen).trimEnd()}\n\n[…中段超长略，已保留开头与结尾…]\n\n${clean.slice(-tailLen).trimStart()}`;
}

function renderTweetCard() {
  const {
    authorName,
    authorHandle,
    tweetUrl,
    tweetText,
    quotedText,
    threadContext,
    contentKind,
    isTruncated,
  } = state.tweet;

  if (authorHandle && authorName && authorName !== authorHandle.replace(/^@/, '')) {
    dom.authorHandleBadge.textContent = `${authorName} (${authorHandle})`;
  } else if (authorHandle) {
    dom.authorHandleBadge.textContent = authorHandle;
  } else if (authorName) {
    dom.authorHandleBadge.textContent = authorName;
  } else if (tweetText) {
    dom.authorHandleBadge.textContent = '手动输入原推';
  } else {
    dom.authorHandleBadge.textContent = '未选中推文';
  }

  if (tweetUrl && /^https:\/\/(x|twitter)\.com\//.test(tweetUrl)) {
    dom.tweetUrlLink.href = tweetUrl;
    dom.tweetUrlLink.classList.remove('hidden');
  } else {
    dom.tweetUrlLink.href = '#';
    dom.tweetUrlLink.classList.add('hidden');
  }

  const displayText = clampDisplayText(tweetText || '');
  if (dom.tweetTextInput.value !== displayText) {
    dom.tweetTextInput.value = displayText;
  }

  // Content kind badge (X Article / Self-Thread / Article Card) & truncation hint
  const charCount = (tweetText || '').length;
  const countStr = charCount.toLocaleString('en-US');
  let badgeText = '';
  let isCardKind = false;

  if (contentKind === 'article') {
    badgeText = `📄 X 长文 · ${countStr} 字`;
  } else if (contentKind === 'thread') {
    badgeText = `🧵 连载串 · ${countStr} 字`;
  } else if (contentKind === 'article-card') {
    badgeText = `📄 长文卡片预览 · ${countStr} 字`;
    isCardKind = true;
  } else if (charCount >= 600) {
    badgeText = `📝 长帖 · ${countStr} 字`;
  }

  const showBadge = Boolean(badgeText);
  const showTruncated = Boolean(isTruncated);
  dom.contentKindBadge.textContent = badgeText;
  dom.contentKindBadge.classList.toggle('hidden', !showBadge);
  dom.contentKindBadge.classList.toggle('is-card', isCardKind);
  dom.truncatedHint.classList.toggle('hidden', !showTruncated);
  dom.contentMetaRow.classList.toggle('hidden', !showBadge && !showTruncated);

  const hasQuoted = Boolean(quotedText && quotedText.trim());
  const hasThread = Boolean(threadContext && threadContext.trim());

  if (hasQuoted || hasThread) {
    const tags = [];
    if (hasQuoted) tags.push('引用推文');
    if (hasThread) tags.push('前文上下文');
    dom.contextSummary.textContent = `📎 已附带 ${tags.join(' + ')}（点击查看）`;

    dom.quotedBlock.classList.toggle('hidden', !hasQuoted);
    dom.quotedTextPreview.textContent = quotedText || '';

    dom.threadBlock.classList.toggle('hidden', !hasThread);
    dom.threadTextPreview.textContent = threadContext || '';

    dom.contextDetails.classList.remove('hidden');
  } else {
    dom.contextDetails.classList.add('hidden');
    dom.contextDetails.open = false;
  }
}

function loadTweetPayload(payload, { autoGenerate = false } = {}) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.pickedAt && payload.pickedAt <= state.lastProcessedPickAt) {
    return;
  }
  if (payload.pickedAt) {
    state.lastProcessedPickAt = payload.pickedAt;
  }

  const validKinds = ['article', 'article-card', 'thread', 'tweet'];
  const kind = validKinds.includes(payload.contentKind) ? payload.contentKind : 'tweet';

  state.tweet = {
    tweetText: clampDisplayText(payload.tweetText || ''),
    authorName: String(payload.authorName || '').trim(),
    authorHandle: String(payload.authorHandle || '').trim(),
    tweetUrl: String(payload.tweetUrl || '').trim(),
    quotedText: String(payload.quotedText || '').trim(),
    threadContext: String(payload.threadContext || '').trim(),
    contentKind: kind,
    isTruncated: Boolean(payload.isTruncated),
    tabId: payload.tabId || state.tweet.tabId || null,
  };

  renderTweetCard();

  if (payload.autoGenerate) {
    try {
      const store = getSessionStorage();
      store.set({ latestTweet: { ...payload, autoGenerate: false } }).catch(() => {});
    } catch (_err) {
      // Ignore storage write issues.
    }
  }

  if (autoGenerate && state.tweet.tweetText) {
    generateReplies();
  }
}

// ---------- Active X Tab Communication ----------

async function findActiveXTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const active = tabs && tabs[0];
  if (active && active.id && active.url && /^https:\/\/(x|twitter)\.com\//.test(active.url)) {
    return active;
  }
  if (state.tweet.tabId) {
    try {
      const remembered = await chrome.tabs.get(state.tweet.tabId);
      if (remembered && remembered.id && remembered.url && /^https:\/\/(x|twitter)\.com\//.test(remembered.url)) {
        return remembered;
      }
    } catch (_err) {
      // Tab closed
    }
  }
  return null;
}

async function grabVisibleTweetFromTab({ silent = false } = {}) {
  try {
    const tab = await findActiveXTab();
    if (!tab) {
      if (!silent) showToast('请先切换到 x.com 页面再抓取帖子');
      return false;
    }
    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'HUSH_GRAB_VISIBLE_TWEET' });
    if (resp && resp.ok && resp.payload) {
      loadTweetPayload({ ...resp.payload, tabId: tab.id }, { autoGenerate: false });
      if (!silent) showToast('已抓取当前页面帖子');
      return true;
    }
    if (!silent) showToast((resp && resp.reason) || '当前页面未检测到帖子');
    return false;
  } catch (_err) {
    if (!silent) showToast('无法读取当前页面，请刷新 X 标签页后重试');
    return false;
  }
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_err) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_e2) {
      return false;
    }
  }
}

async function insertReplyIntoX(text, btnEl) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return;

  try {
    const tab = await findActiveXTab();
    if (!tab) {
      await copyToClipboard(cleanText);
      showToast('当前不是 X 页面，已自动复制到剪贴板');
      return;
    }

    const resp = await chrome.tabs.sendMessage(tab.id, {
      type: 'HUSH_INSERT_REPLY',
      text: cleanText,
      tweetUrl: state.tweet.tweetUrl || '',
    });

    if (resp && resp.ok) {
      showToast('已填入 X 回复框，请人工核对后手动发送');
      if (btnEl) {
        const orig = btnEl.textContent;
        btnEl.textContent = '✓ 已填入';
        btnEl.classList.add('is-done');
        setTimeout(() => {
          btnEl.textContent = orig;
          btnEl.classList.remove('is-done');
        }, 1800);
      }
      return;
    }

    await copyToClipboard(cleanText);
    showToast(`${(resp && resp.reason) || '未找到回复框'}，已自动复制到剪贴板`);
  } catch (_err) {
    await copyToClipboard(cleanText);
    showToast('无法连接 X 页面，已复制到剪贴板（直接 ⌘V / Ctrl+V 粘贴）');
  }
}

// ---------- Generation & Results Rendering ----------

function showError(title, desc, kind = 'other') {
  state.errorKind = kind;
  dom.errorTitle.textContent = title || '生成失败';
  dom.errorDesc.textContent = desc || '';
  dom.errorBanner.classList.remove('hidden');
}

function hideError() {
  state.errorKind = null;
  dom.errorBanner.classList.add('hidden');
}

function startLoadingUI(engineId) {
  state.generating = true;
  dom.generateBtn.disabled = true;
  dom.regenerateBtn.disabled = true;
  hideError();
  dom.fallbackBanner.classList.add('hidden');
  dom.emptyState.classList.add('hidden');
  dom.resultsSection.classList.add('hidden');
  dom.loadingSection.classList.remove('hidden');

  const activeId =
    engineId === 'auto' && state.status && state.status.recommendedEngine
      ? state.status.recommendedEngine
      : engineId;
  const label = engineShortName(activeId);
  dom.loadingLabel.textContent = `正在调用 ${label} 生成…`;

  const startedAt = performance.now();
  dom.loadingTimer.textContent = '0.0s';
  if (state.timerId) clearInterval(state.timerId);
  state.timerId = setInterval(() => {
    const sec = ((performance.now() - startedAt) / 1000).toFixed(1);
    dom.loadingTimer.textContent = `${sec}s`;
  }, 100);
}

function stopLoadingUI() {
  state.generating = false;
  dom.generateBtn.disabled = false;
  dom.regenerateBtn.disabled = false;
  dom.loadingSection.classList.add('hidden');
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
}

function formatReplyHeading(index, angleTitle, angleTag) {
  const title = String(angleTitle || `角度 ${index + 1}`).trim();
  const tag = String(angleTag || '').trim();
  if (!tag) return `${index + 1}. ${title}`;
  if (title.includes(tag) || title.includes(`（${tag}）`) || title.includes(`(${tag})`)) {
    return `${index + 1}. ${title}`;
  }
  return `${index + 1}. ${title}（${tag}）`;
}

function renderResults(data) {
  state.lastResult = data;
  state.lastSessionId = String(data.sessionId || '');

  // Fallback notice if auto mode stepped down
  if (data.fallbackFrom) {
    dom.fallbackText.textContent = `主引擎 ${engineDisplayName(data.fallbackFrom)} 暂不可用，已自动回退到 ${engineDisplayName(data.engineUsed)}。`;
    dom.fallbackBanner.classList.remove('hidden');
  } else {
    dom.fallbackBanner.classList.add('hidden');
  }

  const elapsedSec = Number.isFinite(Number(data.elapsedMs))
    ? `${(Number(data.elapsedMs) / 1000).toFixed(1)}s`
    : '';
  const qs = data.qualityScore;
  const hasQuality = qs && Number.isFinite(Number(qs.totalScore));
  const qualityPart = hasQuality ? ` · 活人分 ${Math.round(Number(qs.totalScore))}` : '';
  dom.resultEngineMeta.textContent = `引擎：${engineDisplayName(data.engineUsed)}${elapsedSec ? ` · ${elapsedSec}` : ''}${qualityPart}`;
  if (hasQuality) {
    const issues = Array.isArray(qs.issues) ? qs.issues.filter(Boolean) : [];
    dom.resultEngineMeta.title =
      issues.length > 0
        ? `活人分诊断：\n- ${issues.join('\n- ')}`
        : '质量检测通过：无明显 AI 味或重复漂移';
  } else {
    dom.resultEngineMeta.title = '';
  }

  dom.hookAnalysisEl.textContent = String(data.hookAnalysis || '').trim();

  dom.repliesList.innerHTML = '';
  const replies = Array.isArray(data.replies) ? data.replies : [];
  const engineUsed = data.engineUsed || state.selectedEngine || 'auto';

  replies.forEach((reply, idx) => {
    const li = document.createElement('li');
    li.className = 'reply-item';

    const replyId = String(reply.id || `opt_${idx + 1}`);
    const angleTitle = String(reply.angleTitle || '');
    const originalText = String(reply.text || '').trim();

    const heading = document.createElement('h3');
    heading.className = 'reply-heading';
    heading.textContent = formatReplyHeading(idx, reply.angleTitle, reply.angleTag);

    const quote = document.createElement('div');
    quote.className = 'reply-quote';
    quote.contentEditable = 'true';
    quote.spellcheck = false;
    quote.title = '点击可直接微调文字';
    quote.textContent = originalText;

    const actions = document.createElement('div');
    actions.className = 'reply-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'action-btn';
    copyBtn.textContent = '📋 复制';
    copyBtn.addEventListener('click', async () => {
      const currentText = quote.textContent.trim();
      const ok = await copyToClipboard(currentText);
      if (ok) {
        copyBtn.textContent = '✓ 已复制';
        copyBtn.classList.add('is-done');
        showToast('已复制到剪贴板');
        sendRsiFeedback({
          action: 'copy',
          replyId,
          originalText,
          finalText: currentText,
          angleTitle,
          engineUsed,
        });
        setTimeout(() => {
          copyBtn.textContent = '📋 复制';
          copyBtn.classList.remove('is-done');
        }, 1600);
      } else {
        showToast('复制失败，请手动选中复制');
      }
    });

    const insertBtn = document.createElement('button');
    insertBtn.type = 'button';
    insertBtn.className = 'action-btn is-primary-action';
    insertBtn.textContent = '✍️ 填入回复框';
    insertBtn.addEventListener('click', () => {
      const currentText = quote.textContent.trim();
      sendRsiFeedback({
        action: 'insert',
        replyId,
        originalText,
        finalText: currentText,
        angleTitle,
        engineUsed,
      });
      insertReplyIntoX(currentText, insertBtn);
    });

    const recordBtn = document.createElement('button');
    recordBtn.type = 'button';
    recordBtn.className = 'action-btn';
    recordBtn.textContent = '✅ 记入今日互动';
    recordBtn.addEventListener('click', async () => {
      if (recordBtn.disabled) return;
      recordBtn.disabled = true;
      const currentText = quote.textContent.trim();
      try {
        const res = await apiPost('/api/reply-copilot/record', {
          authorHandle: state.tweet.authorHandle || '',
          tweetUrl: state.tweet.tweetUrl || '',
          angleTitle,
          replyText: currentText,
          engineUsed,
        });
        if (Number.isFinite(Number(res.dailyCommentsDone))) {
          dom.dailyCountBadge.textContent = `今日已评 ${res.dailyCommentsDone}`;
        }
        recordBtn.textContent = '✓ 已记入';
        recordBtn.classList.add('is-done');
        showToast(`已记入今日互动（今日已评 ${res.dailyCommentsDone ?? '+1'}）`);
        sendRsiFeedback({
          action: 'record',
          replyId,
          originalText,
          finalText: currentText,
          angleTitle,
          engineUsed,
        });
      } catch (err) {
        recordBtn.disabled = false;
        showToast(`记录失败：${err.message}`);
      }
    });

    // Discreet RSI micro-feedback buttons (👍 / 👎)
    const feedbackGroup = document.createElement('div');
    feedbackGroup.className = 'reply-feedback-group';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'action-btn micro-btn';
    upBtn.textContent = '👍';
    upBtn.title = '很像我 — 纳入个人语感样本';

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'action-btn micro-btn';
    downBtn.textContent = '👎';
    downBtn.title = '太 AI / 不满意';

    const dislikeRow = document.createElement('div');
    dislikeRow.className = 'dislike-reasons-row hidden';

    const reasonLabel = document.createElement('span');
    reasonLabel.className = 'dislike-reason-label';
    reasonLabel.textContent = '哪里不对味：';
    dislikeRow.appendChild(reasonLabel);

    for (const reason of DISLIKE_REASONS) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'reason-pill';
      pill.textContent = reason;
      pill.addEventListener('click', () => {
        sendRsiFeedback({
          action: 'downvote',
          dislikeReason: reason,
          replyId,
          originalText,
          finalText: quote.textContent.trim(),
          angleTitle,
          engineUsed,
        });
        upBtn.classList.remove('is-done');
        downBtn.classList.add('is-downvoted');
        downBtn.title = `已反馈：${reason}`;
        dislikeRow.classList.add('hidden');
        showToast(`已记录反馈（${reason}）`);
      });
      dislikeRow.appendChild(pill);
    }

    upBtn.addEventListener('click', () => {
      sendRsiFeedback({
        action: 'upvote',
        replyId,
        originalText,
        finalText: quote.textContent.trim(),
        angleTitle,
        engineUsed,
      });
      upBtn.classList.add('is-done');
      downBtn.classList.remove('is-downvoted');
      dislikeRow.classList.add('hidden');
      showToast('已记为高分样本');
    });

    downBtn.addEventListener('click', () => {
      dislikeRow.classList.toggle('hidden');
    });

    feedbackGroup.appendChild(upBtn);
    feedbackGroup.appendChild(downBtn);

    actions.appendChild(copyBtn);
    actions.appendChild(insertBtn);
    actions.appendChild(recordBtn);
    actions.appendChild(feedbackGroup);

    li.appendChild(heading);
    li.appendChild(quote);
    li.appendChild(actions);
    li.appendChild(dislikeRow);
    dom.repliesList.appendChild(li);
  });

  // Render matched local posts chips if any
  const matched = Array.isArray(data.matchedMyPosts) ? data.matchedMyPosts : [];
  dom.matchedPostsChips.innerHTML = '';
  if (matched.length > 0) {
    for (const post of matched) {
      const chip = document.createElement('div');
      chip.className = 'post-chip';

      const head = document.createElement('div');
      head.className = 'post-chip-head';
      const dayPrefix = post.day ? `Day ${post.day} · ` : '';
      head.textContent = `${dayPrefix}${post.title || post.id || ''}`;
      chip.appendChild(head);

      if (post.reason) {
        const reason = document.createElement('div');
        reason.className = 'post-chip-reason';
        reason.textContent = post.reason;
        chip.appendChild(reason);
      }

      dom.matchedPostsChips.appendChild(chip);
    }
    dom.matchedPostsWrap.classList.remove('hidden');
  } else {
    dom.matchedPostsWrap.classList.add('hidden');
  }

  dom.emptyState.classList.add('hidden');
  dom.resultsSection.classList.remove('hidden');
}

async function generateReplies() {
  const tweetText = dom.tweetTextInput.value.trim();
  state.tweet.tweetText = tweetText;

  if (!tweetText) {
    showError('原推内容为空', '请先在 X 帖子下点击「✨ 回帖」，或点击「抓取当前页帖子」/ 手动粘贴文字。');
    dom.tweetTextInput.focus();
    return;
  }

  // Cancel any in-flight generation
  if (state.abortController) {
    state.abortController.abort();
  }
  const controller = new AbortController();
  state.abortController = controller;
  const seq = ++state.requestSeq;

  const engine = dom.engineSelect.value || 'auto';
  state.selectedEngine = engine;
  startLoadingUI(engine);

  try {
    const data = await apiPost(
      '/api/reply-copilot/generate',
      {
        tweetText,
        authorName: state.tweet.authorName || '',
        authorHandle: state.tweet.authorHandle || '',
        tweetUrl: state.tweet.tweetUrl || '',
        quotedText: state.tweet.quotedText || '',
        threadContext: state.tweet.threadContext || '',
        contentKind: state.tweet.contentKind || 'tweet',
        engine,
        customHint: dom.customHintInput.value.trim(),
        includeMyPosts: Boolean(dom.includeMyPostsToggle.checked),
      },
      controller.signal
    );

    if (seq !== state.requestSeq) return;
    stopLoadingUI();
    renderHealth(true);
    renderResults(data);
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (seq !== state.requestSeq) return;
    stopLoadingUI();

    const msg = String(err && err.message ? err.message : err);
    if (err && err.status === 404) {
      renderHealth('stale');
      showError(
        '需重启本地工作台',
        '检测到旧版工作台进程，请重启 npm start 后点击重试',
        'stale'
      );
    } else if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('ERR_CONNECTION')) {
      renderHealth('offline');
      showError(
        '无法连接本地引擎 (127.0.0.1:4310)',
        '请先在项目目录终端运行 npm start，然后点击右侧「重试」。',
        'connection'
      );
    } else {
      showError('生成回复失败', msg, 'other');
    }
  }
}

// ---------- Event Listeners ----------

dom.healthPill.addEventListener('click', async () => {
  renderHealth('checking');
  const ok = await fetchStatus();
  if (ok) {
    showToast('本地引擎已连接');
  } else if (state.healthMode === 'stale') {
    showToast('检测到旧版工作台进程，请重启 npm start');
  } else {
    showToast('未检测到本地服务，请运行 npm start');
  }
});

function setDrawerOpen(which) {
  const openRsi = which === 'rsi';
  const openConfig = which === 'config';

  dom.rsiDrawer.classList.toggle('hidden', !openRsi);
  dom.rsiToggleBtn.classList.toggle('is-active', openRsi);
  dom.rsiToggleBtn.setAttribute('aria-expanded', String(openRsi));

  dom.configDrawer.classList.toggle('hidden', !openConfig);
  dom.configToggleBtn.classList.toggle('is-active', openConfig);
  dom.configToggleBtn.setAttribute('aria-expanded', String(openConfig));
}

dom.rsiToggleBtn.addEventListener('click', () => {
  const willOpen = dom.rsiDrawer.classList.contains('hidden');
  setDrawerOpen(willOpen ? 'rsi' : null);
  if (willOpen) {
    fetchRsiStatus();
    fetchDeaiRsiStatus();
  }
});

dom.configToggleBtn.addEventListener('click', () => {
  const willOpen = dom.configDrawer.classList.contains('hidden');
  setDrawerOpen(willOpen ? 'config' : null);
});

dom.rsiEvolveBtn.addEventListener('click', () => {
  runRsiEvolution();
});

dom.rsiRollbackBtn.addEventListener('click', () => {
  runRsiRollback();
});

dom.runDeaiRsiBtn.addEventListener('click', () => {
  runDeaiRsiRound();
});

dom.deaiRollbackBtn.addEventListener('click', () => {
  runDeaiRsiRollback();
});

dom.engineSelect.addEventListener('change', () => {
  state.selectedEngine = dom.engineSelect.value;
  if (state.online) {
    saveConfig({ engineOnly: true });
  }
});

dom.saveConfigBtn.addEventListener('click', () => {
  saveConfig({ clearApiKey: false, engineOnly: false });
});

dom.clearApiKeyBtn.addEventListener('click', () => {
  saveConfig({ clearApiKey: true, engineOnly: false });
});

dom.grabTweetBtn.addEventListener('click', () => {
  grabVisibleTweetFromTab({ silent: false });
});

dom.clearContextBtn.addEventListener('click', () => {
  state.tweet.quotedText = '';
  state.tweet.threadContext = '';
  renderTweetCard();
  showToast('已清除附带的引用与上下文');
});

dom.tweetTextInput.addEventListener('input', () => {
  state.tweet.tweetText = dom.tweetTextInput.value;
});

dom.tweetTextInput.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    generateReplies();
  }
});

dom.customHintInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    generateReplies();
  }
});

dom.generateBtn.addEventListener('click', () => {
  generateReplies();
});

dom.regenerateBtn.addEventListener('click', () => {
  if (state.lastResult) {
    sendRsiFeedback({
      action: 'regenerate',
      replyId: '',
      originalText: '',
      finalText: '',
      angleTitle: '',
      engineUsed: state.lastResult.engineUsed || state.selectedEngine || 'auto',
    });
  }
  generateReplies();
});

dom.retryBtn.addEventListener('click', async () => {
  if (!state.online) {
    renderHealth('checking');
    const ok = await fetchStatus();
    if (!ok) return;
    if (!dom.tweetTextInput.value.trim()) {
      showToast('本地引擎已连接');
      return;
    }
  }
  generateReplies();
});

// Quiet auto-reconnect on window focus / visibility restore
window.addEventListener('focus', () => {
  if (!document.hidden && !state.online && !state.generating) {
    fetchStatus();
  }
});

document.addEventListener('visibilitychange', () => {
  syncReconnectLoop();
  if (!document.hidden && !state.online && !state.generating) {
    fetchStatus();
  }
});

// Listen for real-time tweet picks from background.js
chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.type !== 'HUSH_TWEET_UPDATED' || !message.payload) return;
  loadTweetPayload(message.payload, { autoGenerate: Boolean(message.payload.autoGenerate) });
});

// Backup sync via storage.onChanged in case message fired during mount
chrome.storage.onChanged.addListener((changes, areaName) => {
  if ((areaName === 'session' || areaName === 'local') && changes.latestTweet && changes.latestTweet.newValue) {
    const val = changes.latestTweet.newValue;
    const prev = changes.latestTweet.oldValue;
    if (prev && prev.pickedAt === val.pickedAt && val.autoGenerate === false) {
      return;
    }
    loadTweetPayload(val, { autoGenerate: Boolean(val.autoGenerate) });
  }
});

// ---------- Initial Bootstrap ----------

async function init() {
  const statusPromise = fetchStatus();

  // Check if user just clicked "✨ 回帖" before side panel opened
  let loadedFromStorage = false;
  try {
    const store = getSessionStorage();
    const res = await store.get('latestTweet');
    const latest = res && res.latestTweet;
    if (latest && latest.tweetText) {
      loadedFromStorage = true;
      const isFresh = latest.pickedAt && Date.now() - latest.pickedAt < 5 * 60 * 1000;
      const shouldAutoGen = Boolean(latest.autoGenerate && isFresh);

      await statusPromise;
      loadTweetPayload(latest, { autoGenerate: shouldAutoGen });
    }
  } catch (_err) {
    // Ignore storage read issues
  }

  await statusPromise;

  // If opened directly from toolbar icon with no recent picked tweet, grab visible X tweet quietly.
  if (!loadedFromStorage) {
    await grabVisibleTweetFromTab({ silent: true });
  }
}

init();
