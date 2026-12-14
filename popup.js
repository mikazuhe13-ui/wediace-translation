/* Wediace — popup */

const $ = (id) => document.getElementById(id);
// 版本号露在标题后面，一眼能看出 Chrome 里跑的是不是刚装的那版
try {
  const v = chrome.runtime.getManifest().version;
  const el = $('ver');
  if (el) el.textContent = 'v' + v;
} catch (e) { /* 忽略 */ }
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SRC = { youdao: '有道词典', dictionaryapi: 'dictionaryapi', mymemory: 'MyMemory', google: 'Google', 'same-lang': '原文', none: '—' };
let lastResult = null;
let lastText = '';
let pageInfo = null;

// 扩展重载后，旧标签页里的 content script 会失效。用户已经点了扩展图标，
// activeTab 权限可用，自动补注脚本再重试，不把正常网页误报成“不支持”。
async function sendTab(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch (first) {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['panel.js', 'content.js'] });
    await new Promise((r) => setTimeout(r, 120));
    return chrome.tabs.sendMessage(tabId, msg);
  }
}

function pageError(e) {
  const s = String(e && e.message || e);
  if (/chrome:\/\/|extensions gallery|Cannot access|Cannot script|Missing host permission/i.test(s)) return '这个页面禁止扩展注入（如 chrome:// 或扩展商店）';
  return '页面连接失败，请刷新网页后再试';
}

const activeTab = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && tab.id ? tab : null;
};

/* 只探活，不注入：chrome:// 之类的页面 sendMessage 会直接抛错 */
async function probePage() {
  const tab = await activeTab();
  if (!tab) return { state: 'none' };
  const isInner = /^(chrome|edge|about|devtools|chrome-extension):/i.test(tab.url || '');
  if (isInner) return { state: 'blocked', tabId: tab.id };
  try {
    const p = await chrome.tabs.sendMessage(tab.id, { type: 'lx-immersive-ping' });
    if (!p || !p.ok) return { state: 'idle', tabId: tab.id };
    return {
      state: p.immersive ? 'on' : 'idle',
      tabId: tab.id,
      done: p.done || 0,
      failed: p.failed || 0,
      pending: p.pending || 0
    };
  } catch {
    // 没注入过（或刚更新扩展）：不算错误，点按钮时会自动补注
    return { state: 'idle', tabId: tab.id };
  }
}

function paintPageBar(info) {
  pageInfo = info;
  const dot = $('pdot');
  dot.className = 'dot';
  $('refill').style.display = 'none';
  $('stopImm').style.display = 'none';

  if (!info || info.state === 'none') {
    $('pstate').textContent = '没有可操作的活动标签页';
    return;
  }
  if (info.state === 'blocked') {
    dot.classList.add('warn');
    $('pstate').textContent = '这个页面不能翻译（浏览器内部页 / 扩展商店）';
    $('immersive').disabled = true;
    return;
  }
  $('immersive').disabled = false;

  if (info.state !== 'on') {
    $('pstate').textContent = '本页还没开始整页对照';
    return;
  }
  dot.classList.add('on');
  const bits = [`已翻 ${info.done} 段`];
  if (info.pending) bits.push(`${info.pending} 段在排队`);
  if (info.failed) bits.push(`${info.failed} 段待补`);
  $('pstate').textContent = bits.join(' · ');
  $('stopImm').style.display = '';
  if (info.failed) $('refill').style.display = '';
}

function renderLoading(text) {
  const out = $('out');
  out.classList.remove('empty');
  out.innerHTML = `<div class="card"><div class="q">${esc(text)}</div><div class="meta">查询中…</div></div>`;
  $('copyOut').disabled = true;
}

function render(res, text) {
  const out = $('out');
  out.classList.remove('empty');
  if (!res || !res.ok) {
    out.innerHTML = `<div class="card"><div class="q">${esc(text)}</div>
      <div class="meta" style="color:#dc2626">没查到结果 · 接口可能被限流或网络不通，稍后重试</div></div>`;
    $('copyOut').disabled = true;
    return;
  }
  const parts = [];
  const inner = [];
  if (res.translation) inner.push(`<div class="tr">${esc(res.translation)}</div>`);
  if (res.defs && res.defs.length) inner.push(`<ul class="defs">${res.defs.slice(0, 5).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`);
  if (res.enDefs && res.enDefs.length) {
    inner.push(`<div class="lbl">英英释义</div><ul class="endefs">${res.enDefs.slice(0, 3).map((d) => `<li>${d.pos ? `<span class="pos">${esc(d.pos)}.</span>` : ''}${esc(d.def)}</li>`).join('')}</ul>`);
  }
  if (res.sents && res.sents.length) {
    inner.push(`<div class="lbl">例句</div>${res.sents.slice(0, 2).map((s) => `<div class="sent"><div class="en">${esc(s.en)}</div>${s.zh ? `<div class="zh">${esc(s.zh)}</div>` : ''}</div>`).join('')}`);
  }
  parts.push(`<div class="card">
    <div class="q" title="${esc(res.query)}">${esc(res.query.length > 80 ? res.query.slice(0, 80) + '…' : res.query)}</div>
    ${res.phonetic && (res.phonetic.uk || res.phonetic.us)
      ? `<div class="ph">${res.phonetic.uk ? '英 /' + esc(res.phonetic.uk) + '/' : ''} ${res.phonetic.us ? ' 美 /' + esc(res.phonetic.us) + '/' : ''}</div>`
      : (res.pinyin ? `<div class="ph">拼音 ${esc(res.pinyin)}</div>` : '')}
    ${inner.join('')}
    <div class="meta"><span>${esc((res.sources || []).map((s) => SRC[s] || s).join(' + '))}</span><span>${res.truncated ? '仅查前 800 字' : (res.cached ? '缓存' : '实时')}</span></div>
  </div>`);
  out.innerHTML = parts.join('');
  $('copyOut').disabled = false;
  paintMore();
}

/* 结果超出可视高度时给底部加淡出，读起来不至于像断了半张卡 */
function paintMore() {
  const out = $('out');
  out.classList.toggle('more', out.scrollHeight - out.clientHeight > 6);
}

async function lookup(text) {
  if (!text.trim()) return;
  lastText = text;
  renderLoading(text);
  const res = await chrome.runtime.sendMessage({ type: 'lx-lookup', text });
  lastResult = res;
  render(res, text);
  loadRecent();
}

$('go').addEventListener('click', () => lookup($('input').value));
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    lookup($('input').value);
  }
});

$('immersive').addEventListener('click', async () => {
  const tab = await activeTab();
  if (!tab) return;
  try {
    await sendTab(tab.id, { type: 'lx-immersive-toggle' });
    $('stat').textContent = '已向当前页面发送翻译指令';
    setTimeout(() => window.close(), 700);
  } catch (e) {
    $('stat').textContent = pageError(e);
    paintPageBar({ state: 'blocked' });
  }
});

$('stopImm').addEventListener('click', async () => {
  const tab = await activeTab();
  if (!tab) return;
  try {
    await sendTab(tab.id, { type: 'lx-immersive-stop' });
    $('stat').textContent = '已停止并还原原文';
    setTimeout(() => { paintPageBar({ state: 'idle', tabId: tab.id }); }, 400);
  } catch (e) {
    $('stat').textContent = pageError(e);
  }
});

/* 补翻：上次因为限流没翻成功的段落再打一遍 */
$('refill').addEventListener('click', async () => {
  const tab = await activeTab();
  if (!tab) return;
  try {
    const before = await sendTab(tab.id, { type: 'lx-immersive-ping' });
    if (!before || !before.immersive) {
      $('stat').textContent = '这个页面还没开始整页翻译';
      setTimeout(() => { $('stat').textContent = ''; }, 2000);
      return;
    }
    if (!before.failed && !before.pending) {
      $('stat').textContent = `已全部翻完（${before.done} 段），没有遗漏`;
      setTimeout(() => { $('stat').textContent = ''; }, 2200);
      return;
    }
    $('stat').textContent = `补翻中…（${before.failed} 段待补）`;
    const r = await sendTab(tab.id, { type: 'lx-immersive-retry' });
    $('stat').textContent = r && r.retried
      ? `补翻 ${r.retried} 段，当前共 ${r.done} 段`
      : '没有需要补的段落';
    paintPageBar(await probePage());
  } catch (e) {
    $('stat').textContent = pageError(e);
  }
});

$('copyOut').addEventListener('click', async () => {
  if (!lastResult || !lastResult.ok) return;
  const text = lastResult.translation || (lastResult.defs && lastResult.defs[0]) || '';
  await navigator.clipboard.writeText(text);
  $('stat').textContent = '已复制';
  setTimeout(() => { $('stat').textContent = ''; }, 1200);
});

$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('openWords').addEventListener('click', () => chrome.runtime.openOptionsPage());

/* PDF：当前页是 PDF 就直接在可划词阅读器里打开，否则开空白阅读器等拖入 */
$('openPdf').addEventListener('click', async () => {
  const tab = await activeTab();
  const url = (tab && tab.url) || '';
  const isPdf = /\.pdf($|[?#])/i.test(url) || /^file:.*\.pdf/i.test(url);
  const base = chrome.runtime.getURL('pdfviewer.html');
  chrome.tabs.create({ url: isPdf ? `${base}?file=${encodeURIComponent(url)}` : base });
  window.close();
});

function paintRecent(list) {
  if (!list.length) {
    $('recentBox').style.display = 'none';
    return;
  }
  $('recentBox').style.display = 'block';
  $('recent').innerHTML = list.map((r) => {
    const t = String(r.text || '');
    return `<span class="tag" data-t="${esc(t)}" title="${esc(t)}">${esc(t.length > 24 ? t.slice(0, 24) + '…' : t)}</span>`;
  }).join('');
  $('recent').querySelectorAll('.tag').forEach((el) => {
    el.addEventListener('click', () => {
      $('input').value = el.dataset.t;
      lookup(el.dataset.t);
    });
  });
}

async function loadRecent() {
  const { 'lx::recent': recent } = await chrome.storage.local.get('lx::recent');
  paintRecent((Array.isArray(recent) ? recent : []).slice(0, 8));
}

$('clearRecent').addEventListener('click', async () => {
  await chrome.storage.local.remove('lx::recent');
  paintRecent([]);
});

(async () => {
  const { 'lx::words': words } = await chrome.storage.local.get('lx::words');
  const n = Array.isArray(words) ? words.length : 0;
  const badge = $('wbBadge');
  badge.textContent = String(n);
  badge.classList.toggle('hide', !n);
  loadRecent();
  paintPageBar(await probePage());
})();