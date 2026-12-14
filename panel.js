/* Wediace — 共享译面板（content script 与 pdf 阅读器共用）
 * 用法：const panel = LPPanel.create(shadowRoot, { lookup, addWord, hasWord, speak });
 *       panel.show(text, rect) / panel.hide()
 */
(() => {
  const CSS = `
    * { box-sizing: border-box; font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
    .panel {
      position: fixed; z-index: 2147483647; width: min(380px, calc(100vw - 20px)); max-height: min(66vh, 520px);
      display: none; flex-direction: column; background: #fff; color: #0f172a;
      border-radius: 16px; overflow: hidden;
      box-shadow: 0 18px 60px rgba(15, 23, 42, .22), 0 0 0 1px rgba(15, 23, 42, .07);
    }
    .panel.show { display: flex; }
    .head { padding: 12px 14px 8px; border-bottom: 1px solid #eef2f7; cursor: move; user-select: none; touch-action: none; }
    .head .acts, .head .phon { cursor: auto; }
    .wordline { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .word { font-size: 20px; font-weight: 650; letter-spacing: -.2px; line-height: 1.3; word-break: break-word; }
    .phon { display: flex; gap: 10px; margin-top: 3px; font-size: 12px; color: #64748b; }
    .phon span { cursor: pointer; }
    .phon span:hover { color: #0284c7; }
    .acts { margin-left: auto; display: flex; gap: 2px; }
    .ico {
      width: 26px; height: 26px; border: 0; background: transparent; border-radius: 7px;
      cursor: pointer; font-size: 14px; color: #64748b; line-height: 1; display: grid; place-items: center;
    }
    .ico:hover { background: #f1f5f9; color: #0f172a; }
    .ico.on { color: #f59e0b; }
    .body { padding: 10px 14px 12px; overflow-y: auto; font-size: 13px; line-height: 1.65; }
    .body::-webkit-scrollbar { width: 6px; }
    .body::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 3px; }
    .sec + .sec { margin-top: 12px; }
    .sec-t { font-size: 11px; letter-spacing: .06em; color: #94a3b8; margin-bottom: 4px; text-transform: uppercase; }
    .tr { font-size: 15px; line-height: 1.7; color: #0f172a; }
    ul.defs { list-style: none; margin: 0; padding: 0; }
    ul.defs li { padding: 3px 0 3px 10px; position: relative; }
    ul.defs li::before {
      content: ""; position: absolute; left: 0; top: 11px; width: 4px; height: 4px;
      border-radius: 50%; background: #a5b4fc;
    }
    .chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .chip { font-size: 11px; padding: 2px 7px; border-radius: 999px; background: #f1f5f9; color: #475569; }
    .chip.blue { background: #eff6ff; color: #2563eb; }
    .chip.link { cursor: pointer; border: 1px solid #e2e8f0; background: #fff; color: #0f766e; }
    .chip.link:hover { background: #ecfdf5; border-color: #99f6e4; }
    .sec-t .hint { text-transform: none; letter-spacing: 0; color: #cbd5e1; font-size: 10px; margin-left: 4px; }
    ul.endefs { list-style: none; margin: 0; padding: 0; }
    ul.endefs li { padding: 4px 0 4px 10px; position: relative; color: #334155; line-height: 1.55; }
    ul.endefs li::before {
      content: ""; position: absolute; left: 0; top: 11px; width: 4px; height: 4px;
      border-radius: 50%; background: #f0abfc;
    }
    ul.endefs li .pos { font-size: 10.5px; font-style: italic; color: #7c3aed; margin-right: 5px; }
    ul.endefs .ex { margin-top: 3px; font-size: 12.5px; font-style: italic; color: #94a3b8; }
    .sent { padding: 6px 0; border-top: 1px dashed #eef2f7; }
    .sent:first-child { border-top: 0; padding-top: 0; }
    .sent .en { color: #334155; }
    .sent .zh { color: #64748b; margin-top: 2px; }
    .sent .src { font-size: 11px; color: #94a3b8; }
    .webline { color: #475569; }
    .foot {
      padding: 7px 14px; border-top: 1px solid #eef2f7; background: #fafbfc;
      font-size: 11px; color: #94a3b8; display: flex; gap: 8px; align-items: center;
    }
    .foot .ok { color: #0ea5e9; }
    .foot .sync { margin-left: auto; color: #94a3b8; }
    .loading { display: flex; gap: 8px; align-items: center; color: #94a3b8; padding: 14px 0; }
    .dotpulse { display: flex; gap: 4px; }
    .dotpulse i { width: 6px; height: 6px; border-radius: 50%; background: #a5b4fc; animation: lp 1s infinite ease-in-out; }
    .dotpulse i:nth-child(2) { animation-delay: .15s; }
    .dotpulse i:nth-child(3) { animation-delay: .3s; }
    @keyframes lp { 0%,100% { opacity: .3; transform: translateY(0); } 50% { opacity: 1; transform: translateY(-3px); } }
    .err { color: #dc2626; font-size: 12px; line-height: 1.6; }
    @media (prefers-color-scheme: dark) {
      .panel { background: #16181d; color: #e5e7eb; box-shadow: 0 18px 60px rgba(0,0,0,.6), 0 0 0 1px #2a2d35; }
      .head { border-color: #24272e; }
      .body { color: #d1d5db; }
      .tr { color: #f3f4f6; }
      .word { color: #f9fafb; }
      .ico:hover { background: #24272e; color: #fff; }
      .chip { background: #24272e; color: #9ca3af; }
      .chip.blue { background: #17233a; color: #60a5fa; }
    .chip.link { background: #12141a; color: #5eead4; border-color: #2a2f38; }
    .chip.link:hover { background: #16221f; }
    .sec-t .hint { color: #4b5563; }
      .sent .en { color: #cbd5e1; }
      .sent .zh { color: #9ca3af; }
      .sent { border-color: #24272e; }
      .foot { background: #12141a; border-color: #24272e; color: #6b7280; }
      .webline { color: #9ca3af; }
      ul.defs li::before { background: #4f46e5; }
      ul.endefs li { color: #cbd5e1; }
      ul.endefs li::before { background: #a855f7; }
      ul.endefs li .pos { color: #c084fc; }
      ul.endefs .ex { color: #6b7280; }
    }
  `;

  const SRC_LABEL = {
    youdao: '有道词典',
    dictionaryapi: 'dictionaryapi',
    mymemory: 'MyMemory',
    google: 'Google',
    'same-lang': '原文',
    none: '—'
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function create(root, opts) {
    const o = Object.assign({
      lookup: async () => ({ ok: false }),
      addWord: () => {},
      delWord: () => {},
      hasWord: () => {},
      speak: () => {},
      onSync: null
    }, opts || {});

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.addEventListener('mousedown', (e) => e.stopPropagation());
    root.appendChild(panel);

    let onHide = null;
    let savedPos = null;
    let drag = null;

    function clampPos(left, top) {
      const margin = 10;
      const w = panel.offsetWidth || Math.min(380, window.innerWidth - 20);
      const h = panel.offsetHeight || 300;
      return {
        left: Math.max(margin, Math.min(left, window.innerWidth - w - margin)),
        top: Math.max(margin, Math.min(top, window.innerHeight - h - margin))
      };
    }

    // 用事件委托，render() 重写标题后拖动仍然有效。
    panel.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.target.closest('.head') || e.target.closest('button,[data-a],.phon')) return;
      const r = panel.getBoundingClientRect();
      drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
      if (panel.setPointerCapture) panel.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    panel.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      savedPos = clampPos(e.clientX - drag.dx, e.clientY - drag.dy);
      panel.style.left = savedPos.left + 'px';
      panel.style.top = savedPos.top + 'px';
    });
    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (panel.releasePointerCapture && panel.hasPointerCapture && panel.hasPointerCapture(e.pointerId)) panel.releasePointerCapture(e.pointerId);
      drag = null;
    };
    panel.addEventListener('pointerup', endDrag);
    panel.addEventListener('pointercancel', endDrag);
    window.addEventListener('resize', () => {
      if (!savedPos) return;
      savedPos = clampPos(savedPos.left, savedPos.top);
      panel.style.left = savedPos.left + 'px';
      panel.style.top = savedPos.top + 'px';
    });

    function hide() {
      panel.classList.remove('show');
      if (onHide) onHide();
    }

    function place(rect) {
      panel.classList.add('show');
      const margin = 10;
      if (savedPos) {
        savedPos = clampPos(savedPos.left, savedPos.top);
        panel.style.left = savedPos.left + 'px';
        panel.style.top = savedPos.top + 'px';
        return;
      }
      const w = panel.offsetWidth || Math.min(380, window.innerWidth - 20);
      let left = rect.left + (rect.width || 0) / 2 - w / 2;
      left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
      let top = (rect.bottom || 0) + 10;
      const h = panel.offsetHeight || 300;
      if (top + h > window.innerHeight - margin) top = Math.max(margin, (rect.top || 0) - h - 10);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
    }

    function skeleton(text) {
      panel.innerHTML = `
        <div class="head"><div class="wordline"><div class="word">${esc(String(text).slice(0, 60))}</div></div></div>
        <div class="body"><div class="loading"><span class="dotpulse"><i></i><i></i><i></i></span> 查询中…</div></div>`;
    }

    const FAIL_TIP = {
      'empty': '没选中文字。',
      'all-sources-failed': '没查到结果：有道、英英词典和机翻都没给出内容。可能是网络被拦截或接口限流，换个词再试试。',
      'network': '网络不通。检查一下代理或稍后再试。'
    };

    // 长句只显示开头，鼠标悬停看全文
    function short(t, n) {
      const s = String(t || '');
      return s.length > n ? s.slice(0, n) + '…' : s;
    }

    function render(res, text) {
      if (!res || !res.ok) {
        const msg = res && res.stale
          ? '扩展刚更新过，本页的脚本已失效。翻一下这个网页（F5）再划过一次就好。'
          : (FAIL_TIP[res && res.reason] || '没查到结果。可能是网络被拦截、接口限流，或这段文字没有可用的翻译源。');
        panel.innerHTML = `
          <div class="head"><div class="wordline"><div class="word" title="${esc(String(text))}">${esc(short(text, 60))}</div>
            <div class="acts"><button class="ico" data-a="close">✕</button></div></div></div>
          <div class="body"><div class="err">${esc(msg)}</div></div>`;
        bind(res, text);
        return;
      }

      const head = `
        <div class="head">
          <div class="wordline">
            <div class="word" title="${esc(res.query)}">${esc(short(res.query, 80))}</div>
            <div class="acts">
              <button class="ico" data-a="speak" title="朗读">🔊</button>
              <button class="ico" data-a="star" title="加入生词本">☆</button>
              <button class="ico" data-a="copy" title="复制译文">⧉</button>
              <button class="ico" data-a="close" title="关闭">✕</button>
            </div>
          </div>
          ${res.phonetic && (res.phonetic.us || res.phonetic.uk) ? `
            <div class="phon">
              ${res.phonetic.uk ? `<span data-a="speak-uk">英 /${esc(res.phonetic.uk)}/</span>` : ''}
              ${res.phonetic.us ? `<span data-a="speak-us">美 /${esc(res.phonetic.us)}/</span>` : ''}
            </div>` : ''}
          ${!res.phonetic || (!res.phonetic.us && !res.phonetic.uk) ? (res.pinyin ? `<div class="phon"><span>拼音 ${esc(res.pinyin)}</span></div>` : '') : ''}
          ${res.exam && res.exam.length ? `<div class="chips" style="margin-top:6px">${res.exam.map((x) => `<span class="chip blue">${esc(x)}</span>`).join('')}</div>` : ''}
        </div>`;

      const secs = [];
      if (res.translation) secs.push(`<div class="sec"><div class="sec-t">${res.to && res.to !== 'zh-CN' && res.to !== 'zh-TW' ? '英文' : '翻译'}</div><div class="tr">${esc(res.translation)}</div></div>`);
      if (res.defs && res.defs.length) secs.push(`<div class="sec"><div class="sec-t">释义</div><ul class="defs">${res.defs.slice(0, 8).map((d) => `<li>${esc(d)}</li>`).join('')}</ul></div>`);
      if (res.enDefs && res.enDefs.length) secs.push(`<div class="sec"><div class="sec-t">英英释义</div><ul class="endefs">${res.enDefs.slice(0, 4).map((d) => `<li>${d.pos ? `<span class="pos">${esc(d.pos)}.</span>` : ''}${esc(d.def)}${d.ex ? `<div class="ex">${esc(d.ex)}</div>` : ''}</li>`).join('')}</ul></div>`);
      // 变形可点：went → go，点一下直接查原形
      if (res.forms && res.forms.length) secs.push(`<div class="sec"><div class="sec-t">变形 <span class="hint">点一下查原形</span></div><div class="chips">${res.forms.slice(0, 8).map((f) => `<span class="chip link" data-w="${esc(f.value)}" title="查 ${esc(f.value)}">${esc(f.name)} ${esc(f.value)}</span>`).join('')}</div></div>`);
      if (res.sents && res.sents.length) secs.push(`<div class="sec"><div class="sec-t">例句</div>${res.sents.slice(0, 3).map((s) => `
        <div class="sent"><div class="en">${esc(s.en)}</div>${s.zh ? `<div class="zh">${esc(s.zh)}</div>` : ''}${s.from ? `<div class="src">${esc(s.from)}</div>` : ''}</div>`).join('')}</div>`);
      if (res.web && res.web.length) secs.push(`<div class="sec"><div class="sec-t">网络释义</div>${res.web.slice(0, 3).map((w) => `<div class="webline"><b>${esc(w.key)}</b>：${esc(w.lines.join('；'))}</div>`).join('')}</div>`);

      const label = (res.sources || []).map((s) => SRC_LABEL[s] || s).join(' + ') || '—';
      panel.innerHTML = head + `<div class="body">${secs.join('')}</div>
        <div class="foot"><span class="ok">${esc(label)}</span><span>${res.cached ? '缓存' : '实时'}</span>${res.truncated ? '<span>仅查前 800 字</span>' : ''}
        <span class="sync" data-sync></span></div>`;
      bind(res, text);
    }

    function bind(res, text) {
      const closeBtn = panel.querySelector('[data-a="close"]');
      if (closeBtn) closeBtn.addEventListener('click', hide);

      const speakBtn = panel.querySelector('[data-a="speak"]');
      if (speakBtn) {
        speakBtn.addEventListener('click', () => {
          const audio = res && res.audio ? (res.audio.us || res.audio.uk) : '';
          o.speak((res && res.query) || text, audio);
        });
      }
      const uk = panel.querySelector('[data-a="speak-uk"]');
      if (uk) uk.addEventListener('click', () => o.speak(res.query, res.audio && res.audio.uk));
      const us = panel.querySelector('[data-a="speak-us"]');
      if (us) us.addEventListener('click', () => o.speak(res.query, res.audio && res.audio.us));

      const copyBtn = panel.querySelector('[data-a="copy"]');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          const out = (res && (res.translation || (res.defs && res.defs[0]))) || text;
          try {
            await navigator.clipboard.writeText(out);
            copyBtn.textContent = '✓';
            setTimeout(() => { copyBtn.textContent = '⧉'; }, 1000);
          } catch { /* 忽略 */ }
        });
      }

      const starBtn = panel.querySelector('[data-a="star"]');
      if (starBtn && res && res.ok) {
        let saved = false;
        const paint = (on) => {
          saved = on;
          starBtn.textContent = on ? '★' : '☆';
          starBtn.classList.toggle('on', on);
          starBtn.title = on ? '从生词本移除' : '加入生词本';
        };
        Promise.resolve(o.hasWord(res.query)).then((has) => paint(!!has)).catch(() => {});
        starBtn.addEventListener('click', async () => {
          const sync = panel.querySelector('[data-sync]');
          if (saved) {
            await o.delWord(res.query);
            paint(false);
            if (sync) sync.textContent = '已从生词本移除';
            return;
          }
          const item = {
            w: res.query,
            // 英文词没有机翻，释义就是中文意思；中文词两边都留，Notion 里一眼能看懂
            t: [res.translation, (res.defs && res.defs[0]) || ''].filter(Boolean).join('；').slice(0, 300),
            ctx: (document.title || '').slice(0, 120),
            url: location.href,
            ts: Date.now()
          };
          const r = await o.addWord(item);
          paint(true);
          if (sync) {
            sync.textContent = r && r.synced
              ? '已同步'
              : (r && r.syncError ? '同步失败：' + r.syncError.slice(0, 40) : (r && r.existed ? '已在生词本' : ''));
          }
        });
      }
    // 变形 chip 点一下：直接查这个形式（went → go 的原形、复数等）
      panel.querySelectorAll('[data-w]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const w = chip.getAttribute('data-w');
          if (!w) return;
          if (o.onWordTap) { o.onWordTap(w); return; }
          if (render._selfLookup) render._selfLookup(w);
        });
      });
    }

    async function show(text, rect) {
      skeleton(text);
      place(rect);
      let res = null;
      try {
        res = await o.lookup(text);
      } catch (e) {
        res = { ok: false };
      }
      render(res, text);
      place(rect);
      if (o.onShow) o.onShow(res, text);
      return res;
    }

    return { show, hide, el: panel, setOnHide: (fn) => { onHide = fn; } };
  }

  window.LPPanel = { CSS, create, esc };
})();