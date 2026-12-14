/* Wediace — background service worker
 * 职责：两个词典源（有道 / dictionaryapi）+ 机器翻译降级、缓存、生词本同步 Notion
 */

const CACHE_TTL = 7 * 24 * 3600 * 1000;
const FAIL_COOLDOWN = 20 * 60 * 1000;
const CACHE_MAX = 600;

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

/* ---------------- 工具 ---------------- */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const hasCJK = (s) => /[\u3400-\u9fff]/.test(s);

const isWordish = (s) => {
  const t = s.trim();
  if (!t) return false;
  if (t.length > 40) return false;
  if (hasCJK(t)) return t.length <= 12 && !/[。，；：？！]/.test(t);
  return t.split(/\s+/).length <= 4 && /^[a-zA-Z][a-zA-Z'’.\- ]*$/.test(t);
};

/* 设置项读取保持每次都读：storage 是内存映射，单次读约 0.1ms，
   而缓存一份会带来「改了设置不立即生效」的坑，不值当 */
async function getCfg() {
  const { 'lx::cfg': cfg } = await chrome.storage.local.get('lx::cfg');
  const c = cfg || {};
  return {
    ...DEFAULT_CFG,
    ...c,
    notion: { ...DEFAULT_CFG.notion, ...(c.notion || {}) }
  };
}

async function getJSON(url, opts = {}, timeout = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit', ...opts });
    if (!res.ok) {
      // 429 / 5xx 要能被上层识别成「临时限流」，不能一律当结构性错误拉长冷却
      const err = new Error('http-' + res.status);
      err.status = res.status;
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    }
    const txt = await res.text();
    try {
      return JSON.parse(txt);
    } catch {
      const err = new Error('bad-json');
      err.status = res.status;
      err.retryable = true;
      throw err;
    }
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 失败冷却 ---------------- */
async function markFail(id, duration = FAIL_COOLDOWN) {
  const { 'lx::fail': fail } = await chrome.storage.local.get('lx::fail');
  const map = fail || {};
  map[id] = Date.now() + duration;
  await chrome.storage.local.set({ 'lx::fail': map });
}

async function inCooldown(id) {
  const { 'lx::fail': fail } = await chrome.storage.local.get('lx::fail');
  return !!(fail && fail[id] && fail[id] > Date.now());
}

async function clearFail(id) {
  const { 'lx::fail': fail } = await chrome.storage.local.get('lx::fail');
  if (!fail || !fail[id]) return;
  delete fail[id];
  await chrome.storage.local.set({ 'lx::fail': fail });
}

/* ---------------- 缓存 ---------------- */
// 内存里维护一份 key→时间戳 索引，避免每次写入都全量读一遍 storage
let cacheIdx = null;
async function cacheIndex() {
  if (cacheIdx) return cacheIdx;
  const all = await chrome.storage.local.get(null);
  cacheIdx = new Map();
  for (const k of Object.keys(all)) {
    if (k.startsWith('lx::c::')) cacheIdx.set(k, (all[k] && all[k].ts) || 0);
  }
  return cacheIdx;
}

async function cacheGet(key) {
  const k = 'lx::c::' + hash(key);
  const res = await chrome.storage.local.get(k);
  const hit = res[k];
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL) {
    chrome.storage.local.remove(k);
    if (cacheIdx) cacheIdx.delete(k);
    return null;
  }
  return hit.data;
}

async function cacheSet(key, data) {
  const idx = await cacheIndex();
  if (idx.size > CACHE_MAX) {
    const sorted = [...idx.entries()].sort((a, b) => a[1] - b[1]);
    const drop = sorted.slice(0, idx.size - CACHE_MAX + 20).map((x) => x[0]);
    chrome.storage.local.remove(drop);
    drop.forEach((k) => idx.delete(k));
  }
  const k = 'lx::c::' + hash(key);
  idx.set(k, Date.now());
  try {
    await chrome.storage.local.set({ [k]: { ts: Date.now(), data } });
  } catch { /* 存储满了就放弃这条缓存，别让查词失败 */ }
}

/* ---------------- 词典源 1：有道 ---------------- */
// 有道把行内内容写成 ["", {"#text": "mechanism", ...}] 这种混排，抽干净
function yText(i) {
  if (i == null) return '';
  if (typeof i === 'string') return i;
  if (Array.isArray(i)) return i.map(yText).join('');
  if (typeof i === 'object') return i['#text'] || i.text || '';
  return '';
}

function parseYoudao(j, query) {
  const out = {
    phonetic: {}, defs: [], forms: [], sents: [], web: [], exam: [],
    pinyin: '', enWords: [], cnDefs: []
  };
  const ec = j && j.ec && j.ec.word && j.ec.word[0];

  if (ec) {
    out.phonetic.us = ec.usphone || '';
    out.phonetic.uk = ec.ukphone || '';

    if (Array.isArray(ec.trs)) {
      for (const t of ec.trs) {
        for (const tr of t.tr || []) {
          const lines = tr && tr.l && tr.l.i;
          if (Array.isArray(lines)) out.defs.push(...lines);
        }
      }
    }
  }

  /* 中 → 英：有道把中文词条放在 ce（有道词典）、ce_new（新汉英大辞典），
     结构是 trs[].tr[].l.{ pos, i:[…{"#text":"mechanism"}…], #tran:"中文解释" }。
     以前完全没解析，中文查词只能看到「网络释义」里的杂碎句子。 */
  if (!out.defs.length && (j.ce || j.ce_new)) {
    for (const src of [j.ce, j.ce_new]) {
      const w = src && src.word && src.word[0];
      if (!w) continue;
      if (!out.pinyin && w.phone) out.pinyin = String(w.phone);
      for (const t of w.trs || []) {
        for (const tr of t.tr || []) {
          const l = tr && tr.l;
          if (!l) continue;
          const en = yText(l.i).replace(/\s+/g, ' ').trim();
          const zh = String(l['#tran'] || '').replace(/\s+/g, ' ').trim();
          if (/^[a-zA-Z]/.test(en)) {
            if (!out.enWords.includes(en.split(/[;；,，]/)[0].trim())) {
              out.enWords.push(en.split(/[;；,，]/)[0].trim());
            }
            if (zh) out.cnDefs.push((l.pos ? l.pos + ' ' : '') + en.split(/[;；,，]/)[0].trim() + ' — ' + zh.replace(/；\s*$/, ''));
          } else if (en) {
            out.cnDefs.push((l.pos ? l.pos + ' ' : '') + en);
          }
        }
      }
      if (out.enWords.length) break;   // ce 已经给了英文对应词，ce_new 只作补充
    }
  }

  /* 中文词条的中文释义（《现代汉语规范词典》），给「机制 → 用机器制造的…」这类解释 */
  if (!out.defs.length) {
    const hh = j.newhh && j.newhh.dataList && j.newhh.dataList[0];
    if (hh) {
      if (!out.pinyin && hh.pinyin) out.pinyin = String(hh.pinyin);
      for (const s of hh.sense || []) {
        const d = Array.isArray(s.def) ? s.def.join('；') : s.def;
        if (d) out.defs.push(`${s.cat || ''} ${d}`.trim());
        if (out.defs.length >= 4) break;
      }
    }
  }

  if (!out.pinyin && j.simple && j.simple.word && j.simple.word[0] && j.simple.word[0].phone) {
    out.pinyin = String(j.simple.word[0].phone);
  }
  if (!ec) {
    return out;   // 中文词条：pinyin / enWords / cnDefs 已在上面填好
  }
  if (Array.isArray(ec.wfs)) {
    out.forms = ec.wfs
      .map((x) => ({ name: x.wf && x.wf.name, value: x.wf && x.wf.value }))
      .filter((x) => x.name);
  }
  if (j.ec && Array.isArray(j.ec.exam_type)) out.exam = j.ec.exam_type;

  const pairs = j.blng_sents_part && j.blng_sents_part['sentence-pair'];
  if (Array.isArray(pairs)) {
    out.sents = pairs.slice(0, 3).map((p) => ({
      en: (p['sentence-eng'] || p.sentence || '').replace(/<[^>]+>/g, ''),
      zh: p['sentence-translation'] || '',
      from: p.source || ''
    })).filter((s) => s.en && s.zh);
  }

  const web = j.web_trans && j.web_trans['web-translation'];
  if (Array.isArray(web)) {
    out.web = web.slice(0, 4).map((w) => ({
      key: w.key,
      lines: (w.trans || []).map((t) => t.value).filter(Boolean).slice(0, 2)
    })).filter((w) => w.lines.length);
  }

  if (out.phonetic.us || out.phonetic.uk) {
    const w = encodeURIComponent(query.trim());
    out.audio = {
      us: `https://dict.youdao.com/dictvoice?audio=${w}&type=2`,
      uk: `https://dict.youdao.com/dictvoice?audio=${w}&type=1`
    };
  }
  return out;
}

async function lookupYoudao(text) {
  const j = await getJSON('https://dict.youdao.com/jsonapi?q=' + encodeURIComponent(text.trim()));
  const parsed = parseYoudao(j, text);
  if (!parsed.defs.length && !parsed.web.length && !parsed.enWords.length) return null;
  return parsed;
}

/* ---------------- 词典源 2：dictionaryapi.dev ---------------- */
async function lookupDictApi(text) {
  const word = text.trim().toLowerCase();
  if (!/^[a-z][a-z'’\- ]*$/.test(word)) return null;
  // 短语命中率低还慢（实测 look forward to 2.4s、take into account 直接 404），只查单个词
  if (/\s/.test(word)) return null;
  const arr = await getJSON('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word), {}, 3500);
  if (!Array.isArray(arr) || !arr.length) return null;

  const e = arr[0];
  const defs = [];
  const enDefs = [];
  const seen = new Set();
  const sents = [];
  for (const m of e.meanings || []) {
    for (const d of m.definitions || []) {
      const line = String(d.definition || '').trim();
      if (!line || seen.has(line)) continue;
      seen.add(line);
      if (enDefs.length < 6) {
        enDefs.push({
          pos: String(m.partOfSpeech || '').slice(0, 16),
          def: line.slice(0, 240),
          ex: d.example ? String(d.example).slice(0, 200) : ''
        });
      }
      if (defs.length < 6) defs.push(`${m.partOfSpeech}. ${line}`);
      if (d.example && sents.length < 2) sents.push({ en: d.example, zh: '', from: 'dictionaryapi' });
    }
  }
  const ph = (e.phonetics || []).find((p) => p.text) || {};
  const audio = (e.phonetics || []).find((p) => p.audio) || {};
  return {
    phonetic: { us: ph.text || '', uk: '' },
    defs,
    enDefs,
    forms: [],
    sents,
    web: [],
    exam: [],
    audio: audio.audio ? { us: audio.audio, uk: '' } : undefined
  };
}

/* ---------------- 机器翻译 ---------------- */
function splitChunks(text, limit) {
  if (text.length <= limit) return [text];
  const parts = text.match(/[^.!?。！？\n]+[.!?。！？\n]?/g) || [text];
  const out = [];
  let buf = '';
  for (const p of parts) {
    if ((buf + p).length > limit && buf) {
      out.push(buf);
      buf = '';
    }
    if (p.length > limit) {
      for (let i = 0; i < p.length; i += limit) out.push(p.slice(i, i + limit));
    } else {
      buf += p;
    }
  }
  if (buf) out.push(buf);
  return out;
}

async function mtMyMemory(text, to) {
  const src = hasCJK(text) ? (to === 'zh-CN' ? 'en' : 'zh-CN') : 'en';
  const pair = src === to ? 'en|zh-CN' : `${src}|${to}`;
  const chunks = splitChunks(text, 440);
  const out = [];
  for (const c of chunks) {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(c)}&langpair=${encodeURIComponent(pair)}`;
    const j = await getJSON(url);
    const t = j && j.responseData && j.responseData.translatedText;
    if (!t || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(t)) throw new Error('mymemory-quota');
    out.push(t);
  }
  return out.join(' ');
}

async function mtGoogle(text, to) {
  const chunks = splitChunks(text, 1200);
  const out = [];
  for (const c of chunks) {
    const j = await getJSON(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(to)}&dt=t&dj=1&q=${encodeURIComponent(c)}`,
      {}, 8000
    );
    const t = (j.sentences || []).map((s) => s.trans || '').join('');
    if (!t) throw new Error('google-empty');
    out.push(t);
  }
  return out.join(' ');
}

/* Google 的第二条免费端点：gtx 被限流时用它顶上，别整页退到 MyMemory */
async function mtGoogleAlt(text, to) {
  const chunks = splitChunks(text, 1200);
  const out = [];
  for (const c of chunks) {
    const j = await getJSON(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(to)}&q=${encodeURIComponent(c)}`,
      {}, 8000
    );
    // 返回形如 ["译文"] 或 [["译文","原文"]]
    const pick = (x) => (typeof x === 'string' ? x : Array.isArray(x) ? pick(x[0]) : '');
    let t = '';
    if (Array.isArray(j)) t = j.map((seg) => pick(seg)).join('');
    if (!t) throw new Error('google-alt-empty');
    out.push(t);
  }
  return out.join(' ');
}

/* 失败分级：限流只是暂时的，长冷却会让整页后半段全废 */
function failDuration(err) {
  const st = err && err.status;
  if (st === 429) return 2 * 1000;
  if (st >= 500) return 4 * 1000;
  if (err && /empty|bad-json/.test(err.message || '')) return 10 * 1000;
  return 20 * 1000;
}

async function translate(text, to) {
  const cfg = await getCfg();
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return { text: '', source: 'none' };
  if (hasCJK(clean) && to === 'zh-CN' && !/[a-zA-Z]{3,}/.test(clean)) {
    return { text: clean, source: 'same-lang' };
  }

  const order = [];
  if (cfg.enableGoogle && !(await inCooldown('google'))) {
    order.push(['google', mtGoogle], ['google', mtGoogleAlt]);
  }
  if (!(await inCooldown('mymemory'))) order.push(['mymemory', mtMyMemory]);

  let lastErr = null;
  for (let i = 0; i < order.length; i++) {
    const [id, fn] = order[i];
    try {
      const t = await fn(clean, to);
      if (t && t.trim()) {
        clearFail(id);
        return { text: t.trim(), source: id };
      }
    } catch (e) {
      lastErr = e;
      // 同一个源还有后续端点就继续试，都失败了才记冷却
      const more = order.slice(i + 1).some(([id2]) => id2 === id);
      if (!more) {
        // MyMemory 的失败多为「当日免费配额用完」，短冷却没意义，直接封久一点
        await markFail(id, id === 'mymemory' ? 10 * 60 * 1000 : failDuration(e));
      }
    }
  }
  throw lastErr || new Error('no-mt-source');
}

/* ---------------- 查询总入口 ---------------- */
const MAX_LOOKUP = 800;

async function lookup(rawText, to) {
  const cfg = await getCfg();
  const target = to || cfg.to;
  const full = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!full) return { ok: false, reason: 'empty' };
  const text = full.slice(0, MAX_LOOKUP);
  const truncated = full.length > MAX_LOOKUP;

  /* 中文词条查中文，以前只会得到「原文」（同一个词），等于没结果。
     目标语言是简体中文时改成反向查英文，面板直接给出 mechanism / hello 这种对应词；
     目标是繁体中文时保持原方向（那是简繁转换，有用）。 */
  const cn = hasCJK(text);
  const mtTarget = cn && String(target) === 'zh-CN' ? 'en' : target;

  // 缓存指纹带上启用的源：关掉某个源之后不该再命中它留下的旧结果
  const fp = `${cfg.enableYoudao ? 1 : 0}${cfg.enableDictApi ? 1 : 0}${cfg.enableGoogle ? 1 : 0}`;
  const cacheKey = `lookup3|${text}|${mtTarget}|${fp}`;
  const cached = await cacheGet(cacheKey);
  if (cached) return { ...cached, cached: true, truncated };

  const result = {
    ok: true, query: text, to: mtTarget, type: isWordish(text) ? 'word' : 'sentence',
    defs: [], enDefs: [], sents: [], web: [], forms: [], exam: [],
    phonetic: {}, pinyin: '', translation: '', sources: [], truncated
  };

  // 英英释义和中文词典并行查：只翻中义太薄，中英都给才够用
  const wantDictApi = cfg.enableDictApi && result.type === 'word' && !cn
    && !(await inCooldown('dictionaryapi'));
  const dictApiP = wantDictApi
    ? lookupDictApi(text).catch(() => { markFail('dictionaryapi', 5 * 60 * 1000); return null; })
    : Promise.resolve(null);

  // 词典源 1：有道（中英双向、带音标/例句/考试标签）
  if (cfg.enableYoudao && result.type === 'word' && !(await inCooldown('youdao'))) {
    try {
      const d = await lookupYoudao(text);
      if (d) {
        Object.assign(result, {
          defs: d.defs, sents: d.sents, web: d.web, forms: d.forms,
          exam: d.exam, phonetic: d.phonetic, audio: d.audio, pinyin: d.pinyin || ''
        });
        if (cn && d.enWords && d.enWords.length) {
          // 「机制」会同时给出 mechanism / machine-made / machine made，带连字符的多是释义拼出来的，
          // 有正经单词时优先给单词
          const plain = d.enWords.filter((w) => !/[-]/.test(w));
          const pick = (plain.length ? plain : d.enWords).slice(0, 2);
          result.translation = pick.join(' / ');
          result.cnWords = d.enWords.slice(0, 6);
          if (!result.defs.length) result.defs = d.cnDefs.slice(0, 4);
        }
        result.sources.push('youdao');
        clearFail('youdao');
      }
    } catch {
      markFail('youdao', 5 * 60 * 1000);
    }
  }

  // 词典源 2：dictionaryapi（英英释义 + 真人发音），单独成区块，不再挤进「释义」
  const da = await dictApiP;
  if (da) {
    result.enDefs = da.enDefs || [];
    if (!result.phonetic.us && !result.phonetic.uk) result.phonetic = da.phonetic;
    result.audio = result.audio || da.audio;
    if (!result.sents.length) result.sents = da.sents;
    // 中文源一句话都没给时，至少把英英释义用起来（但仍放在「英英释义」区块，不冒充中文释义）
    result.sources.push('dictionaryapi');
    clearFail('dictionaryapi');
  }

  // 没有中文释义 / 本来就是句子 / 中文词条没拿到对应英文 → 走机翻补一条
  if (result.type === 'sentence' || !result.defs.length || (cn && !result.translation)) {
    try {
      const t = await translate(text, mtTarget);
      if (t.source !== 'same-lang' || !result.translation) result.translation = t.text;
      result.sources.push(t.source);
    } catch { /* 全源失败时保留词典结果 */ }
  }

  if (!result.defs.length && !result.translation && !result.web.length && !result.enDefs.length) {
    return { ok: false, reason: 'all-sources-failed', query: text, truncated };
  }

  await cacheSet(cacheKey, result);
  await pushRecent(text);
  return result;
}

async function pushRecent(text) {
  const { 'lx::recent': recent } = await chrome.storage.local.get('lx::recent');
  const list = Array.isArray(recent) ? recent : [];
  await chrome.storage.local.set({
    'lx::recent': [{ text, ts: Date.now() }, ...list.filter((r) => r.text !== text)].slice(0, 20)
  });
}

/* ---------------- 批量翻译（沉浸式） ---------------- */
async function translateBatch(texts, to) {
  const cfg = await getCfg();
  const target = to || cfg.to;
  const results = new Array(texts.length).fill('');
  const queue = [];

  for (let i = 0; i < texts.length; i++) {
    const t = (texts[i] || '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    const ck = `mt|${t}|${target}`;
    const hit = await cacheGet(ck);
    if (hit) results[i] = hit;
    else queue.push({ i, t, ck });
  }

  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const job = queue[cursor++];
      try {
        const r = await translate(job.t, target);
        results[job.i] = r.text;
        await cacheSet(job.ck, r.text);
      } catch {
        results[job.i] = '';
      }
      // 连续打请求容易吃 429：每段之间抖一下，整页反而更快翻完
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 90));
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  return results;
}

/* ---------------- Notion 数据库 ---------------- */

const NS_BASE = 'https://api.notion.com/v1';
const NS_VERSION = '2022-06-28';
const NS_COLUMNS = { word: '单词', def: '释义', src: '来源', url: '链接', time: '时间' };

function nsReady(n) {
  return !!(n && n.token && n.dbId);
}

function nsHeaders(n) {
  return {
    Authorization: 'Bearer ' + n.token,
    'Notion-Version': NS_VERSION,
    'Content-Type': 'application/json'
  };
}

async function nsDb(n) {
  let j;
  try {
    j = await getJSON(`${NS_BASE}/databases/${encodeURIComponent(n.dbId)}`, { headers: nsHeaders(n) }, 15000);
  } catch (e) {
    const st = e && e.status;
    if (st === 401 || st === 403) {
      throw new Error('Integration 没被授权访问这个数据库：在数据库页右上「…」→「连接 / Connections」里加上它');
    }
    if (st === 404) throw new Error('数据库 ID 不对：检查链接里那 32 位字符');
    if (st === 429) throw new Error('Notion 限流了（429），等十几秒再试');
    throw new Error('数据库读不到：' + ((e && e.message) || '网络错误'));
  }
  if (!j || j.object === 'error') {
    const code = (j && j.code) || '?';
    const hint = code === 'unauthorized'
      ? 'Integration 没被授权访问这个数据库：在数据库页右上「…」→「连接 / Connections」里加上它'
      : code === 'object_not_found'
        ? '数据库 ID 不对，或数据库没连到 Integration'
        : ((j && j.message) || '检查数据库 ID 与授权');
    throw new Error('数据库读不到（' + code + '）：' + hint);
  }
  return j;
}

/* 缺的列自动补上；标题列叫「名称/Name」之类就改名成「单词」 */
const NS_EXTRA = { 释义: { rich_text: {} }, 来源: { rich_text: {} }, 链接: { url: {} }, 时间: { date: {} } };
const NS_TITLE_ALIAS = ['名称', 'Name', 'name', '标题', 'Title', 'title'];

function nsTitleKey(props) {
  return Object.keys(props).find((k) => props[k] && props[k].type === 'title');
}

async function nsEnsureSchema(n) {
  let db = await nsDb(n);
  const props = db.properties || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(props, k);
  const patch = {};
  const added = Object.keys(NS_EXTRA).filter((k) => !has(k));
  added.forEach((k) => { patch[k] = NS_EXTRA[k]; });
  const tk = nsTitleKey(props);
  let renamed = false;
  if (tk && tk !== NS_COLUMNS.word && NS_TITLE_ALIAS.includes(tk)) {
    patch[tk] = { name: NS_COLUMNS.word };
    renamed = true;
  }
  if (!Object.keys(patch).length) return { db, added, renamed };
  const j = await getJSON(`${NS_BASE}/databases/${encodeURIComponent(n.dbId)}`, {
    method: 'PATCH',
    headers: nsHeaders(n),
    body: JSON.stringify({ properties: patch })
  }, 20000);
  if (!j || j.object === 'error') {
    throw new Error('自动补列失败（' + ((j && j.code) || '?') + '）：' + ((j && j.message) || '手动建列：单词/释义/来源/链接/时间'));
  }
  return { db: j, added, renamed };
}

async function nsPush(items, n) {
  const { db } = await nsEnsureSchema(n);                     // 先读 schema（缺列自动补），顺便验证授权
  const props = db.properties || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(props, k);
  const titleKey = Object.keys(props).find((k) => props[k] && props[k].type === 'title');
  const col = {
    word: has(NS_COLUMNS.word) ? NS_COLUMNS.word : titleKey,
    def: NS_COLUMNS.def,
    src: NS_COLUMNS.src,
    url: NS_COLUMNS.url,
    time: NS_COLUMNS.time
  };
  if (!col.word) throw new Error('数据库里没有标题（Title）属性，没法写入单词');

  let done = 0;
  const okWords = [];
  const errs = [];
  for (let i = 0; i < items.length; i += 4) {
    const chunk = items.slice(i, i + 4);
    const res = await Promise.all(chunk.map(async (w, k) => {
      const p = {
        [col.word]: { title: [{ text: { content: String(w.w || '').slice(0, 2000) } }] }
      };
      if (has(col.def)) p[col.def] = { rich_text: [{ text: { content: String(w.t || '').slice(0, 1900) } }] };
      if (has(col.src)) p[col.src] = { rich_text: [{ text: { content: String(w.ctx || '').slice(0, 1900) } }] };
      if (has(col.url)) p[col.url] = { url: w.url ? String(w.url) : null };
      if (has(col.time)) p[col.time] = { date: { start: new Date(w.ts || Date.now()).toISOString() } };
      let j = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          j = await getJSON(`${NS_BASE}/pages`, {
            method: 'POST',
            headers: nsHeaders(n),
            body: JSON.stringify({ parent: { database_id: n.dbId }, properties: p })
          }, 20000);
        } catch (e) {
          // Notion 限速是瞬时的：等一会儿再试一次，别整条丢掉
          if (e && e.status === 429 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }
          errs.push((e && e.message) || 'network');
          return false;
        }
        if (j && j.object !== 'error' && j.id) return true;
        if (j && j.code === 'rate_limited' && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        break;
      }
      errs.push((j && j.code ? j.code + ' ' : '') + ((j && j.message) || 'unknown'));
      return false;
    }));
    done += res.filter(Boolean).length;
    chunk.forEach((w, k) => { if (res[k]) okWords.push(w.w); });
    if (i + 4 < items.length) await new Promise((r) => setTimeout(r, 330));  // Notion 约 3 次/秒
  }
  if (!done && errs.length) throw new Error('写入失败：' + errs[0]);
  return { done, okWords };
}

/* 同步目标：notion / 空（未配置或已关闭） */
function syncTargetOf(cfg) {
  const t = cfg.syncTarget === 'off' ? 'off' : 'notion';
  if (t === 'notion' && nsReady(cfg.notion)) return 'notion';
  return '';
}

async function syncAutoOn(cfg) {
  const t = syncTargetOf(cfg);
  if (t === 'notion') return !!cfg.notion.auto;
  return false;
}

async function pushItems(items, cfg) {
  const t = syncTargetOf(cfg);
  if (t === 'notion') return nsPush(items, cfg.notion).then((r) => r.done);
  throw new Error('同步目标没配好');
}

/* ---------------- 右键菜单 / 快捷键 ---------------- */
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'lx-translate', title: '翻译「%s」', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'lx-immersive', title: '沉浸式翻译本页', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'lx-pdf', title: '用 Wediace 打开此 PDF（可划词）', contexts: ['link'], targetUrlPatterns: ['*://*/*.pdf*', 'file:///*.pdf*'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === 'lx-translate') {
    sendTabSoft(tab.id, { type: 'lx-translate-selection' });
  } else if (info.menuItemId === 'lx-immersive') {
    sendTabSoft(tab.id, { type: 'lx-immersive-toggle' });
  } else if (info.menuItemId === 'lx-pdf' && info.linkUrl) {
    chrome.tabs.create({ url: chrome.runtime.getURL('pdfviewer.html?file=' + encodeURIComponent(info.linkUrl)) });
  }
});

/* 扩展更新/重载后，已打开的标签页里还留着上一版脚本的残骸：
   它的 chrome.runtime 已经失效，tabs.sendMessage 会直接失败 —— 表现出来就是
   「按了快捷键毫无反应」。这里先清掉旧外壳与旧译文，再补注本版脚本并重试。 */
async function injectContent(tabId) {
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] });
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        document.querySelectorAll('[data-lx-ui]').forEach((n) => n.remove());
        document.querySelectorAll('.lx-tr,[data-lx-tr]').forEach((n) => n.remove());
        document.querySelectorAll('[data-lx-done]').forEach((n) => n.removeAttribute('data-lx-done'));
        document.querySelectorAll('[data-lx-fail]').forEach((n) => n.removeAttribute('data-lx-fail'));
        document.querySelectorAll('.lx-orig-hidden').forEach((n) => n.classList.remove('lx-orig-hidden'));
        document.querySelectorAll('.lx-hide-orig').forEach((n) => n.classList.remove('lx-hide-orig'));
        if (document.body) document.body.classList.remove('lx-only-tr');
      }
    });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['panel.js', 'content.js'] });
    await new Promise((r) => setTimeout(r, 140));
    return true;
  } catch (e) {
    return false;   // chrome:// 、扩展商店等页面注入不了，静默放弃
  }
}

async function sendTabSoft(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch (e) {
    const ok = await injectContent(tabId);
    if (!ok) return null;
    try { return await chrome.tabs.sendMessage(tabId, msg); } catch (e2) { return null; }
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'toggle-immersive') return;
  const run = (t) => {
    if (!t || !t.id) return;
    sendTabSoft(t.id, { type: 'lx-immersive-toggle' });
  };
  if (tab && tab.id) run(tab);
  else chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => run(t));
});

/* ---------------- 消息 ---------------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'lx-lookup') {
    (async () => {
      try {
        sendResponse(await lookup(msg.text, msg.to));
      } catch (e) {
        sendResponse({ ok: false, reason: String((e && e.message) || e) });
      }
    })();
    return true;
  }

  if (msg.type === 'lx-translate') {
    (async () => {
      try {
        sendResponse({ ok: true, translations: await translateBatch(msg.texts || [], msg.to) });
      } catch (e) {
        sendResponse({ ok: false, reason: String((e && e.message) || e) });
      }
    })();
    return true;
  }

  if (msg.type === 'lx-cfg') {
    getCfg().then(sendResponse);
    return true;
  }

  if (msg.type === 'lx-clear-cache') {
    (async () => {
      const all = await chrome.storage.local.get(null);
      const keys = Object.keys(all).filter((k) => k.startsWith('lx::c::'));
      await chrome.storage.local.remove(keys);
      await chrome.storage.local.remove('lx::fail');
      sendResponse({ ok: true, removed: keys.length });
    })();
    return true;
  }

  if (msg.type === 'lx-word-add') {
    (async () => {
      const cfg = await getCfg();
      const { 'lx::words': words } = await chrome.storage.local.get('lx::words');
      const list = Array.isArray(words) ? words : [];
      const item = { ...msg.item, synced: false };
      const existed = list.some((w) => w.w === item.w);
      if (!existed) {
        list.unshift(item);
        await chrome.storage.local.set({ 'lx::words': list.slice(0, 2000) });
      }

      let synced = existed && !!((list.find((w) => w.w === item.w) || {}).synced);
      let syncError = '';
      try {
        // 已经在生词本里的词不再重复推送，否则 Notion 里会出现重复行
        if (!existed && (await syncAutoOn(cfg))) {
          await pushItems([item], cfg);
          item.synced = true;
          const next = list.map((w) => (w.w === item.w ? { ...w, synced: true } : w));
          await chrome.storage.local.set({ 'lx::words': next });
          synced = true;
        }
      } catch (e) {
        syncError = e.message;
      }
      sendResponse({ ok: true, count: list.length, existed, synced, syncError });
    })();
    return true;
  }

  if (msg.type === 'lx-word-del') {
    (async () => {
      const { 'lx::words': words } = await chrome.storage.local.get('lx::words');
      const list = (Array.isArray(words) ? words : []).filter((w) => w.w !== msg.w);
      await chrome.storage.local.set({ 'lx::words': list });
      sendResponse({ ok: true, count: list.length });
    })();
    return true;
  }

  if (msg.type === 'lx-word-has') {
    (async () => {
      const { 'lx::words': words } = await chrome.storage.local.get('lx::words');
      const list = Array.isArray(words) ? words : [];
      sendResponse({ ok: true, has: list.some((w) => w.w === msg.w) });
    })();
    return true;
  }

  if (msg.type === 'lx-notion-test') {
    (async () => {
      const cfg = await getCfg();
      const n = { ...cfg.notion, ...(msg.notion || {}) };
      if (!nsReady(n)) {
        sendResponse({ ok: false, error: '两个字段都要填：Integration Secret / 数据库 ID' });
        return;
      }
      try {
        const r = await nsEnsureSchema(n);
        const props = r.db.properties || {};
        const cols = Object.keys(props).map((k) => ({ name: k, type: props[k].type }));
        const missing = Object.values(NS_COLUMNS).filter((x) => !Object.prototype.hasOwnProperty.call(props, x));
        sendResponse({
          ok: true,
          title: (r.db.title || []).map((t) => t.plain_text).join(''),
          cols,
          missing,
          added: r.added,
          renamed: r.renamed
        });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  if (msg.type === 'lx-notion-sync') {
    (async () => {
      const cfg = await getCfg();
      const n = { ...cfg.notion, ...(msg.notion || {}) };
      if (!nsReady(n)) {
        sendResponse({ ok: false, error: 'Notion 参数未填完整' });
        return;
      }
      const { 'lx::words': words } = await chrome.storage.local.get('lx::words');
      const list = Array.isArray(words) ? words : [];
      const pending = msg.all ? list : list.filter((w) => !w.synced);
      if (!pending.length) {
        sendResponse({ ok: true, total: 0, synced: 0, message: '没有待同步的词' });
        return;
      }
      try {
        const r = await nsPush(pending, n);
        const keys = new Set(r.okWords);
        const next = list.map((w) => (keys.has(w.w) ? { ...w, synced: true } : w));
        await chrome.storage.local.set({ 'lx::words': next });
        sendResponse({ ok: true, total: pending.length, synced: r.done });
      } catch (e) {
        sendResponse({ ok: false, error: e.message, total: pending.length });
      }
    })();
    return true;
  }

});
