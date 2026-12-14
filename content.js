/* Wediace — content script
 * 划词浮球 · 双击取词 · 悬停/追加/替换式整页翻译
 * 面板渲染复用 panel.js（与 PDF 阅读器同一份代码）
 */
(() => {
  if (window.__lingopick) return;
  window.__lingopick = true;

  const cfg = {
    to: 'zh-CN',
    selectionEnabled: true,
    autoSpeak: true,
    dblclick: true,
    immersiveMode: 'append',
    immersiveSidebar: true
  };
  let cfgReady = false;

  chrome.runtime.sendMessage({ type: 'lx-cfg' }).then((c) => {
    if (c) Object.assign(cfg, c);
    cfgReady = true;
  }).catch(() => { cfgReady = true; });

  // 设置页改完立即生效，不用刷新网页
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes['lx::cfg'] || !changes['lx::cfg'].newValue) return;
    const next = changes['lx::cfg'].newValue;
    Object.assign(cfg, {
      to: next.to || cfg.to,
      selectionEnabled: next.selectionEnabled !== false,
      autoSpeak: next.autoSpeak !== false,
      dblclick: next.dblclick !== false,
      immersiveMode: next.immersiveMode || cfg.immersiveMode,
      immersiveSidebar: next.immersiveSidebar !== false
    });
    cfgReady = true;
  });

  // 扩展被重新加载后，旧页面里的 content script 会失去 runtime 上下文，
  // 此时 sendMessage 会同步抛错，必须接住，否则面板只能报「没查到结果」。
  const alive = () => {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; }
  };
  const send = (msg) => {
    try { return chrome.runtime.sendMessage(msg).catch(() => null); }
    catch { return Promise.resolve(null); }
  };
  // service worker 被回收时 sendMessage 可能永不 settle，加个上限兜底
  const withTimeout = (p, ms) => Promise.race([
    p,
    new Promise((r) => setTimeout(() => r(null), ms))
  ]);

  /* ---------------- UI 外壳 ---------------- */
  const SHELL_CSS = `
    :host { all: initial; }
    .ball {
      position: fixed; z-index: 2147483646; width: 26px; height: 26px; border-radius: 50%;
      background: linear-gradient(135deg, #0ea5e9, #6366f1); color: #fff; font-size: 13px;
      display: none; align-items: center; justify-content: center; cursor: pointer;
      box-shadow: 0 4px 14px rgba(30, 64, 175, .35), 0 0 0 3px rgba(255,255,255,.9);
      user-select: none; transition: transform .12s ease;
    }
    .ball:hover { transform: scale(1.12); }
    .ball.show { display: flex; }
    .toast {
      position: fixed; right: 18px; bottom: 18px; z-index: 2147483647;
      display: none; align-items: center; gap: 10px; padding: 10px 14px;
      background: #0f172a; color: #fff; border-radius: 12px; font-size: 12.5px;
      box-shadow: 0 10px 30px rgba(15,23,42,.3);
    }
    .toast.show { display: flex; }
    .toast button {
      border: 0; background: rgba(255,255,255,.14); color: #fff; border-radius: 7px;
      padding: 4px 9px; font-size: 12px; cursor: pointer;
    }
    .toast button:hover { background: rgba(255,255,255,.26); }
    .toast button[data-a="restore"] { background: #f8fafc; color: #0f172a; font-weight: 600; }
    .toast button[data-a="restore"]:hover { background: #fff; }
    .tip {
      position: absolute; z-index: 2147483646; max-width: 420px; padding: 8px 12px;
      background: #0f172a; color: #f8fafc; border-radius: 10px; font-size: 13px; line-height: 1.6;
      display: none; box-shadow: 0 10px 30px rgba(15,23,42,.28);
    }
    .tip.show { display: block; }
    * { box-sizing: border-box; font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  `;

  let host = null;
  let root = null;
  let ball = null;
  let toast = null;
  let tip = null;
  let panel = null;

  function mountUI() {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement('div');
    host.setAttribute('data-lx-ui', '1');
    host.style.cssText = 'all:initial; position:static;';
    root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = window.LPPanel.CSS + SHELL_CSS;
    root.appendChild(style);
    (document.body || document.documentElement).appendChild(host);

    ball = document.createElement('div');
    ball.className = 'ball';
    ball.textContent = '译';
    ball.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    ball.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (pendingSelection) openPanel(pendingSelection.text, pendingSelection.rect);
      hideBall();
    });
    root.appendChild(ball);

    panel = window.LPPanel.create(root, {
      lookup: async (text) => {
        const res = await withTimeout(send({ type: 'lx-lookup', text, to: cfg.to }), 20000);
        if (!res && !alive()) return { ok: false, stale: true };
        return res;
      },
      addWord: (item) => send({ type: 'lx-word-add', item }),
      delWord: (w) => send({ type: 'lx-word-del', w }),
      hasWord: async (w) => {
        const r = await send({ type: 'lx-word-has', w });
        return !!(r && r.has);
      },
      speak,
      // 点变形 chip（went → go）就地重查，面板停在原位
      onWordTap: (w) => {
        const r = panel.el.getBoundingClientRect();
        openPanel(w, { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
      },
      onShow: (res) => {
        if (cfg.autoSpeak && res && res.ok) {
          speak(res.query, res.audio ? res.audio.us || res.audio.uk : '');
        }
      }
    });

    toast = document.createElement('div');
    toast.className = 'toast';
    root.appendChild(toast);

    tip = document.createElement('div');
    tip.className = 'tip';
    root.appendChild(tip);
  }

  const isUI = (e) => {
    const path = e.composedPath ? e.composedPath() : [];
    return path.some((n) => n && n.getAttribute && n.getAttribute('data-lx-ui') === '1');
  };

  /* ---------------- 发音 ---------------- */
  let currentAudio = null;
  function speak(text, audioUrl) {
    try {
      if (currentAudio) {
        currentAudio.pause();
        currentAudio = null;
      }
      if (audioUrl) {
        currentAudio = new Audio(audioUrl);
        currentAudio.play().catch(() => synth(text));
        return;
      }
      synth(text);
    } catch {
      synth(text);
    }
  }
  function synth(text) {
    if (!window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US';
    u.rate = 0.95;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }

  /* ---------------- 选区 ---------------- */
  /* 选区常带尾随标点（双击 "word," 会连逗号一起选中），直接查就是「没查到结果」。
     去掉首尾的标点/引号/括号，内部空白折叠成单个空格。 */
  const trimQuery = (s) => String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'“”‘’`(（\[【《<«]+/, '')
    .replace(/[\s"'“”‘’`)\]）】》>»]+$/, '')
    .replace(/[.,;:!?。，、；：！？…·—]+$/, '')
    .replace(/\.\.\.$/, '')
    .trim();

  let pendingSelection = null;
  let ballTimer = null;
  let suppressBallUntil = 0;

  const rectOf = (r) => ({
    left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height
  });

  document.addEventListener('mouseup', (e) => {
    if (isUI(e)) return;
    clearTimeout(ballTimer);
    ballTimer = setTimeout(() => {
      if (Date.now() < suppressBallUntil) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        hideBall();
        return;
      }
      const text = trimQuery(sel.toString());
      if (!text) { hideBall(); return; }
      if (text.length > 1000) {
        hideBall();
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      pendingSelection = { text, rect: rectOf(rect) };
      if (!cfgReady || cfg.selectionEnabled) showBall(pendingSelection.rect);
    }, 180);
  });

  // 双击取词：选中一个词 → 直接开面板
  document.addEventListener('dblclick', (e) => {
    if (isUI(e)) return;
    if (cfgReady && cfg.dblclick === false) return;
    const sel = window.getSelection();
    const text = trimQuery(sel ? sel.toString() : '');
    if (!text || text.length > 60) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    suppressBallUntil = Date.now() + 500;   // 双击已经开面板了，别再冒出「译」浮球
    hideBall();
    openPanel(text, rectOf(rect));
  });

  document.addEventListener('mousedown', (e) => {
    if (isUI(e)) return;
    hideBall();
    if (panel && panel.el.classList.contains('show')) panel.hide();
    hideTip();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideBall();
      if (panel) panel.hide();
      hideTip();
    }
  });

  function showBall(rect) {
    mountUI();
    ball.style.left = Math.min(rect.right + 6, window.innerWidth - 40) + 'px';
    ball.style.top = Math.max(6, rect.bottom - 30) + 'px';
    ball.classList.add('show');
  }
  function hideBall() {
    if (ball) ball.classList.remove('show');
  }

  /* 同一个快捷键可能同时被浏览器命令和页内 keydown 收到，
     700ms 内同一段文字只开一次，免得查两遍接口 */
  let lastOpen = { text: '', ts: 0 };
  function openPanel(text, rect) {
    const now = Date.now();
    if (text === lastOpen.text && now - lastOpen.ts < 700) return;
    lastOpen = { text, ts: now };
    mountUI();
    panel.show(text, rect);
  }

  /* ---------------- 沉浸式翻译（整页双语对照） ---------------- */
  const IM = {
    on: false, mode: 'append', cancelled: false, total: 0, done: 0, failed: 0,
    only: false, quietN: 0, cache: new Map(), obs: null, timer: null,
    busy: false, queue: [], retry: [], pumping: false, toastAt: 0, inflight: 0,
    rescueRound: 0, rescueTimer: null, repump: false, io: null, seen: null, visTimer: null,
    paintAt: 0, paintCount: new Map(), ov: null, ovOn: false, trKilled: 0, ovRaf: 0, ovTimer: 0, ovError: '',
    totalKeys: new Set(), doneKeys: new Set(), obsRoots: null, hideTimer: null
  };

  const UNIT_SEL = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dd,dt,figcaption,div,section,article';
  const INLINE_TAGS = new Set(['A', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'INS', 'SMALL', 'BIG', 'MARK', 'SUB', 'SUP', 'FONT', 'CITE', 'Q', 'ABBR', 'DFN', 'TIME', 'LABEL', 'BDI', 'BDO', 'RUBY', 'RT', 'RP', 'WBR', 'BR', 'IMG', 'PICTURE', 'CODE', 'KBD', 'SAMP', 'VAR', 'NOBR', 'OUTPUT']);
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'BUTTON', 'SVG', 'CANVAS', 'IFRAME', 'VIDEO', 'AUDIO', 'MATH', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'FOOTER', 'OBJECT', 'EMBED', 'MAP', 'AREA', 'PROGRESS', 'METER', 'DIALOG', 'PRE']);
  const BLOCK_DISPLAY = new Set(['block', 'flow-root', 'list-item', 'table', 'table-row', 'table-row-group', 'table-cell', 'table-caption', 'table-header-group', 'table-footer-group', 'table-column', 'table-column-group', 'flex', 'grid', 'contents']);
  const NOISE_RE = /(^|[\s_-])(footer|pagination|pager|prev|next|cookie|banner|advert|ads?|promo|sponsor|subscribe|newsletter|signin|signup|login|modal|popup|drawer|toolbar|share|social|related|recommend|copyright|comment|comments|rating)([\s_-]|$)/i;
  const SIDEBAR_RE = /(^|[\s_-])(nav|navbar|menu|sidebar|side-bar|breadcrumb|toc|tags)([\s_-]|$)/i;
  const CELLISH = /^(LI|TD|TH|DT|DD|FIGCAPTION|SUMMARY)$/;

  const textOf = (el) => ((el.innerText != null ? el.innerText : el.textContent) || '').replace(/\s+/g, ' ').trim();

  // MDN 的兼容性表等组件放在开放 Shadow DOM 里，普通 querySelector 看不到。
  function openRoots() {
    const roots = [document];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { roots.push(el.shadowRoot); walk(el.shadowRoot); }
      }
    };
    walk(document);
    return roots;
  }
  function deepAll(selector) {
    const out = [];
    for (const root of openRoots()) out.push(...root.querySelectorAll(selector));
    return out;
  }
  function deepFirst(selector) {
    for (const root of openRoots()) { const hit = root.querySelector(selector); if (hit) return hit; }
    return null;
  }

  // 进度按原文去重：Notion 重建同一段时，不能每补一次缓存就把 done 再加一。
  function noteTotal(src) {
    if (!src || IM.totalKeys.has(src)) return;
    IM.totalKeys.add(src);
    IM.total++;
  }
  function noteDone(src) {
    if (!src) return;
    noteTotal(src);
    if (IM.doneKeys.has(src)) return;
    IM.doneKeys.add(src);
    IM.done++;
  }

  function hasSameLangOnly(t) {
    if (!/^zh/i.test(cfg.to || 'zh-CN')) return false;
    return !/[a-zA-Z]{2,}/.test(t);
  }

  function displayOf(el) {
    if (INLINE_TAGS.has(el.tagName) && !/\b(block|flex|grid)\b/.test(el.getAttribute('style') || '')) return 'inline';
    return getComputedStyle(el).display || 'block';
  }

  function noisy(el) {
    let p = el;
    for (let i = 0; i < 3 && p && p !== document.body; i++, p = p.parentElement) {
      const s = ((p.id || '') + ' ' + (typeof p.className === 'string' ? p.className : '')).trim();
      if (s && (NOISE_RE.test(s) || (!cfg.immersiveSidebar && SIDEBAR_RE.test(s)))) return true;
    }
    return false;
  }

  function skipEl(el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.hasAttribute('data-lx-tr') || el.hasAttribute('data-lx-ui')) return true;
    if (el.classList.contains('lx-tr') || el.classList.contains('notranslate')) return true;
    if (/^MDN-PLACEMENT-/.test(el.tagName)) return true;
    if (el.closest('[data-lx-tr],.lx-tr,[data-lx-ui],.lx-orig-inline')) return true;
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true') return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    const role = el.getAttribute('role') || '';
    if (role && /banner|contentinfo|search|menu|dialog|alert/i.test(role)) return true;
    if (!cfg.immersiveSidebar && role && /navigation|complementary/i.test(role)) return true;
    if (el.closest('footer')) return true;
    if (!cfg.immersiveSidebar && el.closest('nav,aside')) return true;
    return noisy(el);
  }

  function acceptable(t) {
    if (!t || t.length < 3) return false;
    const latin = (t.match(/[A-Za-z\u00C0-\u024F\u0400-\u04FF]/g) || []).length;
    const cjk = (t.match(/[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g) || []).length;
    if (latin + cjk < 3) return false;
    if (latin === 0 && cjk === 0) return false;
    if (hasSameLangOnly(t)) return false;
    return true;
  }

  function visible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 6) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    return true;
  }

  // 以「行内内容块」为最小单位：块级容器继续向下拆，只含行内内容的节点即为一段
  function collectUnits(root) {
    const out = [];
    const rec = (el) => {
      if (!el || (el.nodeType !== 1 && el.nodeType !== 11)) return;
      if (el.nodeType === 11) { for (const c of el.children) rec(c); return; }
      if (el.hasAttribute('data-lx-done') || skipEl(el)) return;
      if (el.shadowRoot) {
        for (const c of el.children) rec(c);       // slot 的轻 DOM
        rec(el.shadowRoot);                        // 组件内部正文
        return;
      }
      let hasBlock = false;
      for (const c of el.children) {
        if (c.nodeType !== 1) continue;
        if (BLOCK_DISPLAY.has(displayOf(c))) { hasBlock = true; break; }
      }
      if (hasBlock) {
        for (const c of el.children) if (c.nodeType === 1) rec(c);
        return;
      }
      const t = textOf(el);
      if (acceptable(t) && visible(el)) out.push(el);
    };
    rec(root || document.body);
    return out;
  }

  function closestDeep(el, selector) {
    let p = el;
    while (p) {
      const hit = p.closest && p.closest(selector);
      if (hit) return hit;
      const root = p.getRootNode && p.getRootNode();
      p = root instanceof ShadowRoot ? root.host : null;
    }
    return null;
  }
  function containsDeep(root, el) {
    let p = el;
    while (p) {
      if (p === root) return true;
      if (p.parentElement) p = p.parentElement;
      else { const r = p.getRootNode && p.getRootNode(); p = r instanceof ShadowRoot ? r.host : null; }
    }
    return false;
  }

  // 正文识别：多数段落落在同一个 article/main 容器里时，只翻这个容器
  function restrictMain(units) {
    if (cfg.immersiveSidebar) return units;   // 用户要连左右导航/目录一起翻，不再裁到 main
    if (units.length < 6) return units;
    const sel = 'article,main,[role="main"],#content,.post,.article,.entry-content,.markdown-body,.post-content,.article-content';
    const stat = new Map();
    units.forEach((u) => {
      const r = closestDeep(u, sel);
      if (r) stat.set(r, (stat.get(r) || 0) + 1);
    });
    if (!stat.size) return units;
    let best = null;
    let bestN = 0;
    stat.forEach((n, r) => { if (n > bestN) { bestN = n; best = r; } });
    if (bestN >= 3 && bestN / units.length >= 0.5) return units.filter((u) => containsDeep(best, u));
    return units;
  }

  /* ---------------- 浮动译文层 ----------------
   * Notion 这类站点会持续 reconcile 正文区域：插进去的译文节点和 data 属性 2 秒内就被清掉，
   * 粘在正文里必然留白。所以给它们准备一条退路——把译文画在 body 下的独立图层里，
   * 用 transform 贴着源段落定位，滚动时 rAF 同步。图层 pointer-events:none，不挡交互。 */
  function ensureOverlay() {
    if (IM.ov && IM.ov.layer.isConnected) return IM.ov;
    const layer = document.createElement('div');
    layer.id = 'lx-ovl';
    layer.setAttribute('data-lx-ui', '1');
    document.body.appendChild(layer);
    IM.ov = { layer, items: new Map() };
    return IM.ov;
  }

  function ovSync() {
    const ov = IM.ov;
    if (!ov) return;
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const only = IM.only || IM.mode === 'replace';
    const rows = [];

    ov.items.forEach((node, el) => {
      if (!el.isConnected) { node.remove(); ov.items.delete(el); return; }
      // Notion 会把 class 也清掉，所以每次同步都补；已存在时不写，避免自己触发 MutationObserver。
      if (only) { if (!el.classList.contains('lx-ov-orig-hidden')) el.classList.add('lx-ov-orig-hidden'); }
      else if (el.classList.contains('lx-ov-orig-hidden')) el.classList.remove('lx-ov-orig-hidden');

      const r = el.getBoundingClientRect();
      if (r.bottom < -80 || r.top > vh + 80 || r.width < 20) { node.style.display = 'none'; return; }
      node.style.display = '';

      // 宽屏把译文放到正文两侧的真实空白里，避免浮在下一段文字上。
      // 仅译文时原文已隐藏，直接覆盖原文的位置，不保留旁边那栏。
      const right = vw - r.right - 18;
      const left = r.left - 18;
      const side = !only && Math.max(right, left) >= 240 && r.width <= vw * .78;
      const onRight = right >= left;
      const width = side ? Math.min(360, Math.max(220, (onRight ? right : left) - 14)) : r.width;
      const x = side ? (onRight ? r.right + 14 : r.left - width - 14) : r.left;
      const y = (side || only) ? r.top : r.bottom + 3;
      node.classList.toggle('lx-ovl-side', side);
      node.style.width = Math.round(width) + 'px';
      rows.push({ node, side, lane: onRight ? 'right' : 'left', x, y, h: 0 });
    });

    // 同一侧的长译文可能占好几段原文的高度，依次往下让位，避免旁注重叠。
    for (const lane of ['left', 'right']) {
      let bottom = -Infinity;
      rows.filter((v) => v.side && v.lane === lane).sort((a, b) => a.y - b.y).forEach((v) => {
        v.h = v.node.offsetHeight;
        if (v.y < bottom + 8) v.y = bottom + 8;
        bottom = v.y + v.h;
      });
    }
    rows.forEach((v) => {
      v.node.style.transform = `translate(${Math.round(v.x)}px,${Math.round(v.y)}px)`;
    });
  }

  function ovSchedule() {
    if (IM.ovRaf) return;
    // 后台标签页会暂停 rAF；50ms 定时器兜底，否则旧节点清不掉、译文会越积越多。
    let ran = false;
    const run = () => {
      if (ran) return;
      ran = true;
      cancelAnimationFrame(IM.ovRaf);
      clearTimeout(IM.ovTimer);
      IM.ovRaf = 0;
      IM.ovTimer = 0;
      try { ovSync(); IM.ovError = ''; } catch (e) { IM.ovError = String(e && e.stack || e); console.error('[Wediace] overlay sync', e); }
    };
    IM.ovRaf = requestAnimationFrame(run);
    IM.ovTimer = setTimeout(run, 50);
  }

  function ovPaint(el, text) {
    const ov = ensureOverlay();
    const old = ov.items.get(el);
    if (old) { if (old.textContent !== text) old.textContent = text; ovSchedule(); return; }
    const n = document.createElement('div');
    n.className = 'lx-ovl';
    n.setAttribute('data-lx-ov', '1');
    n.setAttribute('data-lx-of', textOf(el).slice(0, 120));
    n.setAttribute('lang', cfg.to || 'zh-CN');
    n.textContent = text;

    // 字体跟随原段落；配色按原文字亮度判断，避免深色网页冒出白卡片。
    const cs = getComputedStyle(el);
    n.style.fontFamily = cs.fontFamily;
    n.style.fontWeight = cs.fontWeight;
    const fs = parseFloat(cs.fontSize);
    if (fs) n.style.fontSize = Math.max(12.5, Math.min(fs, 20)) + 'px';
    if (cs.lineHeight && cs.lineHeight !== 'normal') n.style.lineHeight = cs.lineHeight;
    const rgb = (cs.color || '').match(/[\d.]+/g);
    if (rgb && rgb.length >= 3) {
      const lum = (Number(rgb[0]) * .2126 + Number(rgb[1]) * .7152 + Number(rgb[2]) * .0722) / 255;
      n.classList.toggle('lx-ovl-dark', lum > .56);
    }
    ov.layer.appendChild(n);
    ov.items.set(el, n);
    ovSchedule();
  }

  function ovClear() {
    if (IM.ovRaf) cancelAnimationFrame(IM.ovRaf);
    clearTimeout(IM.ovTimer);
    IM.ovRaf = 0;
    IM.ovTimer = 0;
    if (IM.ov) { IM.ov.layer.remove(); IM.ov = null; }
    deepAll('.lx-ov-orig-hidden').forEach((n) => n.classList.remove('lx-ov-orig-hidden'));
    IM.ovOn = false;
    IM.trKilled = 0;
  }

  // 从"插进正文"切到"浮动层"：把已经翻过的段落原样搬到覆盖层上
  function switchToOverlay() {
    IM.ovOn = true;
    IM.trKilled = 0;
    deepAll('[data-lx-tr],.lx-tr').forEach((n) => n.remove());
    deepAll('.lx-hide-orig').forEach((n) => n.classList.remove('lx-hide-orig'));
    deepAll('.lx-orig-hidden').forEach((n) => n.classList.remove('lx-orig-hidden'));
    deepAll('.lx-ov-orig-hidden').forEach((n) => n.classList.remove('lx-ov-orig-hidden'));
    deepAll('[data-lx-done]').forEach((n) => n.removeAttribute('data-lx-done'));
    ensureOverlay();
    const cols = collectUnits(document.body);
    let n = 0;
    for (const el of cols) {
      const hit = IM.cache.get(textOf(el));
      if (hit) { ovPaint(el, hit); n++; }
    }
    document.addEventListener('scroll', ovSchedule, true);
    window.addEventListener('resize', ovSchedule);
    showToast(`正文会重建，已启用智能旁注（${n} 段）`);
    hideToast(3000);
    queueNearView(document.body);
    pump();
  }

  function ensureShadowStyle(el) {
    const root = el.getRootNode && el.getRootNode();
    if (!root || !(root instanceof ShadowRoot) || root.querySelector('style[data-lx-ui]')) return;
    const style = document.createElement('style');
    style.setAttribute('data-lx-ui', '1');
    style.textContent = `
      .lx-tr{display:block;margin:5px 0 13px;padding:2px 0 2px 11px;border-left:3px solid rgba(99,102,241,.5);font-size:inherit;line-height:1.78;color:inherit;opacity:.94;font-family:inherit;white-space:pre-wrap;word-break:break-word}
      .lx-orig-hidden,.lx-orig-inline{display:none!important}
      :host-context(body.lx-only-tr) .lx-hide-orig{display:none!important}
    `;
    root.appendChild(style);
  }

  function insertTr(el, text) {
    if (el.hasAttribute('data-lx-done')) return;
    ensureShadowStyle(el);
    if (IM.ovOn) { ovPaint(el, text); el.setAttribute('data-lx-done', '1'); return; }
    const inside = CELLISH.test(el.tagName);
    let node;
    if (inside) {
      node = document.createElement('div');
    } else {
      node = document.createElement(el.tagName.toLowerCase());
      if (typeof el.className === 'string' && el.className) node.className = el.className;
      const st = el.getAttribute('style');
      if (st) node.setAttribute('style', st);
    }
    node.classList.add('lx-tr');
    node.setAttribute('data-lx-tr', '1');
    node.setAttribute('data-lx-of', textOf(el).slice(0, 120));
    node.setAttribute('lang', cfg.to || 'zh-CN');
    node.textContent = text;
    if (inside) {
      if (IM.mode === 'replace') {
        // 单元格 / 列表项：把原文包一层再隐藏，译文才不会被一起藏掉
        const wrap = document.createElement('span');
        wrap.className = 'lx-orig-inline';
        while (el.firstChild) wrap.appendChild(el.firstChild);
        el.appendChild(wrap);
      }
      el.appendChild(node);
    } else {
      el.insertAdjacentElement('afterend', node);
      el.classList.add('lx-hide-orig');
    }
    el.setAttribute('data-lx-done', '1');
    if (IM.mode === 'replace') {
      if (!inside) el.classList.add('lx-orig-hidden');
      node.classList.add('lx-replace');
    }
  }

  function removeAllTr() {
    ovClear();
    deepAll('[data-lx-tr],.lx-tr').forEach((n) => n.remove());
    deepAll('.lx-orig-inline').forEach((w) => {
      const p = w.parentElement;
      if (!p) return;
      while (w.firstChild) p.insertBefore(w.firstChild, w);
      w.remove();
    });
    deepAll('[data-lx-done]').forEach((n) => n.removeAttribute('data-lx-done'));
    deepAll('.lx-orig-hidden').forEach((n) => n.classList.remove('lx-orig-hidden'));
    deepAll('.lx-hide-orig').forEach((n) => n.classList.remove('lx-hide-orig'));
    document.body.classList.remove('lx-only-tr');
    IM.only = false;
  }

  function showToast(text, opts) {
    mountUI();
    const o = opts || {};
    const hasBtn = o.only || o.cancel || o.restore;
    toast.innerHTML = `<span>${window.LPPanel.esc(text)}</span>` +
      (o.only ? `<button data-a="only">${IM.only ? '对照原文' : '仅看译文'}</button>` : '') +
      (o.restore ? '<button data-a="restore">恢复原文</button>' : '') +
      (o.cancel ? '<button data-a="stop">停止</button>' : '');
    toast.classList.add('show');
    if (hasBtn && !toast.dataset.hover) {
      toast.dataset.hover = '1';
      // 鼠标停在状态条上就不自动收起，否则「恢复原文」还没点到就没了
      toast.addEventListener('mouseenter', () => clearTimeout(IM.hideTimer));
      toast.addEventListener('mouseleave', () => { if (toast.classList.contains('show')) hideToast(1200); });
    }
    const bRestore = toast.querySelector('[data-a="restore"]');
    if (bRestore) {
      bRestore.addEventListener('click', () => {
        clearTimeout(IM.hideTimer);
        stopImmersive();
      });
    }
    const bStop = toast.querySelector('[data-a="stop"]');
    if (bStop) {
      bStop.addEventListener('click', () => {
        IM.cancelled = true;
        if (IM.mode === 'hover') {
          IM.on = false;
          hideTip();
          stopObserver();
          toast.classList.remove('show');
        }
        bStop.textContent = '已停止';
      });
    }
    const bOnly = toast.querySelector('[data-a="only"]');
    if (bOnly) {
      bOnly.addEventListener('click', () => {
        IM.only = !IM.only;
        document.body.classList.toggle('lx-only-tr', IM.only);
        if (IM.ovOn) ovSync();
        bOnly.textContent = IM.only ? '对照原文' : '仅看译文';
      });
    }
  }
  function hideToast(delay = 0) {
    clearTimeout(IM.hideTimer);
    IM.hideTimer = setTimeout(() => toast && toast.classList.remove('show'), delay);
  }

  // 取一批：整页所有段落都排进队，只是视口内的先翻（滚动不用等）
  function takeBatch(n) {
    if (!IM.queue.length) return [];
    const vh = window.innerHeight || 800;
    const dist = (el) => {
      const r = el.getBoundingClientRect();
      if (r.bottom < 0) return vh - r.bottom;   // 已在视口上方
      if (r.top > vh) return r.top - vh;        // 还在视口下方
      return 0;                                 // 正在看
    };
    if (IM.queue.length > 1) IM.queue.sort((a, b) => dist(a) - dist(b));
    return IM.queue.splice(0, n);
  }

  function updateProgress(final) {
    const now = Date.now();
    if (!final && now - IM.toastAt < 600) return;
    IM.toastAt = now;
    const pending = IM.queue.length + IM.retry.length + IM.inflight;
    if (!pending || final) {
      showToast(
        IM.failed ? `已翻 ${IM.done} 段 · ${IM.failed} 段稍后自动重试` : `全文已翻 ${IM.done} 段`,
        { only: true, restore: true }
      );
      return;
    }
    const total = Math.max(IM.total, IM.done);
    showToast(`翻译中 ${IM.done}/${total}`, { cancel: true, only: true });
  }

  async function translateUnits(batch) {
    IM.quietN++;                      // 3 个 worker 并发，用计数而不是布尔
    try {
      const need = [];
      for (const el of batch) {
        if (el.hasAttribute('data-lx-done')) continue;
        if (el.isConnected === false) continue;         // 懒加载把节点换掉了
        const src = textOf(el);
        if (!src) continue;
        noteTotal(src);
        const hit = IM.cache.get(src);
        if (hit) {
          insertTr(el, hit);
          noteDone(src);
        } else {
          need.push(el);
        }
      }
      if (need.length && IM.on && !IM.cancelled) {
        // 不再按 1200 字符硬截：后台会按句切块，截断等于长段落后半截永远没译文
        const texts = need.map((el) => textOf(el).slice(0, 8000));
        let trs = null;
        for (let k = 0; k < 2 && !trs; k++) {
          const res = await withTimeout(send({ type: 'lx-translate', texts, to: cfg.to }), 25000);
          if (res && res.ok) trs = res.translations || [];
          else if (k === 0) await new Promise((r) => setTimeout(r, 600));
        }
        if (!IM.on || IM.cancelled) return;
        if (!trs) {
          need.forEach((el) => { if (!IM.retry.includes(el)) IM.retry.push(el); });
        } else {
          need.forEach((el, j) => {
            const src = textOf(el);
            const t = (trs[j] || '').trim();
            if (t && t !== src) {
              IM.cache.set(src, t);
              insertTr(el, t);
              el.removeAttribute('data-lx-fail');
              noteDone(src);
            } else if (t) {
              el.setAttribute('data-lx-done', '1');
            } else if (!IM.retry.includes(el)) {
              IM.retry.push(el);
            }
          });
        }
      }
      updateProgress();
    } finally {
      IM.quietN = Math.max(0, IM.quietN - 1);
    }
  }

  async function pump() {
    if (IM.pumping) { IM.repump = true; return; }
    if (!IM.on || IM.cancelled) return;
    IM.pumping = true;
    try {
      const worker = async () => {
        for (;;) {
          if (!IM.on || IM.cancelled) return;
          const batch = takeBatch(6);
          if (!batch.length) return;
          IM.inflight += batch.length;
          await translateUnits(batch);
          IM.inflight -= batch.length;
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, Math.max(1, IM.queue.length)) }, worker));

      // 失败段落整体再试一轮，避免一页里留几个空洞
      if (!IM.on || IM.cancelled) return;
      const retry = IM.retry.filter((el) => el.isConnected !== false && !el.hasAttribute('data-lx-done'));
      IM.retry = [];
      for (let i = 0; i < retry.length; i += 3) {
        if (!IM.on || IM.cancelled) return;
        await translateUnits(retry.slice(i, i + 3));
      }

      // 还剩下的不计入「已处理」：打个可重试标记，过一会儿自己再补
      const left = IM.retry.filter((el) => el.isConnected !== false);
      IM.retry = [];
      left.forEach((el) => el.setAttribute('data-lx-fail', '1'));
      IM.failed = left.length;
      updateProgress(true);
      if (left.length) scheduleRescue(left);
    } finally {
      IM.pumping = false;
      // 队列跑空那一刻若又滚出新段落，这一轮会漏掉：补一次
      if (IM.repump) {
        IM.repump = false;
        if (IM.on && !IM.cancelled && (IM.queue.length || IM.retry.length)) setTimeout(() => { pump(); }, 60);
      }
    }
  }

  // 失败段落自动补译：3s / 10s / 30s 递进，最多 4 轮。
  // 限流往往是瞬时的，硬打 done 标记等于永久留白。
  function scheduleRescue(list) {
    const round = (IM.rescueRound = (IM.rescueRound || 0) + 1);
    if (round > 4) return;
    const delay = [3000, 10000, 30000, 60000][round - 1] || 60000;
    clearTimeout(IM.rescueTimer);
    IM.rescueTimer = setTimeout(async () => {
      if (!IM.on || IM.cancelled) return;
      const alive = list.filter((el) => el.isConnected !== false && !el.hasAttribute('data-lx-done'));
      if (!alive.length) return;
      IM.retry = alive.slice();
      await pump();
    }, delay);
  }

  // 手动再来一次：把失败标记清掉，重新排队
  function retryFailed() {
    const els = deepAll('[data-lx-fail]').filter((el) => el.isConnected !== false);
    IM.rescueRound = 0;
    clearTimeout(IM.rescueTimer);
    IM.retry = els;
    els.forEach((el) => el.removeAttribute('data-lx-fail'));
    return els.length;
  }

  // 快路径：站点（Notion / 各种 React SPA）重渲染时会把我们插进去的译文节点连带清掉，
// 段落看起来就"又变回英文了"。缓存里有译文的话，纯本地补回，不碰网络。
  function repaintFromCache(root) {
    if (!IM.on || IM.cancelled || !IM.cache.size) return 0;
    if (IM.paintAt && Date.now() - IM.paintAt < 400) return 0;   // 防抖：别和站点的重渲染对打
    IM.paintAt = Date.now();
    const list = collectUnits(root || document.body);
    let n = 0;
    for (const el of list) {
      if (el.hasAttribute('data-lx-done')) continue;
      const src = textOf(el);
      const hit = IM.cache.get(src);
      if (!hit) continue;
      const key = src.slice(0, 80);
      const c = IM.paintCount.get(key) || 0;
      if (c >= 4) continue;                 // 插 4 次都被站点删掉就放弃，别死循环
      IM.paintCount.set(key, c + 1);
      insertTr(el, hit);
      el.removeAttribute('data-lx-fail');
      n++;
      noteDone(src);
    }
    return n;
  }

  function stopObserver() {
    if (IM.obs) IM.obs.disconnect();
    IM.obs = null;
    if (IM.io) IM.io.disconnect();
    IM.io = null;
    if (IM.seen) IM.seen.clear();
    IM.seen = null;
    if (IM.obsRoots) IM.obsRoots.clear();
    IM.obsRoots = null;
    document.removeEventListener('scroll', onAnyScroll, true);
    clearTimeout(IM.timer);
    clearTimeout(IM.visTimer);
    document.removeEventListener('scroll', ovSchedule, true);
    window.removeEventListener('resize', ovSchedule);
  }

  // 虚拟列表站点（Notion / Twitter / 各种 SPA）只在视口附近渲染真实 DOM，
  // 段落是滚动过程中才创建、滚远了又被销毁，而且会把外部插进去的译文节点当脏节点清掉。
  // 所以按"滚到哪翻哪（上下各预读 2 屏）"来推进，被清掉的靠译文缓存秒补。
  function queueNearView(root) {
    if (!IM.on || IM.cancelled) return 0;
    const list = restrictMain(collectUnits(root || document.body))
      .filter((el) => !el.hasAttribute('data-lx-done') && !el.hasAttribute('data-lx-fail'));
    const vh = window.innerHeight || 800;
    let n = 0;
    for (const el of list) {
      if (IM.ovOn && IM.ov && IM.ov.items.has(el)) continue;    // 浮动层里已经有了
      const r = el.getBoundingClientRect();
      if (r.bottom < -vh * 2 || r.top > vh * 3) continue;       // 太远，等滚近再说
      if (IM.queue.includes(el) || IM.retry.includes(el)) continue;
      const src = textOf(el);
      noteTotal(src);
      const hit = IM.cache.get(src);
      if (hit) {                                                 // 翻过：本地直接补，不发请求
        insertTr(el, hit);
        noteDone(src);
        continue;
      }
      IM.queue.push(el);
      n++;
    }
    return n;
  }

  // 内部滚动容器（Notion 的 .notion-scroller）不冒泡到 window，用捕获阶段兜住
  function onAnyScroll() {
    if (!IM.on || IM.cancelled) return;
    clearTimeout(IM.visTimer);
    IM.visTimer = setTimeout(() => {
      if (!IM.on || IM.cancelled) return;
      if (IM.ovOn) ovSync();
      else repaintFromCache(document.body);
      const n = queueNearView(document.body);
      if (n) pump();
    }, 220);
  }

  const OBS_OPTS = {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['class', 'style', 'data-lx-done', 'data-lx-fail']
  };
  function observeOpenRoots() {
    if (!IM.obs) return;
    if (!IM.obsRoots) IM.obsRoots = new Set();
    for (const root of openRoots()) {
      const target = root === document ? document.body : root;
      if (!target || IM.obsRoots.has(target)) continue;
      IM.obsRoots.add(target);
      IM.obs.observe(target, OBS_OPTS);
    }
  }

  // 懒加载 / 无限滚动 / 虚拟列表：新出现的段落自动接着翻
  function startObserver() {
    stopObserver();
    if (!window.MutationObserver) return;
    document.addEventListener('scroll', onAnyScroll, true);
    IM.obs = new MutationObserver((muts) => {
      if (!IM.on || IM.cancelled) return;
      let touched = false;
      let trGone = false;
      let attrTouched = false;
      for (const m of muts) {
        if (m.type === 'attributes') {
          // 站点会抹掉隐藏原文用的 class；只调度同步，不重建任何节点。
          if (IM.ovOn && m.target.nodeType === 1 && !(m.target.closest && m.target.closest('#lx-ovl'))) attrTouched = true;
          continue;
        }
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.hasAttribute && (n.hasAttribute('data-lx-tr') || n.hasAttribute('data-lx-ui'))) continue;
          touched = true;
          break;
        }
        for (const n of m.removedNodes) {
          if (n.nodeType === 1 && n.classList && n.classList.contains('lx-tr')) { trGone = true; break; }
        }
        if (touched && trGone) break;
      }
      if (!touched && !trGone && !attrTouched) return;
      if (touched) observeOpenRoots();
      if (attrTouched) ovSchedule();
      if (trGone) {
        IM.trKilled++;
        // 同一批译文被站点反复抹掉两次以上：别跟它抢 DOM 了，改用浮动层
        if (!IM.ovOn && IM.trKilled >= 2) {
          switchToOverlay();
          return;
        }
      }
      clearTimeout(IM.timer);
      IM.timer = setTimeout(() => {
        if (!IM.on || IM.cancelled) return;
        if (trGone && !IM.ovOn) repaintFromCache(document.body);
        const n = queueNearView(document.body);
        if (n && IM.queue.length) pump();
      }, 200);
    });
    observeOpenRoots();
  }

  async function startImmersive() {
    if (IM.on) {
      // 已经开着又点了一次：把上次没翻成功的段落补上
      const n = retryFailed();
      if (n) {
        showToast(`重试 ${n} 段没翻成功的`);
        hideToast(1500);
        await pump();
      }
      return;
    }
    // 扩展重载后旧译文可能还在，但旧引擎已经失效；先清掉再重新识别整页。
    if (deepFirst('.lx-tr,#lx-ovl')) removeAllTr();
    deepAll('[data-lx-fail]').forEach((el) => el.removeAttribute('data-lx-fail'));
    const units = restrictMain(collectUnits(document.body)).filter((el) => !el.hasAttribute('data-lx-done'));
    if (!units.length) {
      showToast('没有找到可翻译的段落');
      hideToast(1800);
      return;
    }
    IM.on = true;
    IM.cancelled = false;
    IM.done = 0;
    IM.failed = 0;
    IM.only = false;
    IM.queue = units.slice();
    IM.retry = [];
    IM.inflight = 0;
    IM.rescueRound = 0;
    IM.paintCount.clear();
    IM.paintAt = 0;
    clearTimeout(IM.rescueTimer);
    IM.total = 0;
    IM.totalKeys.clear();
    IM.doneKeys.clear();
    units.forEach((el) => noteTotal(textOf(el)));
    // 译文缓存放着不清：同一页反复开关时不再重复请求接口
    IM.mode = cfg.immersiveMode || 'append';

    if (IM.mode === 'hover') {
      showToast(`悬停模式 · ${units.length} 段，鼠标移上去看译文`, { cancel: true });
      return;
    }

    startObserver();
    showToast(`翻译中 0/${units.length}`, { cancel: true, only: true });
    await pump();
    if (IM.cancelled) return;
    showToast(
      IM.failed
        ? `已翻 ${IM.done} 段 · ${IM.failed} 段稍后自动重试`
        : `全文已翻 ${IM.done} 段`,
      { only: true, restore: true }
    );
    hideToast(6000);
  }

  function stopImmersive() {
    IM.cancelled = true;
    IM.on = false;
    IM.queue = [];
    clearTimeout(IM.rescueTimer);
    deepAll('[data-lx-fail]').forEach((el) => el.removeAttribute('data-lx-fail'));
    stopObserver();
    removeAllTr();
    hideTip();
    showToast('已恢复原文');
    hideToast(1500);
  }

  function toggleImmersive() {
    if (IM.on) stopImmersive();
    else startImmersive();
  }

  /* 同一个 Alt+A 会被浏览器命令和页内 keydown 各收到一次：
     页内先按键处理，紧跟着来的那条消息就丢掉，不然刚开就被自己关掉 */
  function toggleImmersiveOnce() {
    IM.keyGuard = Date.now();
    toggleImmersive();
  }
  function toggleFromMessage() {
    if (Date.now() - (IM.keyGuard || 0) < 900) return;
    toggleImmersive();
  }

  /* ---------------- 悬停模式 ---------------- */
  let hoverTimer = null;
  let hoverEl = null;

  // 滚动到新位置就接着翻剩下的段落
  let scrollTimer = null;
  window.addEventListener('scroll', () => {
    if (!IM.on || IM.cancelled || IM.mode === 'hover') return;
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => { pump(); }, 320);
  }, { passive: true });

  document.addEventListener('mouseover', (e) => {
    if (IM.mode !== 'hover' || !IM.on) return;
    if (isUI(e)) return;
    const el = e.target.closest ? e.target.closest(UNIT_SEL) : null;
    if (!el || el.closest('[data-lx-ui],[data-lx-tr],.lx-tr')) return;
    if (el === hoverEl) return;
    hoverEl = el;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(async () => {
      const text = textOf(el);
      if (!acceptable(text)) return;
      let tr = IM.cache.get(text);
      if (!tr) {
        const res = await send({ type: 'lx-translate', texts: [text.slice(0, 1200)], to: cfg.to });
        tr = res && res.translations && res.translations[0];
        if (!tr) return;
        IM.cache.set(text, tr);
      }
      showTip(el, tr);
    }, 320);
  });

  document.addEventListener('mouseout', (e) => {
    if (IM.mode !== 'hover' || !IM.on) return;
    const el = e.target.closest ? e.target.closest(UNIT_SEL) : null;
    if (el && el === hoverEl && !isUI(e)) {
      clearTimeout(hoverTimer);
      hideTip();
    }
  });

  function showTip(el, text) {
    mountUI();
    const r = el.getBoundingClientRect();
    tip.textContent = text;
    tip.classList.add('show');
    tip.style.left = Math.max(8, Math.min(r.left, window.innerWidth - tip.offsetWidth - 12)) + 'px';
    tip.style.top = r.bottom + window.scrollY + 6 + 'px';
  }
  function hideTip() {
    if (tip) tip.classList.remove('show');
    hoverEl = null;
  }

  /* ---------------- 消息 ---------------- */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'lx-translate-selection') {
      const sel = window.getSelection();
      const text = trimQuery(sel && !sel.isCollapsed ? sel.toString() : '');
      if (!text) {
        showToast('先选中要翻译的文字');
        hideToast(1600);
        sendResponse({ ok: false });
        return true;
      }
      openPanel(text, rectOf(sel.getRangeAt(0).getBoundingClientRect()));
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === 'lx-immersive-toggle') {
      toggleFromMessage();
      sendResponse({ ok: true, on: IM.on });
      return true;
    }
    if (msg.type === 'lx-immersive-start') {
      if (!IM.on) startImmersive();
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === 'lx-immersive-retry') {
      (async () => {
        const n = retryFailed();
        if (n) await pump();
        sendResponse({ ok: true, retried: n, done: IM.done, failed: IM.failed });
      })();
      return true;
    }
    if (msg.type === 'lx-immersive-ping') {
      sendResponse({ ok: true, href: location.href, immersive: IM.on, done: IM.done, failed: IM.failed, pending: IM.queue.length + IM.retry.length + IM.inflight });
      return true;
    }
    if (msg.type === 'lx-immersive-scan') {
      // 诊断口：现在页面上到底有多少段被识别为正文、多少已有译文
      const list = restrictMain(collectUnits(document.body));
      sendResponse({
        ok: true, href: location.href,
        units: list.length,
        done: list.filter((e) => e.hasAttribute('data-lx-done')).length,
        fail: deepAll('[data-lx-fail]').length,
        tr: deepAll('.lx-tr').length,
        ovl: document.querySelectorAll('.lx-ovl').length,
        ovOn: !!IM.ovOn,
        ovItems: IM.ov ? IM.ov.items.size : -1,
        ovError: IM.ovError,
        queued: IM.queue.length,
        cache: IM.cache.size,
        watching: !!IM.obs
      });
      return true;
    }
    if (msg.type === 'lx-immersive-stop') {
      stopImmersive();
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === 'lx-ping') {
      sendResponse({ ok: true, immersive: IM.on });
      return true;
    }
  });

  // 快捷键兜底：浏览器命令被占用时，页内也能用 Alt+T 开关整页对照
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 't' || e.key === 'T')) {
      toggleImmersiveOnce();
    }
  });

  // 仅用于离线测试/调试（网页脚本无法触达扩展的隔离环境）
  if (window.__LX_DEBUG__) window.__LX = { collectUnits, restrictMain, IM };
})();