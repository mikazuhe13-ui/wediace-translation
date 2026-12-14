/* Wediace — PDF 阅读器（pdf.js 渲染 + 文本层划词）
 * 面板复用 panel.js，与网页端同一份 UI。
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const viewer = $('viewer');
  const drop = $('drop');
  const banner = $('banner');
  const progress = $('progress');

  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdf.worker.min.js');

  const state = {
    pdf: null,
    scale: 1.2,
    fitScale: 1.2,
    pages: [],       // {div, canvas, layer, rendered, rendering}
    pageNo: 1,
    name: ''
  };

  /* ---------------- 面板 ---------------- */
  let host = null;
  let panel = null;
  let ball = null;

  function mountPanel() {
    if (host && document.body.contains(host)) return;
    host = document.createElement('div');
    host.setAttribute('data-lx-ui', '1');
    host.style.cssText = 'all:initial; position:static;';
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = window.LPPanel.CSS + `
      .ball { position: fixed; z-index: 2147483646; width: 26px; height: 26px; border-radius: 50%;
        background: linear-gradient(135deg, #0ea5e9, #6366f1); color: #fff; font-size: 13px;
        display: none; align-items: center; justify-content: center; cursor: pointer;
        box-shadow: 0 4px 14px rgba(30,64,175,.35), 0 0 0 3px rgba(255,255,255,.9); user-select: none; }
      .ball.show { display: flex; }
      .ball:hover { transform: scale(1.12); }
      * { box-sizing: border-box; font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
    `;
    root.appendChild(style);
    document.body.appendChild(host);

    ball = document.createElement('div');
    ball.className = 'ball';
    ball.textContent = '译';
    ball.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    ball.addEventListener('click', () => {
      if (pending) showPanel(pending.text, pending.rect);
      ball.classList.remove('show');
    });
    root.appendChild(ball);

    panel = window.LPPanel.create(root, {
      lookup: (text) => chrome.runtime.sendMessage({ type: 'lx-lookup', text }),
      addWord: (item) => chrome.runtime.sendMessage({ type: 'lx-word-add', item }),
      delWord: (w) => chrome.runtime.sendMessage({ type: 'lx-word-del', w }).catch(() => null),
      hasWord: async (w) => {
        const r = await chrome.runtime.sendMessage({ type: 'lx-word-has', w }).catch(() => null);
        return !!(r && r.has);
      },
      speak
    });
  }

  function speak(text, audioUrl) {
    try {
      if (audioUrl) {
        new Audio(audioUrl).play().catch(() => synth(text));
        return;
      }
    } catch { /* fallthrough */ }
    synth(text);
  }
  function synth(text) {
    if (!window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }

  function showPanel(text, rect) {
    mountPanel();
    panel.show(text, rect);
    chrome.storage.local.get('lx::cfg').then(({ 'lx::cfg': cfg }) => {
      if (cfg && cfg.autoSpeak) setTimeout(() => synth(text), 260);
    });
  }

  /* ---------------- 选区 ---------------- */
  let pending = null;

  const inLayer = (node) => {
    let n = node;
    while (n && n !== document) {
      if (n.classList && n.classList.contains('textLayer')) return true;
      n = n.parentNode;
    }
    return false;
  };

  document.addEventListener('mouseup', (e) => {
    if (host && e.composedPath && e.composedPath().includes(host)) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      if (ball) ball.classList.remove('show');
      return;
    }
    if (!inLayer(sel.anchorNode)) return;
    const text = sel.toString().trim();
    if (text.length > 1000) return;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    pending = { text, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } };
    mountPanel();
    ball.style.left = Math.min(r.right + 6, window.innerWidth - 40) + 'px';
    ball.style.top = Math.max(56, r.bottom - 30) + 'px';
    ball.classList.add('show');
  });

  document.addEventListener('dblclick', (e) => {
    if (host && e.composedPath && e.composedPath().includes(host)) return;
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    if (!text || text.length > 60) return;
    if (!inLayer(sel.anchorNode)) return;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    if (ball) ball.classList.remove('show');
    showPanel(text, { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
  });

  document.addEventListener('mousedown', (e) => {
    if (host && e.composedPath && e.composedPath().includes(host)) return;
    if (ball) ball.classList.remove('show');
    if (panel) panel.hide();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (ball) ball.classList.remove('show');
      if (panel) panel.hide();
    }
  });

  /* ---------------- 加载 PDF ---------------- */
  function status(msg, ms = 2200) {
    if (!msg) return;
    banner.textContent = msg;
    banner.classList.add('show');
    if (ms) setTimeout(() => banner.classList.remove('show'), ms);
  }

  function bannerAction(text, onClick) {
    banner.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = text;
    const btn = document.createElement('button');
    btn.textContent = '授权并重试';
    btn.addEventListener('click', onClick);
    banner.appendChild(span);
    banner.appendChild(btn);
    banner.classList.add('show');
  }

  async function loadBuffer(buf, name) {
    progress.classList.add('on');
    state.name = name || '';
    $('fileName').textContent = name || '';
    // 换文件时把上一份 pdf 的 worker 内存释放掉
    if (state.pdf) {
      try { await state.pdf.destroy(); } catch { /* 忽略 */ }
      state.pdf = null;
    }
    try {
      state.pdf = await pdfjsLib.getDocument({
        data: buf,
        cMapUrl: chrome.runtime.getURL('vendor/cmaps/'),
        cMapPacked: true,
        standardFontDataUrl: chrome.runtime.getURL('vendor/standard_fonts/')
      }).promise;
      await buildShells();
      observePages();
      progress.classList.remove('on');
      drop.style.display = 'none';
    } catch (e) {
      progress.classList.remove('on');
      status('解析失败：' + e.message, 5000);
    }
  }

  async function loadUrl(url) {
    progress.classList.add('on');
    status('正在下载 PDF…', 0);
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = await res.arrayBuffer();
      banner.classList.remove('show');
      await loadBuffer(buf, decodeURIComponent(url.split('/').pop() || 'document.pdf'));
    } catch (e) {
      progress.classList.remove('on');
      bannerAction(`无法读取该地址（${e.message}），可能是跨域或缺少站点授权。也可以直接把文件拖进来。`, async () => {
        try {
          const origin = new URL(url).origin + '/*';
          const ok = await chrome.permissions.request({ origins: [origin] });
          if (ok) loadUrl(url);
          else status('未获得授权', 3000);
        } catch (err) {
          status('授权失败：' + err.message, 4000);
        }
      });
    }
  }

  /* ---------------- 页面骨架 ---------------- */
  function fitScaleFor(page) {
    const vp = page.getViewport({ scale: 1 });
    const avail = viewer.clientWidth - 40;
    return Math.max(0.5, Math.min(3, avail / vp.width));
  }

  async function buildShells() {
    state.pages.forEach((p) => p.div.remove());
    state.pages = [];
    viewer.querySelectorAll('.page').forEach((n) => n.remove());

    const first = await state.pdf.getPage(1);
    const fit = fitScaleFor(first);
    if (!state.userZoomed) state.scale = fit;
    state.fitScale = fit;
    // 骨架统一按首页尺寸排，避免几百页的 PDF 一次性解析每页、还一次性分配上千张 canvas 位图
    const vp0 = first.getViewport({ scale: state.scale });

    for (let i = 1; i <= state.pdf.numPages; i++) {
      const div = document.createElement('div');
      div.className = 'page loading';
      div.dataset.page = String(i);
      div.style.width = vp0.width + 'px';
      div.style.height = vp0.height + 'px';

      const canvas = document.createElement('canvas');   // 尺寸等真正渲染时再给
      canvas.style.width = '100%';
      canvas.style.height = '100%';

      const layer = document.createElement('div');
      layer.className = 'textLayer';

      div.appendChild(canvas);
      div.appendChild(layer);
      viewer.appendChild(div);

      state.pages.push({ div, canvas, layer, rendered: false, rendering: false });
    }
    updatePageInfo();
    $('zoomInfo').textContent = Math.round(state.scale * 100) + '%';
  }

  // 滚远的页把位图还回去，长文档才不会一路吃满内存
  function freePage(index) {
    const rec = state.pages[index];
    if (!rec || !rec.rendered) return;
    rec.canvas.width = 0;
    rec.canvas.height = 0;
    rec.layer.innerHTML = '';
    rec.rendered = false;
  }

  async function renderPage(index) {
    const rec = state.pages[index];
    if (!rec || rec.rendered || rec.rendering) return;
    rec.rendering = true;
    try {
      const page = await state.pdf.getPage(index + 1);
      const vp = page.getViewport({ scale: state.scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      // 骨架是按首页尺寸建的，横竖混排的 PDF 在这里按真实页尺寸校正
      rec.div.style.width = vp.width + 'px';
      rec.div.style.height = vp.height + 'px';

      rec.canvas.width = Math.floor(vp.width * dpr);
      rec.canvas.height = Math.floor(vp.height * dpr);
      rec.canvas.style.width = vp.width + 'px';
      rec.canvas.style.height = vp.height + 'px';

      const ctx = rec.canvas.getContext('2d');
      await page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
      }).promise;

      await buildTextLayer(rec, page, vp);
      rec.rendered = true;
      rec.div.classList.remove('loading');
    } catch (e) {
      rec.div.classList.remove('loading');
    } finally {
      rec.rendering = false;
    }
  }

  async function buildTextLayer(rec, page, vp) {
    const tc = await page.getTextContent();
    const frag = document.createDocumentFragment();
    const spans = [];

    for (const item of tc.items) {
      if (!item.str || !item.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
      const fontHeight = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[1], tx[3]) || 10;

      const span = document.createElement('span');
      span.textContent = item.str;
      span.style.left = tx[4].toFixed(2) + 'px';
      span.style.top = (tx[5] - fontHeight * 0.86).toFixed(2) + 'px';
      span.style.fontSize = fontHeight.toFixed(2) + 'px';
      if (item.dir) span.dir = item.dir;
      span.dataset.w = (item.width * vp.scale).toFixed(2);
      frag.appendChild(span);
      spans.push(span);
    }

    const layer = rec.layer;
    layer.innerHTML = '';
    layer.appendChild(frag);

    // 横向校准：让占位宽度与 PDF 中实际文本宽度一致，选区才不会错位
    for (const span of spans) {
      const target = parseFloat(span.dataset.w);
      delete span.dataset.w;
      if (!target || target <= 0) continue;
      const actual = span.getBoundingClientRect().width;
      if (actual > 0.5) span.style.transform = `scaleX(${(target / actual).toFixed(4)})`;
    }
  }

  /* ---------------- 懒加载 ---------------- */
  let observer = null;
  function observePages() {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver((entries) => {
      const vr = viewer.getBoundingClientRect();
      for (const en of entries) {
        const idx = Number(en.target.dataset.page) - 1;
        if (!en.isIntersecting) {
          const r = en.boundingClientRect;
          if (r.bottom < vr.top - 2400 || r.top > vr.bottom + 2400) freePage(idx);
          continue;
        }
        renderPage(idx);
        const near = [
          state.pages[idx - 1] && state.pages[idx - 1].div,
          state.pages[idx + 1] && state.pages[idx + 1].div
        ].filter(Boolean);
        near.forEach((d) => renderPage(Number(d.dataset.page) - 1));
      }
    }, { root: viewer, rootMargin: '600px 0px' });

    state.pages.forEach((p) => observer.observe(p.div));
    // 首屏立即渲染
    renderPage(0);
  }

  /* ---------------- 导航 / 缩放 ---------------- */
  function updatePageInfo() {
    $('pageInfo').textContent = `${state.pageNo} / ${state.pdf ? state.pdf.numPages : '–'}`;
  }

  viewer.addEventListener('scroll', () => {
    const mid = viewer.scrollTop + viewer.clientHeight / 2;
    for (let i = 0; i < state.pages.length; i++) {
      const el = state.pages[i].div;
      if (el.offsetTop <= mid && el.offsetTop + el.offsetHeight > mid) {
        state.pageNo = i + 1;
        updatePageInfo();
        break;
      }
    }
  });

  function goPage(n) {
    if (!state.pdf) return;
    const i = Math.max(0, Math.min(state.pdf.numPages - 1, n - 1));
    const el = state.pages[i];
    if (el) viewer.scrollTo({ top: el.div.offsetTop - 12, behavior: 'smooth' });
  }

  $('prevBtn').addEventListener('click', () => goPage(state.pageNo - 1));
  $('nextBtn').addEventListener('click', () => goPage(state.pageNo + 1));

  async function setZoom(next) {
    if (!state.pdf) return;
    state.scale = Math.max(0.4, Math.min(4, next));
    state.userZoomed = true;
    const y = viewer.scrollTop;
    await buildShells();
    observePages();
    viewer.scrollTop = y;
    $('zoomInfo').textContent = Math.round(state.scale * 100) + '%';
  }

  $('zoomIn').addEventListener('click', () => setZoom(state.scale * 1.15));
  $('zoomOut').addEventListener('click', () => setZoom(state.scale / 1.15));
  $('fitBtn').addEventListener('click', () => {
    state.userZoomed = false;
    setZoom(state.fitScale);
  });

  /* ---------------- 打开文件 ---------------- */
  $('openBtn').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const buf = await f.arrayBuffer();
    loadBuffer(buf, f.name);
  });

  ['dragenter', 'dragover'].forEach((ev) =>
    document.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('hover');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    document.addEventListener(ev, (e) => {
      e.preventDefault();
      if (ev === 'dragleave' && e.relatedTarget) return;
      drop.classList.remove('hover');
    })
  );
  document.addEventListener('drop', async (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') {
      status('这个文件不是 PDF', 2600);
      return;
    }
    const buf = await f.arrayBuffer();
    loadBuffer(buf, f.name);
  });

  /* ---------------- 启动 ---------------- */
  const params = new URLSearchParams(location.search);
  const fileUrl = params.get('file');
  if (fileUrl) loadUrl(fileUrl);
})();