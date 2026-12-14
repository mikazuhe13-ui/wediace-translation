/* LingoPick content 脚本 DOM 行为测试（jsdom） */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SRC = path.resolve(__dirname, '..', 'content.js');
const code = fs.readFileSync(SRC, 'utf8');
const PANEL_SRC = path.resolve(__dirname, '..', 'panel.js');
const panelCode = fs.readFileSync(PANEL_SRC, 'utf8');

const HTML = `<!DOCTYPE html><html><body>
<nav><a href="#">Home</a><a href="#">About the project</a></nav>
<h1>Hello World</h1>
<p id="p1">The quick brown fox jumps over the lazy dog.</p>
<p id="p2">这是一段中文，不应该被翻译成中文。</p>
<div class="comment"><p>Nice post, thanks for sharing this with us.</p></div>
<ul><li id="li1">First item in the list.</li><li>Second item in the list.</li></ul>
<table><tr><td id="td1">Cell content here.</td></tr></table>
</body></html>`;

const fakeResult = {
  ok: true,
  query: 'hello',
  to: 'zh-CN',
  type: 'word',
  phonetic: { us: 'həˈloʊ', uk: 'həˈləʊ' },
  defs: ['int. 喂，你好', 'n. 招呼，问候'],
  sents: [{ en: "'Oh, hello,' he said.", zh: '“嗨，你好。”他说。', from: '牛津词典' }],
  web: [{ key: 'hello', lines: ['你好'] }],
  translation: '',
  sources: ['youdao'],
  exam: ['CET4', '考研']
};

function makeEnv(immersiveMode = 'append', immersiveSidebar = false) {
  const dom = new JSDOM(HTML, { url: 'https://example.com/a', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;

  // jsdom 没有 innerText / 真实布局，补上
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent; },
    configurable: true
  });
  window.Element.prototype.getBoundingClientRect = function () {
    return { left: 20, top: 40, right: 320, bottom: 60, width: 300, height: 20, x: 20, y: 40 };
  };

  const sent = [];
  const chrome = {
    storage: { onChanged: { addListener: () => {} } },
    runtime: {
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.type === 'lx-cfg') return { to: 'zh-CN', selectionEnabled: true, autoSpeak: false, immersiveMode, immersiveSidebar };
        if (msg.type === 'lx-lookup') return fakeResult;
        if (msg.type === 'lx-translate') return { ok: true, translations: (msg.texts || []).map((t) => '【译】' + t.slice(0, 20)) };
        if (msg.type === 'lx-word-has') return { ok: true, has: false };
        if (msg.type === 'lx-word-add') return { ok: true };
        return { ok: true };
      },
      onMessage: { addListener: (fn) => { window.__h = fn; } }
    }
  };
  window.chrome = chrome;
  window.eval(panelCode);
  window.eval(code);
  return { window, sent, getHandler: () => window.__h };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -> ' + String(extra).slice(0, 200)}`);

function fakeSelection(window, text) {
  window.getSelection = () => ({
    isCollapsed: false,
    toString: () => text,
    removeAllRanges: () => {},
    getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 30, top: 100, right: 200, bottom: 120, width: 170, height: 20 }) })
  });
}

(async () => {
  /* ---------- 1. 划词面板 ---------- */
  const env = makeEnv('append');
  const { window } = env;
  await sleep(60);
  fakeSelection(window, 'hello');

  const handler = env.getHandler();
  check('content 注册了消息监听', typeof handler === 'function');

  await new Promise((res) => handler({ type: 'lx-translate-selection' }, {}, res));
  await sleep(120);

  const host = window.document.querySelector('[data-lx-ui]');
  check('挂载 Shadow UI 宿主', !!host, host && host.tagName);
  const sr = host && host.shadowRoot;
  const panel = sr && sr.querySelector('.panel');
  check('面板显示', !!panel && panel.classList.contains('show'), panel && panel.className);
  check('面板含查询词', panel && panel.textContent.includes('hello'), panel && panel.textContent.slice(0, 60));
  check('面板含释义', panel && panel.textContent.includes('喂，你好'));
  check('面板含音标', panel && panel.textContent.includes('həˈloʊ'));
  check('面板含例句', panel && panel.textContent.includes('他说'));
  check('面板含考试标签', panel && panel.textContent.includes('CET4'));
  check('面板含来源', panel && panel.textContent.includes('有道词典'));

  /* ---------- 2. 沉浸式：追加模式 ---------- */
  await new Promise((res) => handler({ type: 'lx-immersive-toggle' }, {}, res));
  await sleep(700);

  const trs = window.document.querySelectorAll('.lx-tr');
  check('生成了译文节点', trs.length >= 4, `count=${trs.length}`);
  check('译文内容正确', trs[0] && trs[0].textContent.startsWith('【译】'), trs[0] && trs[0].textContent);
  check('原文未被替换（append）', window.document.querySelectorAll('.lx-orig-hidden').length === 0);
  check('中文段落被跳过', !Array.from(trs).some((t) => t.textContent.includes('这是一段中文')));

  const tdTr = window.document.querySelector('#td1 .lx-tr');
  check('表格单元格译文插入内部', !!tdTr, tdTr && tdTr.parentElement.id);
  const liTr = window.document.querySelector('#li1 .lx-tr');
  check('列表项译文插入内部', !!liTr, liTr && liTr.parentElement.id);
  check('导航区被跳过', !window.document.querySelector('nav.lx-tr'));
  check('评论区被跳过', !Array.from(trs).some((t) => t.textContent.includes('Nice post')));
  check('译文沿用原标题标签', !!window.document.querySelector('h1.lx-tr'), window.document.querySelector('h1.lx-tr') ? 'h1.lx-tr' : 'none');

  const imRoot = window.document.querySelector('[data-lx-ui]').shadowRoot;
  const onlyBtn = imRoot && imRoot.querySelector('[data-a="only"]');
  check('提供「仅看译文」按钮', !!onlyBtn);
  if (onlyBtn) {
    onlyBtn.click();
    await sleep(20);
    check('仅译文模式生效', window.document.body.classList.contains('lx-only-tr'));
    onlyBtn.click();
    await sleep(20);
    check('可切回双语对照', !window.document.body.classList.contains('lx-only-tr'));
  }

  /* ---------- 3. 状态条「恢复原文」 ---------- */
  const restoreBtn = imRoot && imRoot.querySelector('[data-a="restore"]');
  check('翻完后状态条提供「恢复原文」', !!restoreBtn, imRoot && imRoot.querySelector('.toast').textContent);
  check('翻完后不再显示「停止」', !(imRoot && imRoot.querySelector('[data-a="stop"]')));
  if (restoreBtn) {
    restoreBtn.click();
    await sleep(60);
    check('点「恢复原文」清空译文', window.document.querySelectorAll('.lx-tr').length === 0);
    check('点「恢复原文」后原文复原',
      window.document.querySelectorAll('.lx-orig-hidden, .lx-orig-inline').length === 0);
    check('点「恢复原文」后状态条提示已恢复',
      /已恢复原文/.test(imRoot.querySelector('.toast').textContent),
      imRoot.querySelector('.toast').textContent);
  }

  /* ---------- 3b. 停止并恢复 ---------- */
  await new Promise((res) => handler({ type: 'lx-immersive-toggle' }, {}, res));
  await sleep(700);
  await new Promise((res) => handler({ type: 'lx-immersive-stop' }, {}, res));
  await sleep(80);
  check('停止后译文清空', window.document.querySelectorAll('.lx-tr').length === 0);
  check('停止后原文复原', window.document.querySelectorAll('.lx-orig-hidden').length === 0);

  /* ---------- 4. 侧栏开关 ---------- */
  const envSide = makeEnv('append', true);
  await sleep(60);
  await new Promise((res) => envSide.getHandler()({ type: 'lx-immersive-toggle' }, {}, res));
  await sleep(700);
  check('开启后侧栏导航也翻译', !!envSide.window.document.querySelector('nav.lx-tr'));

  /* ---------- 5. 替换模式 ---------- */
  const env2 = makeEnv('replace');
  await sleep(60);
  await new Promise((res) => env2.getHandler()({ type: 'lx-immersive-toggle' }, {}, res));
  await sleep(700);
  const hidden = env2.window.document.querySelectorAll('.lx-orig-hidden, .lx-orig-inline');
  check('替换模式隐藏原文', hidden.length >= 4, `count=${hidden.length}`);
  check('替换模式译文替换样式', env2.window.document.querySelectorAll('.lx-tr.lx-replace').length >= 4);
  const liTr2 = env2.window.document.querySelector('#li1 .lx-tr');
  check('替换模式下列表译文仍可见', !!liTr2 && !liTr2.closest('.lx-orig-inline'));

  /* ---------- 5. 再次点击应恢复 ---------- */
  await new Promise((res) => env2.getHandler()({ type: 'lx-immersive-toggle' }, {}, res));
  await sleep(120);
  check('再次切换恢复原文', env2.window.document.querySelectorAll('.lx-tr').length === 0 &&
    env2.window.document.querySelectorAll('.lx-orig-hidden').length === 0 &&
    env2.window.document.querySelectorAll('.lx-orig-inline').length === 0);

  /* ---------- 6. 无选区时不崩 ---------- */
  window.getSelection = () => ({ isCollapsed: true, toString: () => '', getRangeAt: () => { throw new Error('x'); } });
  const r = await new Promise((res) => env.getHandler()({ type: 'lx-translate-selection' }, {}, res));
  check('无选区安全返回', r && r.ok === false, JSON.stringify(r));

  /* ---------- 7. 双击取词 ---------- */
  const env3 = makeEnv('append');
  await sleep(40);
  const w3 = env3.window;
  fakeSelection(w3, 'hello');
  env3.sent.length = 0;
  const p = w3.document.getElementById('p1');
  p.dispatchEvent(new w3.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  await sleep(200);
  const looks = env3.sent.filter((m) => m.type === 'lx-lookup');
  check('双击触发查询', looks.length === 1, JSON.stringify(looks.map((m) => m.type)));
  check('双击查询的是选中词', looks[0] && looks[0].text === 'hello', looks[0] && looks[0].text);
  const sr3 = w3.document.querySelector('[data-lx-ui]').shadowRoot;
  check('双击后面板打开', sr3.querySelector('.panel') && sr3.querySelector('.panel').classList.contains('show'));

  /* ---------- 8. 选区带标点：查询前要洗干净 ---------- */
  const env4 = makeEnv('append');
  await sleep(40);
  const w4 = env4.window;
  w4.getSelection = () => ({
    isCollapsed: false,
    toString: () => '  “Serendipity,”  ',
    getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 10, top: 10, right: 90, bottom: 30, width: 80, height: 20 }) })
  });
  env4.sent.length = 0;
  await new Promise((res) => env4.getHandler()({ type: 'lx-translate-selection' }, {}, res));
  await sleep(120);
  const l4 = env4.sent.filter((m) => m.type === 'lx-lookup');
  check('选区首尾标点被清掉', l4[0] && l4[0].text === 'Serendipity', l4[0] && l4[0].text);

  console.log(results.join('\n'));
  const failed = results.filter((x) => x.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
