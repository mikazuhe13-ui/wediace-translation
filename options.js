/* Wediace — options（设置 + 生词本 + Notion 同步） */

const $ = (id) => document.getElementById(id);
try {
  const el = $('verHint');
  if (el) el.textContent = 'v' + chrome.runtime.getManifest().version;
} catch (e) { /* 忽略 */ }
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DEFAULT_CFG = {
  to: 'zh-CN',
  selectionEnabled: true,
  autoSpeak: true,
  dblclick: true,
  immersiveMode: 'append',
  immersiveSidebar: true,
  enableGoogle: true,
  enableYoudao: true,
  enableDictApi: true,
  syncTarget: 'notion',
  notion: { token: '', dbId: '', auto: false }
};

let cfg = JSON.parse(JSON.stringify(DEFAULT_CFG));
let words = [];

function toast(msg, ms = 2000) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), ms);
}

function syncStatus(msg, kind) {
  const el = $('syncStatus');
  el.textContent = msg;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

/* Notion 连接状态徽标：只在本次会话里记，不写进配置 */
function setConn(kind, text) {
  const el = $('connBadge');
  if (!el) return;
  el.className = 'conn' + (kind ? ' ' + kind : '');
  el.textContent = text;
}

/* 缓存条数：让「清除」这个按钮能看出有没有东西可清 */
async function paintCacheCount() {
  const btn = $('clearCache');
  if (!btn) return;
  const all = await chrome.storage.local.get(null);
  const n = Object.keys(all).filter((k) => k.startsWith('lx::c::')).length;
  btn.textContent = n ? `清除（${n} 条）` : '清除';
  btn.disabled = !n;
}

async function saveCfg() {
  await chrome.storage.local.set({ 'lx::cfg': cfg });
}

/* ---------------- 基本设置 ---------------- */
function bindCfg() {
  $('to').value = cfg.to;
  $('selectionEnabled').checked = !!cfg.selectionEnabled;
  $('dblclick').checked = !!cfg.dblclick;
  $('autoSpeak').checked = !!cfg.autoSpeak;
  $('immersiveMode').value = cfg.immersiveMode;
  $('immersiveSidebar').checked = cfg.immersiveSidebar !== false;
  $('enableYoudao').checked = !!cfg.enableYoudao;
  $('enableDictApi').checked = !!cfg.enableDictApi;
  $('enableGoogle').checked = !!cfg.enableGoogle;

  $('to').addEventListener('change', (e) => { cfg.to = e.target.value; saveCfg(); });
  $('selectionEnabled').addEventListener('change', (e) => { cfg.selectionEnabled = e.target.checked; saveCfg(); });
  $('dblclick').addEventListener('change', (e) => { cfg.dblclick = e.target.checked; saveCfg(); });
  $('autoSpeak').addEventListener('change', (e) => { cfg.autoSpeak = e.target.checked; saveCfg(); });
  $('immersiveMode').addEventListener('change', (e) => { cfg.immersiveMode = e.target.value; saveCfg(); });
  $('immersiveSidebar').addEventListener('change', (e) => { cfg.immersiveSidebar = e.target.checked; saveCfg(); });
  $('enableYoudao').addEventListener('change', (e) => {
    cfg.enableYoudao = e.target.checked; saveCfg(); chrome.storage.local.remove('lx::fail');
  });
  $('enableDictApi').addEventListener('change', (e) => {
    cfg.enableDictApi = e.target.checked; saveCfg(); chrome.storage.local.remove('lx::fail');
  });
  $('enableGoogle').addEventListener('change', (e) => {
    cfg.enableGoogle = e.target.checked; saveCfg(); chrome.storage.local.remove('lx::fail');
  });
}

/* ---------------- 同步（Notion） ---------------- */
function bindSync() {
  const n = cfg.notion;

  $('nsToken').value = n.token || '';
  $('nsDb').value = n.dbId || '';
  $('nsAuto').checked = !!n.auto;
  const writeNs = () => {
    let id = $('nsDb').value.trim();
    // 允许直接粘整条链接：取第一段 32 位 id
    const m = id.match(/[0-9a-fA-F]{32}/);
    if (m && /notion\./i.test(id)) {
      id = m[0];
      $('nsDb').value = id;
    }
    cfg.notion = { token: $('nsToken').value.trim(), dbId: id, auto: $('nsAuto').checked };
    saveCfg();
  };
  ['nsToken', 'nsDb'].forEach((id) => $(id).addEventListener('change', writeNs));
  $('nsAuto').addEventListener('change', writeNs);

  /* --- 目标切换 --- */
  function applyTarget() {
    const t = cfg.syncTarget === 'off' ? 'off' : 'notion';
    $('syncTarget').value = t;
    $('nsBox').style.display = t === 'notion' ? '' : 'none';
    $('syncTest').disabled = t === 'off';
    $('syncPush').disabled = t === 'off';
    $('syncAll').disabled = t === 'off';
  }
  $('syncTarget').addEventListener('change', (e) => {
    cfg.syncTarget = e.target.value;
    saveCfg();
    applyTarget();
    syncStatus('');
  });
  applyTarget();

  $('syncTest').addEventListener('click', async () => {
    writeNs();
    syncStatus('正在连接 Notion…');
    setConn('', '连接中…');
    const r = await chrome.runtime.sendMessage({ type: 'lx-notion-test', notion: cfg.notion });
    if (!r || !r.ok) {
      setConn('err', '未连接');
      return syncStatus('连接失败：' + ((r && r.error) || '未知错误'), 'err');
    }
    const cols = (r.cols || []).map((c) => `${c.name}(${c.type})`);
    const notes = [];
    if (r.added && r.added.length) notes.push('自动补了 ' + r.added.join(' / ') + ' 列');
    if (r.renamed) notes.push('标题列已改名为「单词」');
    const tail = notes.length ? '；' + notes.join('；') : '';
    if (r.missing && r.missing.length) {
      setConn('err', '缺属性');
      return syncStatus(`连上了「${r.title || '未命名数据库'}」，但缺属性：${r.missing.join('、')}。现有：${cols.join('、')}`, 'err');
    }
    setConn('ok', '已连接');
    syncStatus(`连接成功：「${r.title || '未命名数据库'}」，属性齐全${tail}。可以点「同步全部未同步」了`, 'ok');
  });

  $('syncPush').addEventListener('click', () => runSync(false));
  $('syncAll').addEventListener('click', () => runSync(true));

  async function runSync(all) {
    writeNs();
    syncStatus('正在同步…');
    const r = await chrome.runtime.sendMessage({ type: 'lx-notion-sync', notion: cfg.notion, all });
    if (!r || !r.ok) {
      syncStatus('同步失败：' + ((r && r.error) || '未知错误'), 'err');
      return;
    }
    if (!r.total) {
      syncStatus(r.message || '没有待同步的词', 'ok');
    } else if (r.synced < r.total) {
      syncStatus(`已写入 ${r.synced} / ${r.total} 条，其余被拒（多半是属性类型不匹配）`, 'err');
    } else {
      syncStatus(`已写入 ${r.synced} / ${r.total} 条`, 'ok');
    }
    loadWords();
  }
}

/* ---------------- 生词本 ---------------- */
function renderWords() {
  const q = $('search').value.trim().toLowerCase();
  const list = words.filter((w) => !q || (w.w + ' ' + (w.t || '')).toLowerCase().includes(q));
  if (!list.length) {
    $('tableBox').innerHTML = `<div class="empty">${words.length ? '没有匹配的词' : '还没有收藏。查词后点面板 ☆ 即可存入。'}</div>`;
    return;
  }
  $('tableBox').innerHTML = `
    <table>
      <thead><tr><th>词</th><th>释义</th><th>来源页</th><th>同步</th><th></th></tr></thead>
      <tbody>
        ${list.map((w, i) => `
          <tr>
            <td class="w">${esc(w.w)}</td>
            <td class="m">${esc(w.t || '')}</td>
            <td class="s" title="${esc(w.ctx || '')}">${esc(w.ctx || '')}</td>
            <td class="s"><span class="dot ${w.synced ? 'ok' : ''}"></span>${w.synced ? '已同步' : '未同步'}</td>
            <td><span class="del" data-i="${i}" title="删除">✕</span></td>
          </tr>`).join('')}
      </tbody>
    </table>`;

  $('tableBox').querySelectorAll('.del').forEach((el) => {
    el.addEventListener('click', async () => {
      const item = list[Number(el.dataset.i)];
      words = words.filter((w) => w.w !== item.w);
      await chrome.storage.local.set({ 'lx::words': words });
      renderWords();
      toast('已删除');
    });
  });
}

async function loadWords() {
  const { 'lx::words': w } = await chrome.storage.local.get('lx::words');
  words = Array.isArray(w) ? w : [];
  renderWords();
}

function download(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

/* ---------------- 初始化 ---------------- */
(async () => {
  const res = await chrome.storage.local.get(['lx::cfg', 'lx::words']);
  const stored = res['lx::cfg'] || {};
  cfg = {
    ...DEFAULT_CFG,
    ...stored,
    notion: { ...DEFAULT_CFG.notion, ...(stored.notion || {}) }
  };
  words = Array.isArray(res['lx::words']) ? res['lx::words'] : [];

  bindCfg();
  bindSync();
  renderWords();

  $('search').addEventListener('input', renderWords);

  $('clearCache').addEventListener('click', async () => {
    const r = await chrome.runtime.sendMessage({ type: 'lx-clear-cache' });
    toast(`已清除 ${r && r.removed ? r.removed : 0} 条缓存`);
    paintCacheCount();
  });

  paintCacheCount();

  /* 恢复默认：只动开关与目标语言，Notion 凭证与生词本保持原样 */
  $('resetCfg').addEventListener('click', async () => {
    if (!confirm('把开关和目标语言恢复默认？（Notion 凭证、生词本不受影响）')) return;
    cfg = { ...JSON.parse(JSON.stringify(DEFAULT_CFG)), notion: cfg.notion, syncTarget: cfg.syncTarget };
    await saveCfg();
    $('#to') && ($('to').value = cfg.to);
    $('selectionEnabled').checked = cfg.selectionEnabled;
    $('dblclick').checked = cfg.dblclick;
    $('autoSpeak').checked = cfg.autoSpeak;
    $('immersiveMode').value = cfg.immersiveMode;
    $('immersiveSidebar').checked = cfg.immersiveSidebar;
    $('enableYoudao').checked = cfg.enableYoudao;
    $('enableDictApi').checked = cfg.enableDictApi;
    $('enableGoogle').checked = cfg.enableGoogle;
    toast('已恢复默认设置');
  });

  $('exportWd').addEventListener('click', () => {
    if (!words.length) return toast('生词本是空的');
    const lines = ['# Wediace 生词本', '', `> 导出时间：${new Date().toLocaleString('zh-CN')} · 共 ${words.length} 词`, ''];
    for (const w of words) {
      lines.push(`- **${w.w}** ${w.t || ''}`);
      if (w.ctx) lines.push(`  - 来源：${w.ctx} ${w.url ? `<${w.url}>` : ''}`);
    }
    download(`Wediace-生词本-${new Date().toISOString().slice(0, 10)}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
  });

  $('exportCsv').addEventListener('click', () => {
    if (!words.length) return toast('生词本是空的');
    const cell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['单词', '释义', '来源', '链接', '时间'].map(cell).join(',')];
    for (const w of words) {
      rows.push([w.w, w.t || '', w.ctx || '', w.url || '', new Date(w.ts || Date.now()).toLocaleString('zh-CN')].map(cell).join(','));
    }
    download(`Wediace-生词本-${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + rows.join('\r\n'), 'text/csv;charset=utf-8');
  });

  $('copyTsv').addEventListener('click', async () => {
    if (!words.length) return toast('生词本是空的');
    const fmt = (ts) => {
      const d = new Date(ts || Date.now());
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    };
    const rows = [['单词', '释义', '来源', '链接', '时间']];
    for (const w of words) {
      rows.push([w.w, w.t || '', (w.ctx || '').replace(/[\t\r\n]/g, ' '), w.url || '', fmt(w.ts)]);
    }
    // 制表符分隔：粘进多维表格/Excel 会自动分列
    const tsv = rows.map((r) => r.map((v) => String(v).replace(/[\t\r\n]/g, ' ')).join('\t')).join('\n');
    try {
      await navigator.clipboard.writeText(tsv);
      toast(`已复制 ${words.length} 行，去多维表格里点第一格粘上`);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = tsv;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast(`已复制 ${words.length} 行，去多维表格里点第一格粘上`);
    }
  });

  $('clearWd').addEventListener('click', async () => {
    if (!words.length) return toast('生词本是空的');
    if (!confirm('清空全部生词？不可恢复。')) return;
    words = [];
    await chrome.storage.local.set({ 'lx::words': [] });
    renderWords();
    toast('已清空');
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes['lx::words']) {
      words = changes['lx::words'].newValue || [];
      renderWords();
    }
  });
})();