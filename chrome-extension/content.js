'use strict';

(() => {
  if (window.__HUSH_AI_CONTENT_INITIALIZED__) return;
  window.__HUSH_AI_CONTENT_INITIALIZED__ = true;

  const BTN_CLASS = 'hush-ai-reply-btn';
  const WRAP_CLASS = 'hush-ai-btn-wrap';
  const INJECTED_ATTR = 'data-hush-injected';
  const MAX_EXTRACTED_CHARS = 12000;

  const ARTICLE_CONTAINER_SELECTOR = [
    '[data-testid="twitterArticleReadView"]',
    '[data-testid="twitterArticleRichTextView"]',
    '[data-testid="longformRichTextComponent"]',
    '[data-testid="article-content"]',
    '[data-testid="twitter-article-title"]',
  ].join(', ');

  const ARTICLE_BLOCK_SELECTOR = [
    '[data-block="true"]',
    '.longform-unstyled',
    '.longform-header-one',
    '.longform-header-two',
    '.longform-header-three',
    '.longform-blockquote',
    '.longform-unordered-list-item',
    '.longform-ordered-list-item',
    'pre',
    'p',
    'h1',
    'h2',
    'h3',
    'li',
  ].join(', ');

  let lastPickedArticle = null;
  let lastPickedTweetUrl = '';
  let lastInsertedText = '';
  let scanScheduled = false;

  // ---------- Theme Detection (Light / Dim / Lights Out) ----------

  function syncThemeAttribute() {
    try {
      const bg = getComputedStyle(document.body || document.documentElement).backgroundColor || '';
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        document.documentElement.setAttribute('data-hush-theme', lum < 128 ? 'dark' : 'light');
        return;
      }
    } catch (_err) {
      // Fallback to prefers-color-scheme below.
    }
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-hush-theme', prefersDark ? 'dark' : 'light');
  }

  // ---------- Text & URL Helpers (Text-Only) ----------

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function extractReadableText(root, { ignoreChrome = false, skipNode = null } = {}) {
    if (!root) return '';
    const parts = [];

    function walk(node) {
      if (!node || node === skipNode) return;
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'NOSCRIPT') {
        return;
      }
      if (ignoreChrome) {
        if (tag === 'BUTTON' || tag === 'NAV' || tag === 'TIME') return;
        const role = node.getAttribute('role');
        if (role === 'group' || role === 'button' || role === 'navigation') return;
        const testId = node.getAttribute('data-testid') || '';
        if (
          testId === 'User-Name' ||
          testId === 'reply' ||
          testId === 'retweet' ||
          testId === 'like' ||
          testId === 'bookmark' ||
          testId === 'app-text-transition-container'
        ) {
          return;
        }
      }
      if (tag === 'BR') {
        parts.push('\n');
        return;
      }
      if (tag === 'IMG') {
        const alt = node.getAttribute('alt');
        if (alt) parts.push(alt);
        return;
      }
      for (const child of node.childNodes) {
        walk(child);
      }
    }

    walk(root);
    return parts
      .join('')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function clampLongText(text, maxChars = MAX_EXTRACTED_CHARS) {
    const clean = String(text || '').trim();
    if (clean.length <= maxChars) return clean;
    const headLen = Math.floor(maxChars * 0.65);
    const tailLen = maxChars - headLen - 40;
    return `${clean.slice(0, headLen).trimEnd()}\n\n[…中段超长略，已保留开头与结尾…]\n\n${clean.slice(-tailLen).trimStart()}`;
  }

  function normalizeStatusUrl(rawHref) {
    if (!rawHref) return '';
    try {
      const url = new URL(rawHref, window.location.origin);
      const statusMatch = url.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
      if (statusMatch) {
        return `https://x.com/${statusMatch[1]}/status/${statusMatch[2]}`;
      }
      const articleMatch = url.pathname.match(/^\/([^/]+)\/articles?\/([^/?#]+)/);
      if (articleMatch) {
        return `https://x.com/${articleMatch[1]}/articles/${articleMatch[2]}`;
      }
      return '';
    } catch (_err) {
      return '';
    }
  }

  function extractStatusId(urlStr) {
    if (!urlStr) return '';
    const match = String(urlStr).match(/\/status\/(\d+)/);
    return match ? match[1] : '';
  }

  function isArticlePageUrl(urlStr) {
    return /^https?:\/\/(?:x|twitter)\.com\/[^/]+\/articles?\/[^/?#]+/.test(String(urlStr || ''));
  }

  function parseUserNameBlock(userNameEl, fallbackUrl) {
    let authorName = '';
    let authorHandle = '';

    if (userNameEl) {
      const spans = userNameEl.querySelectorAll('span');
      for (const sp of spans) {
        const txt = (sp.textContent || '').trim();
        if (!txt || txt === '·' || txt === '@') continue;
        if (!authorHandle && /^@[A-Za-z0-9_]{1,30}$/.test(txt)) {
          authorHandle = txt;
          continue;
        }
        if (!authorName && !txt.startsWith('@') && sp.children.length === 0) {
          authorName = txt;
        }
      }

      if (!authorHandle) {
        const fullText = (userNameEl.textContent || '').trim();
        const handleMatch = fullText.match(/@[A-Za-z0-9_]{1,30}/);
        if (handleMatch) authorHandle = handleMatch[0];
      }
    }

    if (!authorHandle && fallbackUrl) {
      const urlMatch = fallbackUrl.match(/^https:\/\/x\.com\/([^/]+)\/(?:status|articles?)\/[^/?#]+/);
      if (urlMatch && urlMatch[1] && urlMatch[1] !== 'i') {
        authorHandle = `@${urlMatch[1]}`;
      }
    }

    if (!authorName && authorHandle) {
      authorName = authorHandle.replace(/^@/, '');
    }

    return { authorName, authorHandle };
  }

  function isInsideNestedQuoteCard(el, article, primaryUserNameEl) {
    let cur = el.parentElement;
    while (cur && cur !== article) {
      const nestedUser = cur.querySelector('[data-testid="User-Name"]');
      if (nestedUser && primaryUserNameEl && nestedUser !== primaryUserNameEl && !cur.contains(primaryUserNameEl)) {
        return true;
      }
      if (cur.getAttribute('role') === 'link' && cur.tagName === 'DIV') {
        if (nestedUser && (!primaryUserNameEl || nestedUser !== primaryUserNameEl)) {
          return true;
        }
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function extractTweetUrl(article, primaryUserNameEl) {
    const timeEls = article.querySelectorAll('time');
    for (const t of timeEls) {
      if (isInsideNestedQuoteCard(t, article, primaryUserNameEl)) continue;
      const anchor = t.closest('a[href*="/status/"], a[href*="/article"]');
      if (anchor) {
        const normalized = normalizeStatusUrl(anchor.getAttribute('href'));
        if (normalized) return normalized;
      }
    }

    const anchors = article.querySelectorAll('a[href*="/status/"], a[href*="/article"]');
    for (const a of anchors) {
      if (isInsideNestedQuoteCard(a, article, primaryUserNameEl)) continue;
      const normalized = normalizeStatusUrl(a.getAttribute('href'));
      if (normalized) return normalized;
    }

    const pageUrl = normalizeStatusUrl(window.location.href);
    return pageUrl || '';
  }

  // ---------- X Articles (X 长文) Extraction ----------

  function isChromeOrMetadataNode(node, boundaryRoot) {
    let cur = node;
    while (cur && cur !== boundaryRoot) {
      if (cur.nodeType === Node.ELEMENT_NODE) {
        const tag = cur.tagName;
        if (tag === 'BUTTON' || tag === 'NAV' || tag === 'TIME') return true;
        const role = cur.getAttribute('role');
        if (role === 'group' || role === 'navigation') return true;
        const testId = cur.getAttribute('data-testid') || '';
        if (
          testId === 'User-Name' ||
          testId === 'reply' ||
          testId === 'retweet' ||
          testId === 'like' ||
          testId === 'bookmark'
        ) {
          return true;
        }
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function extractXArticleFromRoot(root) {
    if (!root || root.nodeType !== Node.ELEMENT_NODE) return null;

    const hasArticleMarker =
      (typeof root.matches === 'function' && root.matches(ARTICLE_CONTAINER_SELECTOR)) ||
      Boolean(root.querySelector(ARTICLE_CONTAINER_SELECTOR));
    if (!hasArticleMarker) return null;

    const viewRoot =
      typeof root.matches === 'function' && root.matches('[data-testid="twitterArticleReadView"]')
        ? root
        : root.querySelector('[data-testid="twitterArticleReadView"]') || root;

    const titleEl =
      viewRoot.querySelector('[data-testid="twitter-article-title"]') ||
      Array.from(viewRoot.querySelectorAll('h1')).find((h) => !isChromeOrMetadataNode(h, viewRoot)) ||
      null;
    const title = titleEl ? extractReadableText(titleEl, { ignoreChrome: true }) : '';

    const bodyRoot =
      viewRoot.querySelector(
        '[data-testid="twitterArticleRichTextView"], [data-testid="longformRichTextComponent"], [data-testid="article-content"]'
      ) || viewRoot;

    const rawBlocks = Array.from(bodyRoot.querySelectorAll(ARTICLE_BLOCK_SELECTOR));
    const blockSet = new Set(rawBlocks);
    const paragraphs = [];

    for (const block of rawBlocks) {
      if (titleEl && (block === titleEl || titleEl.contains(block) || block.contains(titleEl))) {
        continue;
      }
      if (isChromeOrMetadataNode(block, bodyRoot)) continue;

      // Deduplicate nested block nodes (skip if an ancestor within bodyRoot is already in blockSet).
      let hasMatchedAncestor = false;
      let parent = block.parentElement;
      while (parent && parent !== bodyRoot) {
        if (blockSet.has(parent)) {
          hasMatchedAncestor = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (hasMatchedAncestor) continue;

      const text = extractReadableText(block, { ignoreChrome: true });
      if (!text) continue;
      if (title && text === title && paragraphs.length === 0) continue;
      if (paragraphs.length > 0 && paragraphs[paragraphs.length - 1] === text) continue;
      paragraphs.push(text);
    }

    let body = paragraphs.join('\n\n').trim();
    if (!body && bodyRoot) {
      const fallbackText = extractReadableText(bodyRoot, { ignoreChrome: true, skipNode: titleEl });
      if (fallbackText && fallbackText !== title) {
        body = fallbackText;
      }
    }

    if (!title && !body) return null;

    let fullText = '';
    if (title && body) {
      fullText = `【${title}】\n\n${body}`;
    } else {
      fullText = title || body;
    }

    fullText = clampLongText(fullText, MAX_EXTRACTED_CHARS);
    return {
      title,
      body,
      fullText,
      isArticle: true,
    };
  }

  function extractArticleCardTeaser(article, primaryUserNameEl) {
    const candidates = [
      ...article.querySelectorAll('[data-testid="article-card"]'),
      ...article.querySelectorAll('[data-testid="card.wrapper"]'),
    ];

    for (const card of candidates) {
      if (isInsideNestedQuoteCard(card, article, primaryUserNameEl)) continue;
      const isArticleCard =
        card.getAttribute('data-testid') === 'article-card' ||
        Boolean(card.querySelector('a[href*="/article"], [data-testid="twitter-article-title"]')) ||
        /article/i.test(card.getAttribute('aria-label') || '');

      if (!isArticleCard) continue;

      const text = extractReadableText(card, { ignoreChrome: true });
      if (text && text.length >= 6) {
        return text;
      }
    }

    const articleLinks = article.querySelectorAll('a[href*="/articles/"], a[href*="/i/articles/"], a[href*="/article"]');
    for (const link of articleLinks) {
      if (isInsideNestedQuoteCard(link, article, primaryUserNameEl)) continue;
      const text = extractReadableText(link, { ignoreChrome: true });
      if (text && text.length >= 6) {
        return text;
      }
    }

    return '';
  }

  // ---------- Collapsed Note Tweet Expansion (In-Page Buttons Only) ----------

  function inspectShowMoreControl(article, primaryUserNameEl) {
    const controls = article.querySelectorAll('[data-testid="tweet-text-show-more-link"]');
    for (const el of controls) {
      if (isInsideNestedQuoteCard(el, article, primaryUserNameEl)) continue;
      if (!isElementVisible(el)) continue;
      const isNavLink =
        el.tagName === 'A' ||
        Boolean(el.closest('a[href]')) ||
        Boolean(el.getAttribute('href'));
      const isInPageButton =
        !isNavLink && (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button');
      return { el, isInPageButton, isNavLink };
    }
    return null;
  }

  async function tryExpandInPageShowMore(article) {
    const primaryUserNameEl = article.querySelector('[data-testid="User-Name"]') || null;
    const ctrl = inspectShowMoreControl(article, primaryUserNameEl);
    if (!ctrl) return { expanded: false, isTruncated: false };

    // COMPLIANCE & UX SAFETY: NEVER click <a href="..."> navigation links!
    // Only expand pure in-page "Show more" buttons.
    if (ctrl.isInPageButton) {
      ctrl.el.click();
      await sleep(250);
      const stillCollapsed = Boolean(inspectShowMoreControl(article, primaryUserNameEl));
      return { expanded: true, isTruncated: stillCollapsed };
    }

    return { expanded: false, isTruncated: true };
  }

  // ---------- Core Article & Self-Thread Extraction ----------

  function extractArticleCore(article) {
    const userNameEls = Array.from(article.querySelectorAll('[data-testid="User-Name"]'));
    const primaryUserNameEl = userNameEls[0] || null;
    const tweetUrl = extractTweetUrl(article, primaryUserNameEl);
    const { authorName, authorHandle } = parseUserNameBlock(primaryUserNameEl, tweetUrl);

    const tweetTextEls = Array.from(article.querySelectorAll('[data-testid="tweetText"]'));
    const mainParts = [];
    const quoteParts = [];

    for (const textEl of tweetTextEls) {
      const txt = extractReadableText(textEl);
      if (!txt) continue;
      if (isInsideNestedQuoteCard(textEl, article, primaryUserNameEl)) {
        quoteParts.push(txt);
      } else {
        mainParts.push(txt);
      }
    }

    let tweetText = mainParts.join('\n\n').trim();
    let contentKind = 'tweet';
    let isTruncated = Boolean(inspectShowMoreControl(article, primaryUserNameEl));

    // Check for full X Article mounted inside this article element.
    const xArticle = extractXArticleFromRoot(article);
    if (xArticle && xArticle.fullText) {
      contentKind = 'article';
      isTruncated = false;
      if (tweetText && !xArticle.fullText.includes(tweetText)) {
        tweetText = clampLongText(`${tweetText}\n\n${xArticle.fullText}`, MAX_EXTRACTED_CHARS);
      } else {
        tweetText = xArticle.fullText;
      }
    } else {
      // Check for timeline X Article preview card (teaser only).
      const cardTeaser = extractArticleCardTeaser(article, primaryUserNameEl);
      if (cardTeaser) {
        contentKind = 'article-card';
        isTruncated = true;
        if (!tweetText) {
          tweetText = cardTeaser;
        } else if (!tweetText.includes(cardTeaser)) {
          tweetText = `${tweetText}\n\n[长文卡片] ${cardTeaser}`;
        }
      }
    }

    let quotedText = quoteParts.join('\n').trim();
    if (quotedText && userNameEls.length > 1) {
      const quotedAuthor = parseUserNameBlock(userNameEls[1], '');
      if (quotedAuthor.authorHandle && !quotedText.startsWith(quotedAuthor.authorHandle)) {
        quotedText = `${quotedAuthor.authorHandle}: ${quotedText}`;
      }
    }
    if (quotedText.length > 600) {
      quotedText = `${quotedText.slice(0, 597)}...`;
    }
    if (!tweetText && quotedText) {
      tweetText = quotedText;
      quotedText = '';
    }

    return {
      tweetText: clampLongText(tweetText, MAX_EXTRACTED_CHARS),
      authorName,
      authorHandle,
      tweetUrl,
      quotedText,
      contentKind,
      isTruncated,
    };
  }

  function extractThreadContext(clickedArticle) {
    if (!/^\/[^/]+\/status\/\d+/.test(window.location.pathname)) {
      return '';
    }
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    const idx = articles.indexOf(clickedArticle);
    if (idx <= 0) return '';

    const ancestors = articles.slice(Math.max(0, idx - 2), idx);
    const lines = [];
    for (const anc of ancestors) {
      const info = extractArticleCore(anc);
      if (!info.tweetText) continue;
      const prefix = info.authorHandle ? `${info.authorHandle}: ` : '';
      const snippet = info.tweetText.length > 260 ? `${info.tweetText.slice(0, 257)}...` : info.tweetText;
      lines.push(`${prefix}${snippet}`);
    }

    let combined = lines.join('\n');
    if (combined.length > 600) {
      combined = `${combined.slice(0, 597)}...`;
    }
    return combined;
  }

  function extractSelfThreadContinuations(focalArticle, authorHandle) {
    if (!authorHandle) return [];
    if (!/^\/[^/]+\/status\/\d+/.test(window.location.pathname)) return [];

    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    const idx = articles.indexOf(focalArticle);
    if (idx < 0) return [];

    const targetHandleLower = authorHandle.toLowerCase();
    const continuations = [];

    for (let i = idx + 1; i < articles.length && continuations.length < 4; i++) {
      const sib = articles[i];
      const sibCore = extractArticleCore(sib);
      if (!sibCore.authorHandle || sibCore.authorHandle.toLowerCase() !== targetHandleLower) {
        break;
      }
      if (sibCore.tweetText) {
        continuations.push(sibCore.tweetText);
      }
    }

    return continuations;
  }

  function extractTweetPayload(article) {
    const core = extractArticleCore(article);
    let tweetText = core.tweetText;
    let threadContext = extractThreadContext(article);
    let contentKind = core.contentKind || 'tweet';
    const isTruncated = Boolean(core.isTruncated);

    // Same-author self-thread continuation merge on focal tweet of /status/ pages.
    const pageStatusId = extractStatusId(window.location.href);
    const articleStatusId = extractStatusId(core.tweetUrl);
    if (
      pageStatusId &&
      articleStatusId === pageStatusId &&
      contentKind !== 'article' &&
      core.authorHandle
    ) {
      const continuations = extractSelfThreadContinuations(article, core.authorHandle);
      if (continuations.length > 0) {
        contentKind = 'thread';
        const formatted = continuations
          .map((txt, idx) => `[续 ${idx + 2}] ${txt}`)
          .join('\n\n');
        if (tweetText.length < 9500) {
          tweetText = clampLongText(`${tweetText}\n\n${formatted}`, MAX_EXTRACTED_CHARS);
        } else {
          const mergedCtx = [threadContext, formatted].filter(Boolean).join('\n\n');
          threadContext = clampLongText(mergedCtx, 2400);
        }
      }
    }

    return {
      tweetText,
      authorName: core.authorName,
      authorHandle: core.authorHandle,
      tweetUrl: core.tweetUrl,
      quotedText: core.quotedText,
      threadContext,
      contentKind,
      isTruncated,
    };
  }

  // ---------- Standalone X Article Page Support ----------

  function findVisibleStandaloneArticleView() {
    const readViews = Array.from(document.querySelectorAll('[data-testid="twitterArticleReadView"]'));
    for (const view of readViews) {
      if (isElementVisible(view)) return view;
    }
    const richViews = Array.from(
      document.querySelectorAll('[data-testid="twitterArticleRichTextView"], [data-testid="longformRichTextComponent"]')
    );
    for (const view of richViews) {
      if (isElementVisible(view)) return view;
    }
    return null;
  }

  function extractStandaloneArticlePayload(articleView) {
    const enclosingTweet = articleView.closest('article[data-testid="tweet"]');
    if (enclosingTweet) {
      return extractTweetPayload(enclosingTweet);
    }

    const xArticle = extractXArticleFromRoot(articleView);
    if (!xArticle || !xArticle.fullText) return null;

    const tweetUrl = normalizeStatusUrl(window.location.href) || window.location.href.split('?')[0];
    const scope =
      articleView.closest('main, [data-testid="primaryColumn"]') || document;
    const userNameEl =
      articleView.querySelector('[data-testid="User-Name"]') ||
      scope.querySelector('[data-testid="User-Name"]') ||
      null;
    const { authorName, authorHandle } = parseUserNameBlock(userNameEl, tweetUrl);

    return {
      tweetText: xArticle.fullText,
      authorName,
      authorHandle,
      tweetUrl,
      quotedText: '',
      threadContext: '',
      contentKind: 'article',
      isTruncated: false,
    };
  }

  // ---------- Inject `✨ 助回` Button into Action Bars ----------

  function findActionBar(container) {
    if (!container) return null;
    const replyBtn = container.querySelector('[data-testid="reply"]');
    if (replyBtn) {
      const group = replyBtn.closest('[role="group"]');
      if (group && container.contains(group)) return group;
    }
    const groups = container.querySelectorAll('div[role="group"]');
    return groups.length > 0 ? groups[groups.length - 1] : null;
  }

  function injectButtonForContainer(container, { isStandaloneArticle = false } = {}) {
    if (!container || container.nodeType !== Node.ELEMENT_NODE) return;

    let actionBar = findActionBar(container);
    if (!actionBar && isStandaloneArticle && container.parentElement) {
      actionBar = findActionBar(container.parentElement);
    }
    if (!actionBar) return;

    if (actionBar.getAttribute(INJECTED_ATTR) === '1' && actionBar.querySelector(`.${BTN_CLASS}`)) {
      return;
    }

    if (actionBar.querySelector(`.${BTN_CLASS}`)) {
      actionBar.setAttribute(INJECTED_ATTR, '1');
      container.setAttribute(INJECTED_ATTR, '1');
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = WRAP_CLASS;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BTN_CLASS;
    btn.textContent = '✨ 助回';
    btn.title = '用 HushAI 生成 4 条高互动回复（不会自动发送）';
    btn.setAttribute('aria-label', '使用 HushAI 助回生成回复建议');

    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();

      btn.classList.add('hush-ai-picked');
      setTimeout(() => btn.classList.remove('hush-ai-picked'), 900);

      const sendPayload = (payload) => {
        if (!payload) return;
        lastPickedArticle = container;
        lastPickedTweetUrl = payload.tweetUrl || '';
        try {
          chrome.runtime.sendMessage({
            type: 'HUSH_PICK_TWEET',
            payload,
          });
        } catch (_err) {
          // Extension context may be invalidated after reload.
        }
      };

      if (isStandaloneArticle) {
        sendPayload(extractStandaloneArticlePayload(container));
        return;
      }

      // Fast synchronous path preserves Chrome user gesture for sidePanel.open() when no in-page expand is needed.
      const primaryUserNameEl = container.querySelector('[data-testid="User-Name"]') || null;
      const showMoreCtrl = inspectShowMoreControl(container, primaryUserNameEl);
      if (showMoreCtrl && showMoreCtrl.isInPageButton) {
        tryExpandInPageShowMore(container).then(() => {
          sendPayload(extractTweetPayload(container));
        });
      } else {
        sendPayload(extractTweetPayload(container));
      }
    });

    wrap.appendChild(btn);
    actionBar.appendChild(wrap);
    actionBar.setAttribute(INJECTED_ATTR, '1');
    container.setAttribute(INJECTED_ATTR, '1');
  }

  function scanAndInject() {
    scanScheduled = false;
    syncThemeAttribute();

    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      injectButtonForContainer(article, { isStandaloneArticle: false });
    }

    const standaloneViews = document.querySelectorAll('[data-testid="twitterArticleReadView"]');
    for (const view of standaloneViews) {
      if (view.closest('article[data-testid="tweet"]')) continue;
      injectButtonForContainer(view, { isStandaloneArticle: true });
    }
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(scanAndInject);
  }

  const observer = new MutationObserver(() => {
    scheduleScan();
  });

  if (document.body) {
    scanAndInject();
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    window.addEventListener('DOMContentLoaded', () => {
      scanAndInject();
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
    });
  }

  // ---------- Grab Visible / Focal Tweet or X Article ----------

  function findFocalOrVisibleArticle() {
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    if (articles.length === 0) return null;

    const pageStatusId = extractStatusId(window.location.href);
    if (pageStatusId) {
      for (const art of articles) {
        const core = extractArticleCore(art);
        if (extractStatusId(core.tweetUrl) === pageStatusId) {
          return art;
        }
      }
    }

    let best = null;
    let bestScore = Infinity;
    for (const art of articles) {
      const rect = art.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (rect.bottom > 80 && rect.top < window.innerHeight - 60) {
        const distFromTop = Math.abs(Math.max(0, rect.top - 72));
        if (distFromTop < bestScore) {
          bestScore = distFromTop;
          best = art;
        }
      }
    }

    return best || articles[0];
  }

  // ---------- Safe Draft Text Insertion (NEVER Auto-Submits!) ----------

  function findReplyTextboxIn(root) {
    if (!root) return null;
    const primary = root.querySelector('div[data-testid="tweetTextarea_0"][contenteditable="true"]');
    if (isElementVisible(primary)) return primary;
    const fallback = root.querySelector('[role="textbox"][contenteditable="true"]');
    if (isElementVisible(fallback)) return fallback;
    return null;
  }

  function findExistingReplyTextbox(targetTweetUrl) {
    // 1. Prefer an open reply dialog modal.
    const dialogs = document.querySelectorAll('div[role="dialog"]');
    for (const dialog of dialogs) {
      const box = findReplyTextboxIn(dialog);
      if (box) return box;
    }

    // 2. On a /status/<id> or /articles/<id> page, if target matches the focal page (or no target),
    //    use the inline reply composer on the page.
    const pageStatusId = extractStatusId(window.location.href);
    const targetStatusId = extractStatusId(targetTweetUrl);
    if (
      (pageStatusId && (!targetStatusId || pageStatusId === targetStatusId)) ||
      isArticlePageUrl(window.location.href) ||
      Boolean(findVisibleStandaloneArticleView())
    ) {
      const inlineBox = findReplyTextboxIn(document);
      if (inlineBox) return inlineBox;
    }

    return null;
  }

  function findTargetArticle(targetTweetUrl) {
    const targetStatusId = extractStatusId(targetTweetUrl);

    if (targetStatusId) {
      const articles = document.querySelectorAll('article[data-testid="tweet"]');
      for (const art of articles) {
        const core = extractArticleCore(art);
        if (extractStatusId(core.tweetUrl) === targetStatusId) {
          return art;
        }
      }
    }

    if (lastPickedArticle && lastPickedArticle.isConnected) {
      if (!targetStatusId || extractStatusId(lastPickedTweetUrl) === targetStatusId) {
        return lastPickedArticle;
      }
    }

    return findFocalOrVisibleArticle() || findVisibleStandaloneArticleView();
  }

  async function ensureReplyTextboxOpen(targetTweetUrl) {
    const existing = findExistingReplyTextbox(targetTweetUrl);
    if (existing) return existing;

    const targetContainer = findTargetArticle(targetTweetUrl);
    if (!targetContainer) return null;

    // COMPLIANCE: ONLY click the reply icon [data-testid="reply"] to OPEN the reply draft composer.
    // NEVER click any post/send/submit/like/follow button.
    const openReplyBtn =
      targetContainer.querySelector('[data-testid="reply"]') ||
      (targetContainer.parentElement && targetContainer.parentElement.querySelector('[data-testid="reply"]'));
    if (!openReplyBtn) return null;

    openReplyBtn.click();

    await sleep(350);
    for (let attempt = 0; attempt < 10; attempt++) {
      const dialogBox = findExistingReplyTextbox(targetTweetUrl);
      if (dialogBox) return dialogBox;
      const anyBox = findReplyTextboxIn(document);
      if (anyBox && document.querySelector('div[role="dialog"]')) return anyBox;
      await sleep(100);
    }

    return findExistingReplyTextbox(targetTweetUrl);
  }

  function normalizeCompare(str) {
    return String(str || '').replace(/\s+/g, ' ').trim();
  }

  async function insertTextIntoEditor(textbox, text) {
    textbox.focus();

    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(textbox);
      const existingText = normalizeCompare(textbox.textContent);
      if (!existingText || (lastInsertedText && existingText === normalizeCompare(lastInsertedText))) {
        // Keep whole range selected to replace our previously inserted draft cleanly.
      } else {
        range.collapse(false);
      }
      selection.removeAllRanges();
      selection.addRange(range);
    }

    const probe = normalizeCompare(text).slice(0, 18);

    // Method 1: Draft.js / Lexical compatible ClipboardEvent('paste')
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pasteEvt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      textbox.dispatchEvent(pasteEvt);
      await sleep(40);
      if (probe && normalizeCompare(textbox.textContent).includes(probe)) {
        lastInsertedText = text;
        return { ok: true, method: 'paste' };
      }
    } catch (_err) {
      // Fall through to execCommand.
    }

    // Method 2: document.execCommand('insertText') + InputEvent fallback
    try {
      textbox.focus();
      const inserted = document.execCommand('insertText', false, text);
      textbox.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: false,
          inputType: 'insertText',
          data: text,
        })
      );
      await sleep(40);
      if (
        (inserted || (probe && normalizeCompare(textbox.textContent).includes(probe))) &&
        normalizeCompare(textbox.textContent).length > 0
      ) {
        lastInsertedText = text;
        return { ok: true, method: 'execCommand' };
      }
    } catch (_err) {
      // Fall through to failure.
    }

    return {
      ok: false,
      reason: '无法直接写入 X 编辑器，请使用剪贴板粘贴 (⌘V / Ctrl+V)',
    };
  }

  // ---------- Message Handler ----------

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'HUSH_GRAB_VISIBLE_TWEET') {
      (async () => {
        try {
          // Prefer visible X Article view on article pages or expanded long-article views.
          const articleView = findVisibleStandaloneArticleView();
          if (articleView) {
            const enclosingTweet = articleView.closest('article[data-testid="tweet"]');
            if (enclosingTweet) {
              await tryExpandInPageShowMore(enclosingTweet);
              const payload = extractTweetPayload(enclosingTweet);
              lastPickedArticle = enclosingTweet;
              lastPickedTweetUrl = payload.tweetUrl || '';
              sendResponse({ ok: true, payload });
              return;
            }
            const standalonePayload = extractStandaloneArticlePayload(articleView);
            if (standalonePayload && standalonePayload.tweetText) {
              lastPickedArticle = articleView;
              lastPickedTweetUrl = standalonePayload.tweetUrl || '';
              sendResponse({ ok: true, payload: standalonePayload });
              return;
            }
          }

          const article = findFocalOrVisibleArticle();
          if (!article) {
            sendResponse({ ok: false, reason: '当前 X 页面未检测到可见帖子或长文' });
            return;
          }

          await tryExpandInPageShowMore(article);
          const payload = extractTweetPayload(article);
          lastPickedArticle = article;
          lastPickedTweetUrl = payload.tweetUrl || '';
          sendResponse({ ok: true, payload });
        } catch (err) {
          sendResponse({
            ok: false,
            reason: `抓取失败：${err && err.message ? err.message : String(err)}`,
          });
        }
      })();
      return true;
    }

    if (message.type === 'HUSH_INSERT_REPLY') {
      const text = typeof message.text === 'string' ? message.text.trim() : '';
      const tweetUrl = typeof message.tweetUrl === 'string' ? message.tweetUrl : '';
      if (!text) {
        sendResponse({ ok: false, reason: '回复内容为空' });
        return false;
      }

      (async () => {
        try {
          const textbox = await ensureReplyTextboxOpen(tweetUrl);
          if (!textbox) {
            sendResponse({
              ok: false,
              reason: '未找到回复输入框（请先点开目标帖子的回复框，或直接粘贴）',
            });
            return;
          }
          const result = await insertTextIntoEditor(textbox, text);
          sendResponse(result);
        } catch (err) {
          sendResponse({
            ok: false,
            reason: `填入失败：${err && err.message ? err.message : String(err)}`,
          });
        }
      })();

      return true;
    }

    return false;
  });
})();
