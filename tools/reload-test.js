/* 扩展更新后「按快捷键没反应」的回归：
   content script 失效时，后台必须自己补注脚本再重试，而不是静默失败。 */
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', 'background.js');
const code = fs.readFileSync(SRC, 'utf8');

const results = [];
const check = (name, cond, extra = '') =>
  results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -> ' + String(extra).slice(0, 200)}`);

function makeEnv(opts) {
  const o = opts || {};
  const log = { injected: [], css: [], msgs: [], cleaned: false };
  let cmdListener = null;
  let menuListener = null;
  let sendCount = 0;

  const chrome = {
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    runtime: {
      id: 'test',
      getURL: (p) => 'chrome-extension://test/' + p,
      getManifest: () => ({ version: '1.7.11' }),
      onMessage: { addListener: () => {} },
      onInstalled: { addListener: () => {} }
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      onClicked: { addListener: (fn) => { menuListener = fn; } }
    },
    commands: { onCommand: { addListener: (fn) => { cmdListener = fn; } } },
    tabs: {
      query: async () => [{ id: 7 }],
      create: async () => {},
      sendMessage: async (id, msg) => {
        log.msgs.push(msg);
        sendCount++;
        // 第一次模拟「页面里还是上一版脚本 / 脚本已失效」
        if (o.stale && sendCount === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
        return { ok: true, on: true };
      }
    },
    scripting: {
      insertCSS: async (arg) => {
        if (o.noInject) throw new Error('Cannot access a chrome:// URL');
        log.css.push(arg.files);
      },
      executeScript: async (arg) => {
        if (o.noInject) throw new Error('Cannot access a chrome:// URL');
        if (arg.func) log.cleaned = true;
        if (arg.files) log.injected.push(arg.files);
      }
    }
  };

  new Function('chrome', code)(chrome);
  return { log, chrome, getCmd: () => cmdListener, getMenu: () => menuListener };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  /* 1. 正常页面：不注入，直接发消息 */
  {
    const env = makeEnv({ stale: false });
    env.getCmd()('toggle-immersive', { id: 1 });
    await sleep(80);
    check('页面脚本正常时不重复注入', env.log.injected.length === 0, JSON.stringify(env.log.injected));
    check('页面脚本正常时发出一次切换消息', env.log.msgs.length === 1 && env.log.msgs[0].type === 'lx-immersive-toggle', JSON.stringify(env.log.msgs));
  }

  /* 2. 失效页面：先清残骸、补 CSS、补注脚本、再重试 */
  {
    const env = makeEnv({ stale: true });
    env.getCmd()('toggle-immersive', { id: 1 });
    await sleep(300);
    check('失效时会注入 content.css', env.log.css.length === 1 && env.log.css[0][0] === 'content.css', JSON.stringify(env.log.css));
    check('注入前先清掉上一版的外壳与译文', env.log.cleaned === true);
    check('注入 panel.js + content.js',
      env.log.injected.length === 1 && env.log.injected[0].join(',') === 'panel.js,content.js',
      JSON.stringify(env.log.injected));
    check('注入后重试并送达切换消息',
      env.log.msgs.length === 2 && env.log.msgs[1].type === 'lx-immersive-toggle',
      JSON.stringify(env.log.msgs));
  }

  /* 3. chrome:// 之类注入不了：不抛错、不无限重试 */
  {
    const env = makeEnv({ stale: true, noInject: true });
    let threw = null;
    try { env.getCmd()('toggle-immersive', { id: 1 }); } catch (e) { threw = e; }
    await sleep(300);
    check('内部页面上不抛异常', !threw, threw && threw.message);
    check('内部页面上只尝试过一次', env.log.msgs.length === 1, env.log.msgs.length);
  }

  /* 4. 右键菜单走同一条自愈路径 */
  {
    const env = makeEnv({ stale: true });
    env.getMenu()({ menuItemId: 'lx-immersive' }, { id: 3 });
    await sleep(300);
    check('右键「整页翻译」也会补注后重试',
      env.log.injected.length === 1 && env.log.msgs.length === 2,
      JSON.stringify({ inj: env.log.injected.length, msgs: env.log.msgs.length }));
  }

  /* 5. 只认 toggle-immersive 命令 */
  {
    const env = makeEnv({ stale: false });
    env.getCmd()('some-other-command', { id: 1 });
    await sleep(80);
    check('未知命令不触发任何消息', env.log.msgs.length === 0, JSON.stringify(env.log.msgs));
  }

  console.log(results.join('\n'));
  const bad = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - bad} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
})();