/* LingoPick background 功能测试：真实网络 + 真实解析逻辑 */
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', 'background.js');
const code = fs.readFileSync(SRC, 'utf8');

const store = {};
const handlers = [];

const chrome = {
  storage: {
    local: {
      get: async (k) => {
        if (k == null) return { ...store };
        const keys = Array.isArray(k) ? k : [k];
        const out = {};
        for (const key of keys) if (key in store) out[key] = store[key];
        return out;
      },
      set: async (o) => { Object.assign(store, o); },
      remove: async (k) => { (Array.isArray(k) ? k : [k]).forEach((x) => delete store[x]); }
    }
  },
  runtime: {
    onMessage: { addListener: (fn) => handlers.push(fn) },
    onInstalled: { addListener: () => {} }
  },
  contextMenus: {
    removeAll: (cb) => cb && cb(),
    create: () => {},
    onClicked: { addListener: () => {} }
  },
  commands: { onCommand: { addListener: () => {} } },
  tabs: { query: async () => [], sendMessage: async () => {} }
};

new Function('chrome', code)(chrome);
const onMsg = handlers[0];

const ask = (msg) => new Promise((resolve) => onMsg(msg, {}, resolve));

const results = [];
const check = (name, cond, extra = '') =>
  results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -> ' + String(extra).slice(0, 200)}`);

/* 依赖真实网络的用例：Node 不走系统代理时直连会被墙/超时，
 * 那种情况下标 SKIP 而不是 FAIL，免得环境问题冒充代码回归。 */
let NET_OK = true;
const checkNet = (name, cond, extra = '') => {
  if (!NET_OK) return results.push(`SKIP  ${name}  (网络不可达)`);
  return check(name, cond, extra);
};

async function probeNet() {
  try {
    const r = await fetch(
      'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=zh-CN&q=probe',
      { signal: AbortSignal.timeout(5000) }
    );
    NET_OK = r.ok || r.status === 429;   // 429 也算通（说明能连上，只是被限流）
  } catch {
    NET_OK = false;
  }
  if (!NET_OK) console.log('  网络探测失败：真实请求用例将标记 SKIP\n');
}

(async () => {
  await probeNet();
  // 1. 单词查询
  let t0 = Date.now();
  const r1 = await ask({ type: 'lx-lookup', text: 'hello' });
  const ms1 = Date.now() - t0;
  checkNet('单词 hello 查询成功', r1 && r1.ok, JSON.stringify(r1).slice(0, 200));
  checkNet('释义非空', r1 && r1.defs && r1.defs.length > 0, r1 && r1.defs);
  checkNet('音标解析', r1 && r1.phonetic && (r1.phonetic.us || r1.phonetic.uk), r1 && r1.phonetic);
  checkNet('类型判定为 word', r1 && r1.type === 'word', r1 && r1.type);
  checkNet('来源含 youdao', r1 && r1.sources && r1.sources.includes('youdao'), r1 && r1.sources);
  checkNet('例句解析', r1 && r1.sents && r1.sents.length > 0, r1 && r1.sents && r1.sents.length);
  console.log(`  ↳ hello 耗时 ${ms1}ms，来源 ${r1 && r1.sources}`);

  // 2. 缓存命中
  t0 = Date.now();
  const r2 = await ask({ type: 'lx-lookup', text: 'hello' });
  const ms2 = Date.now() - t0;
  checkNet('二次查询命中缓存', r2 && r2.cached === true, r2 && r2.cached);
  checkNet('缓存更快', ms2 < Math.max(120, ms1 / 2), `${ms2}ms vs ${ms1}ms`);
  console.log(`  ↳ 缓存耗时 ${ms2}ms`);

  // 3. 长句翻译（自动降级）
  t0 = Date.now();
  const r3 = await ask({ type: 'lx-lookup', text: 'The quick brown fox jumps over the lazy dog. This sentence is used to test the translation pipeline.' });
  const ms3 = Date.now() - t0;
  checkNet('长句判定为 sentence', r3 && r3.type === 'sentence', r3 && r3.type);
  checkNet('长句有译文', r3 && r3.translation && r3.translation.length > 3, r3 && r3.translation);
  checkNet('长句译文含中文', r3 && /[\u4e00-\u9fff]/.test(r3.translation || ''), r3 && r3.translation);
  checkNet('降级后仍返回来源', r3 && r3.sources && r3.sources.length > 0, r3 && r3.sources);
  console.log(`  ↳ 长句耗时 ${ms3}ms → ${r3 && r3.translation} (${r3 && r3.sources})`);

  // 4. 中文词条
  const r4 = await ask({ type: 'lx-lookup', text: '深度学习' });
  checkNet('中文词条有结果', r4 && r4.ok, JSON.stringify(r4).slice(0, 160));
  checkNet('中文词条有释义或译文', r4 && ((r4.defs && r4.defs.length) || r4.translation), r4 && (r4.defs || r4.translation));

  // 5. 短语作为词查（应走词典）
  const r5 = await ask({ type: 'lx-lookup', text: 'give up' });
  checkNet('短语 give up 有释义', r5 && r5.ok && r5.defs && r5.defs.length > 0, JSON.stringify(r5).slice(0, 160));

  // 6. 批量翻译（沉浸式引擎用）
  t0 = Date.now();
  const r6 = await ask({ type: 'lx-translate', texts: ['Hello world', 'Good morning, my friend.', 'This is a test.'] });
  const ms6 = Date.now() - t0;
  checkNet('批量接口成功', r6 && r6.ok, JSON.stringify(r6).slice(0, 160));
  checkNet('批量返回 3 条', r6 && r6.translations && r6.translations.length === 3, r6 && r6.translations);
  checkNet('批量结果均非空', r6 && r6.translations.every((x) => x && x.trim()), r6 && JSON.stringify(r6.translations));
  console.log(`  ↳ 批量 3 段耗时 ${ms6}ms → ${r6 && JSON.stringify(r6.translations)}`);

  // 7. 超长文本分块
  const long = 'Sentence number one is here. '.repeat(40).trim();
  const r7 = await ask({ type: 'lx-translate', texts: [long] });
  checkNet('超长文本分块翻译', r7 && r7.ok && r7.translations[0] && r7.translations[0].length > 10, r7 && String(r7.translations[0]).slice(0, 80));

  // 8. 空输入
  const r8 = await ask({ type: 'lx-lookup', text: '   ' });
  check('空输入安全返回', r8 && r8.ok === false, JSON.stringify(r8));

  // 9. 生词本增删
  await ask({ type: 'lx-word-add', item: { w: 'hello', t: 'int. 你好', ts: Date.now() } });
  const has1 = await ask({ type: 'lx-word-has', w: 'hello' });
  check('生词本已收藏', has1 && has1.has === true, JSON.stringify(has1));
  await ask({ type: 'lx-word-del', w: 'hello' });
  const has2 = await ask({ type: 'lx-word-has', w: 'hello' });
  check('生词本可删除', has2 && has2.has === false, JSON.stringify(has2));

  // 10. 缓存清理
  const r10 = await ask({ type: 'lx-clear-cache' });
  check('清缓存接口', r10 && r10.ok && r10.removed > 0, JSON.stringify(r10));

  /* ---------- 11. Notion 同步（mock 网络） ---------- */
  const realFetch = global.fetch;
  const calls = [];
  const jsonRes = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
  let dbProps = {
    Name: { type: 'title' },
    '来源': { type: 'rich_text' },
    '链接': { type: 'url' }
  };
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const method = opts.method || 'GET';
    calls.push({ url: u, method, body: opts.body });
    if (u.includes('api.notion.com/v1/databases/')) {
      if (method === 'GET') return jsonRes({ object: 'database', title: [{ plain_text: '测试库' }], properties: dbProps });
      const patch = (JSON.parse(opts.body || '{}').properties) || {};
      Object.keys(patch).forEach((k) => {
        const v = patch[k] || {};
        if (v.name) { dbProps[v.name] = dbProps[k]; delete dbProps[k]; }
        else { const t = Object.keys(v)[0]; dbProps[k] = { type: t || 'rich_text' }; }
      });
      return jsonRes({ object: 'database', title: [{ plain_text: '测试库' }], properties: dbProps });
    }
    if (u.includes('/v1/pages')) return jsonRes({ object: 'page', id: 'page-' + Math.random().toString(36).slice(2) });
    throw new Error('unexpected url ' + u);
  };

  await chrome.storage.local.set({
    'lx::cfg': { syncTarget: 'notion', notion: { token: 'ntn_x', dbId: 'db123', auto: false } }
  });

  const t1 = await ask({ type: 'lx-notion-test' });
  check('Notion 测试连接成功', t1 && t1.ok === true, JSON.stringify(t1).slice(0, 160));
  check('缺的列被自动补上', t1 && t1.added && t1.added.includes('释义') && t1.added.includes('时间'), t1 && t1.added);
  check('标题列改名为「单词」', t1 && t1.renamed === true, t1 && t1.renamed);
  const patchCall = calls.find((c) => c.method === 'PATCH');
  check('补列走 PATCH /databases/{id}', patchCall && /\/v1\/databases\/db123$/.test(patchCall.url), patchCall && patchCall.url);

  await chrome.storage.local.set({
    'lx::words': [
      { w: 'apple', t: 'n. 苹果', ctx: 'Test', url: 'https://a.com', ts: 1700000000000, synced: false },
      { w: 'pear', t: 'n. 梨', ctx: 'Test', url: 'https://a.com', ts: Date.now(), synced: true }
    ]
  });
  calls.length = 0;
  const t3 = await ask({ type: 'lx-notion-sync' });
  check('同步只推未同步的词', t3 && t3.ok && t3.total === 1 && t3.synced === 1, JSON.stringify(t3));
  const pageCalls = calls.filter((c) => /\/v1\/pages$/.test(c.url));
  check('逐条 POST /v1/pages', pageCalls.length === 1, pageCalls.length);
  const props = pageCalls[0] && JSON.parse(pageCalls[0].body).properties;
  check('字段映射齐全（单词/释义/来源/链接/时间）',
    props && ['单词', '释义', '来源', '链接', '时间'].every((k) => k in props), props && Object.keys(props));
  check('标题是 title、链接是 url、时间是 date',
    props && props['单词'].title && props['链接'].url && props['时间'].date, JSON.stringify(props).slice(0, 200));
  const after = (await chrome.storage.local.get('lx::words'))['lx::words'];
  check('同步后标记 synced', after.find((w) => w.w === 'apple').synced === true, JSON.stringify(after.map((w) => w.synced)));

  // 收藏即同步
  await chrome.storage.local.set({
    'lx::cfg': { syncTarget: 'notion', notion: { token: 'ntn_x', dbId: 'db123', auto: true } },
    'lx::words': []
  });
  calls.length = 0;
  const addR = await ask({ type: 'lx-word-add', item: { w: 'banana', t: 'n. 香蕉', ts: Date.now() } });
  check('开启自动同步后收藏即推送', addR && addR.synced === true, JSON.stringify(addR));
  check('自动同步发出了 POST /v1/pages', calls.some((c) => /\/v1\/pages$/.test(c.url)));

  global.fetch = realFetch;

  /* ---------- 12. 限流自愈（整页翻译不因一次 429 崩掉后半页） ---------- */
  const realFetch2 = global.fetch;
  let hits = { gtx: 0, alt: 0, mm: 0 };
  let blockAll = false;
  let gtxFail = 1;
  global.fetch = async (url) => {
    const u = String(url);
    const ok = (text) => ({ ok: true, status: 200, text: async () => text });
    const rate = () => ({ ok: false, status: 429, text: async () => 'rate limited' });
    if (u.includes('translate.googleapis.com')) {
      hits.gtx++;
      if (blockAll || gtxFail > 0) { gtxFail--; return rate(); }
      return ok(JSON.stringify({ sentences: [{ trans: '主端点译文' }] }));
    }
    if (u.includes('clients5.google.com')) {
      hits.alt++;
      if (blockAll) return rate();
      return ok(JSON.stringify([['备用端点译文']]));
    }
    if (u.includes('mymemory')) {
      hits.mm++;
      return ok(JSON.stringify({ responseData: { translatedText: 'MyMemory 译文' } }));
    }
    throw new Error('unexpected ' + u);
  };

  await chrome.storage.local.remove('lx::fail');
  await chrome.storage.local.set({ 'lx::words': [] });

  const q1 = await ask({ type: 'lx-translate', texts: ['Rate limiting should not kill the second half of a page.'], to: 'zh-CN' });
  check('主端点 429 时自动换备用端点', q1 && q1.ok && (q1.translations || [])[0] === '备用端点译文',
    JSON.stringify(q1).slice(0, 200));
  check('换端点不算该源失败（没写冷却）', !(await chrome.storage.local.get('lx::fail'))['lx::fail']?.google,
    JSON.stringify((await chrome.storage.local.get('lx::fail'))['lx::fail']));

  hits = { gtx: 0, alt: 0, mm: 0 };
  blockAll = true;
  gtxFail = 0;
  const q2 = await ask({ type: 'lx-translate', texts: ['Everything is rate limited right now.'], to: 'zh-CN' });
  check('两个 Google 端点都限流时落到 MyMemory', q2 && q2.ok && (q2.translations || [])[0] === 'MyMemory 译文',
    JSON.stringify(q2).slice(0, 200));
  check('确实试过备用端点', hits.alt >= 1, hits);
  const failMap = (await chrome.storage.local.get('lx::fail'))['lx::fail'] || {};
  const left = failMap.google ? failMap.google - Date.now() : -1;
  check('Google 冷却很短（≤5 秒，不是 90 秒）', left > 0 && left <= 5000, left);

  // 冷却期内不浪费时间再打 Google，直接用能用的源
  hits = { gtx: 0, alt: 0, mm: 0 };
  const q3 = await ask({ type: 'lx-translate', texts: ['Second paragraph while cooling down.'], to: 'zh-CN' });
  check('冷却期内跳过 Google 直接成功', q3 && q3.ok && hits.gtx === 0 && (q3.translations || [])[0] === 'MyMemory 译文',
    JSON.stringify({ hits, out: (q3.translations || [])[0] }));

  // 冷却一过，Google 立刻回到首选
  blockAll = false;
  gtxFail = 0;
  await chrome.storage.local.set({ 'lx::fail': { google: Date.now() - 1 } });
  hits = { gtx: 0, alt: 0, mm: 0 };
  const q4 = await ask({ type: 'lx-translate', texts: ['After cooldown it should use Google again.'], to: 'zh-CN' });
  check('冷却结束后 Google 恢复首选', q4 && q4.ok && hits.gtx >= 1 && (q4.translations || [])[0] === '主端点译文',
    JSON.stringify({ hits, out: (q4.translations || [])[0] }));

  // 批量里单条失败不影响其它条
  global.fetch = async (url) => {
    const u = String(url);
    const ok = (text) => ({ ok: true, status: 200, text: async () => text });
    if (/translate\.googleapis|clients5\.google|mymemory/.test(u)) {
      if (/BadParagraph/i.test(decodeURIComponent(u))) return { ok: false, status: 429, text: async () => 'x' };
      return ok(JSON.stringify({ sentences: [{ trans: '好段落译文' }] }));
    }
    throw new Error('unexpected ' + u);
  };
  await chrome.storage.local.set({ 'lx::fail': {} });
  const q5 = await ask({ type: 'lx-translate', texts: ['GoodParagraph one', 'BadParagraph two', 'GoodParagraph three'], to: 'zh-CN' });
  check('批量里坏条目不影响好条目', q5 && q5.ok && q5.translations[0] && !q5.translations[1] && q5.translations[2],
    JSON.stringify(q5).slice(0, 240));

  global.fetch = realFetch2;

  console.log('\n' + results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
