/* 解析与查词链路测试：全部用固定 fixture + mock 网络，不依赖外网。
 * 覆盖 26.12.14 改动：中文词条中→英、中文释义、dictapi 只查单词、长文截断、缓存指纹 */
const fs = require('fs');
const path = require('path');

const code = fs.readFileSync(path.resolve(__dirname, '..', 'background.js'), 'utf8');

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
  contextMenus: { removeAll: (cb) => cb && cb(), create: () => {}, onClicked: { addListener: () => {} } },
  commands: { onCommand: { addListener: () => {} } },
  tabs: { query: async () => [], sendMessage: async () => {} }
};

const results = [];
const check = (name, cond, extra = '') =>
  results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -> ' + String(extra).slice(0, 240)}`);

/* ---------- fixtures ---------- */
const CN_MECHANISM = {
  ec: false,
  ce: {
    word: [{
      trs: [{
        tr: [{
          l: { pos: 'n.', i: ['', { '#text': 'mechanism' }], '#tran': '机械装置，机件；途径，方法' }
        }]
      }]
    }]
  },
  ce_new: { word: [{ trs: [{ tr: [{ l: { pos: 'n.', i: 'mechanism', '#tran': '' } }] }] }] },
  newhh: { dataList: [{ pinyin: 'jī zhì', sense: [{ cat: '名', def: ['用机器制造的', '机器的构造和工作原理'] }] }] },
  simple: { word: [{ phone: 'ji zhi' }] },
  web_trans: { 'web-translation': [{ key: '机制', trans: [{ value: '机制相关长句杂碎' }] }] }
};

const EN_HELLO = {
  ec: {
    word: [{
      usphone: 'həˈloʊ', ukphone: 'həˈləʊ',
      trs: [{ tr: [{ l: { i: ['int. 你好；喂'] } }] }],
      wfs: [{ wf: { name: '复数', value: 'hellos' } }],
      exam_type: ['CET4']
    }]
  },
  blng_sents_part: { 'sentence-pair': [{ 'sentence-eng': 'Hello there.', 'sentence-translation': '你好。' }] },
  web_trans: { 'web-translation': [] }
};

const DICTAPI_HELLO = [{
  word: 'hello', phonetics: [{ text: 'həˈləʊ' }],
  meanings: [{ partOfSpeech: 'exclamation', definitions: [{ definition: 'used as a greeting' }] }]
}];

let calls = [];
const jsonRes = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });

global.fetch = async (url) => {
  const u = String(url);
  calls.push(u);
  if (u.includes('dict.youdao.com/jsonapi')) {
    const q = decodeURIComponent((u.match(/[?&]q=([^&]*)/) || [])[1] || '');
    if (/机制/.test(q)) return jsonRes(CN_MECHANISM);
    if (/^hello$/i.test(q)) return jsonRes(EN_HELLO);
    return jsonRes({ ec: false });
  }
  if (u.includes('api.dictionaryapi.dev')) return jsonRes(DICTAPI_HELLO);
  if (u.includes('translate_a') || u.includes('mymemory')) {
    return { ok: true, status: 200, text: async () => JSON.stringify({ sentences: [{ trans: '机器翻译结果' }] }) };
  }
  return jsonRes({});
};

new Function('chrome', code)(chrome);
const onMsg = handlers[0];
const ask = (msg) => new Promise((resolve) => onMsg(msg, {}, resolve));

(async () => {
  await chrome.storage.local.set({ 'lx::cfg': { to: 'zh-CN', enableYoudao: true, enableDictApi: true, enableGoogle: true } });

  /* 1. 中文词条：中→英 + 中文释义 + 拼音 */
  calls = [];
  const cn = await ask({ type: 'lx-lookup', text: '机制' });
  check('中文词条查询成功', cn && cn.ok, JSON.stringify(cn).slice(0, 200));
  check('中文词条拿到英文对应词', cn && /mechanism/i.test(cn.translation || ''), cn && cn.translation);
  check('中文词条有拼音', cn && !!cn.pinyin, cn && cn.pinyin);
  check('中文词条有中文释义（newhh）', cn && cn.defs && cn.defs.length > 0, cn && cn.defs);
  check('中文词条不乱塞网络长句', cn && (cn.web || []).length <= 3, cn && cn.web);
  check('中文词条不查英英接口', !calls.some((u) => u.includes('dictionaryapi')), calls.join(','));

  /* 2. 中文词条：机翻目标是 en，不是 zh-CN（否则翻了个同义词） */
  check('中文词条目标语言改成 en', cn && cn.to === 'en', cn && cn.to);

  /* 3. 英文单词：释义 + 音标 + 变形 + 英英释义分区 */
  calls = [];
  const en = await ask({ type: 'lx-lookup', text: 'hello' });
  check('英文单词查询成功', en && en.ok && en.defs.length > 0, JSON.stringify(en).slice(0, 200));
  check('英文单词有音标', en && (en.phonetic.us || en.phonetic.uk), en && en.phonetic);
  check('英文单词有变形', en && en.forms && en.forms.length > 0, en && en.forms);
  check('英文单词英英释义单独成区', en && en.enDefs && en.enDefs.length > 0, en && en.enDefs);
  check('英英释义没有混进中文释义区', en && !en.defs.some((d) => /used as a greeting/.test(d)), en && en.defs);

  /* 4. 短语：不查 dictapi（慢且多半 404） */
  calls = [];
  await ask({ type: 'lx-lookup', text: 'take into account', to: 'zh-CN' });
  check('短语不请求 dictionaryapi', !calls.some((u) => u.includes('dictionaryapi')), calls.join(','));

  /* 5. 超长输入：截断到 800 字并打标记 */
  calls = [];
  const long = 'a'.repeat(900);
  const lg = await ask({ type: 'lx-lookup', text: long });
  check('超长输入被截断到 800 字', lg && lg.query.length === 800, lg && lg.query.length);
  check('超长输入带 truncated 标记', lg && lg.truncated === true, lg && lg.truncated);

  /* 6. 缓存：同文本第二次命中缓存，且命中缓存也带 truncated */
  const lg2 = await ask({ type: 'lx-lookup', text: long });
  check('缓存命中', lg2 && lg2.cached === true, lg2 && lg2.cached);
  check('缓存命中保留 truncated', lg2 && lg2.truncated === true, lg2 && lg2.truncated);

  /* 7. 关掉英英源后不该复用旧缓存（指纹变化） */
  await chrome.storage.local.set({ 'lx::cfg': { to: 'zh-CN', enableYoudao: true, enableDictApi: false, enableGoogle: true } });
  const off = await ask({ type: 'lx-lookup', text: 'hello' });
  check('关掉英英源后重新查询而非命中旧缓存', off && off.cached !== true, off && off.cached);
  check('关掉英英源后无 enDefs', off && (!off.enDefs || off.enDefs.length === 0), off && off.enDefs);

  console.log(results.join('\n'));
  const bad = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - bad} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
})();