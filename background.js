// 多个免费、无需 key 的翻译接口，按顺序兜底：一个被限流/出错就自动换下一个。
// 首选接口来自 popup 的设置（auto = 不加干预），失败过的接口冷却 60 秒。

const COOLDOWN_MS = 60_000;
const TIMEOUT_MS = 8_000; // 单个请求的上限：接口不响应时不能永远挂在「翻译中…」
const CACHE_MAX_ITEMS = 300;
const CACHE_MAX_CHARS = 400_000; // 按字符数封顶，避免长文把内存撑爆

// 接口清单只在这里维护一份，popup 通过 providerList 消息取用，
// 加接口不用再改第二个文件。
const providers = [
  {
    name: 'google',
    label: 'Google',
    desc: 'translate.googleapis.com',
    chunk: 1200,
    run: googleChunk('translate.googleapis.com'),
  },
  {
    name: 'edge',
    label: 'Microsoft',
    desc: 'edge.microsoft.com · 支持长文',
    chunk: 8000,
    run: edgeChunk,
  },
  {
    name: 'youdao',
    label: '有道',
    desc: 'aidemo.youdao.com · 免费额度紧',
    chunk: 800,
    run: youdaoChunk,
  },
  {
    name: 'clients5',
    label: 'Google 备用',
    desc: 'clients5.google.com',
    chunk: 1200,
    run: googleChunk('clients5.google.com'),
  },
  {
    name: 'mymemory',
    label: 'MyMemory',
    desc: 'api.mymemory.translated.net · 质量一般',
    chunk: 450,
    run: mymemoryChunk,
  },
];

const cooldown = new Map(); // name -> 失败时间戳
const lastSuccess = new Map(); // name -> 最近成功时间戳，auto 模式据此避开用不了的接口
const cache = new Map(); // key -> { text, provider }，Map 的插入序天然就是 LRU 序

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === 'providerList') {
    sendResponse({
      providers: providers.map((p) => ({ id: p.name, label: p.label, desc: p.desc })),
    });
    return;
  }

  if (msg.type !== 'translate' || typeof msg.text !== 'string') return;
  handle(msg, msg.to === 'en' ? 'en' : 'zh-CN').then(
    (r) => sendResponse({ ok: true, text: r.text, provider: r.provider, cached: r.cached }),
    (err) => sendResponse({ ok: false, error: String((err && err.message) || err) })
  );
  return true; // 异步响应
});

// service worker 会被回收，冷却状态要跨重启保留；storage.session 正好是这个生命周期
const cooldownReady = (async () => {
  try {
    const { cooldown: saved } = await chrome.storage.session.get('cooldown');
    if (saved) for (const [name, at] of Object.entries(saved)) cooldown.set(name, at);
  } catch {
    // 拿不到就算了，退化成纯内存冷却
  }
})();

function saveCooldown() {
  try {
    chrome.storage.session.set({ cooldown: Object.fromEntries(cooldown) });
  } catch {
    // 写失败不影响本次翻译
  }
}

async function handle(msg, to) {
  await cooldownReady;

  // msg.prefer 非空 = 用户在页面上按 Option+Shift 主动切换，从它的下一个开始试
  // 为空 = 首次翻译，用 popup 里设置的接口打头（auto 则不干预）
  if (msg.prefer) return translate(msg.text, msg.prefer, true, to);

  // 主动切换以外的请求先查缓存：同一段文字反复悬停不必重复消耗免费额度
  const hit = cacheGet(msg.text, to);
  if (hit) return hit;

  const { provider } = await chrome.storage.local.get('provider');
  return translate(msg.text, provider === 'auto' ? null : provider, false, to);
}

// skipSelf=true：从 startAfter 的下一个开始；false：就从它自己开始
async function translate(text, startAfter, skipSelf, to) {
  const errors = [];
  for (const p of order(startAfter, skipSelf)) {
    try {
      const out = await runProvider(p, text, to);
      if (!out.trim()) throw new Error('空结果');
      cooldown.delete(p.name);
      lastSuccess.set(p.name, Date.now());
      cacheSet(text, to, out, p.name);
      return { text: out, provider: p.name };
    } catch (err) {
      cooldown.set(p.name, Date.now());
      errors.push(`${p.name}: ${(err && err.message) || err}`);
    }
  }
  saveCooldown();
  throw new Error(errors.join('；').slice(0, 160) || '没有可用接口');
}

// ---------- 缓存：LRU，按条数和总字符数双重封顶 ----------

function cacheKey(text, to) {
  return to + '\u0000' + text;
}

function cacheGet(text, to) {
  const key = cacheKey(text, to);
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key); // 重新插入，把它挪到 LRU 末尾
  cache.set(key, hit);
  return { text: hit.text, provider: hit.provider, cached: true };
}

function cacheSet(text, to, out, provider) {
  const key = cacheKey(text, to);
  cache.delete(key);
  cache.set(key, { text: out, provider, chars: text.length });

  let chars = 0;
  for (const v of cache.values()) chars += v.chars;
  while (cache.size > CACHE_MAX_ITEMS || chars > CACHE_MAX_CHARS) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    chars -= cache.get(oldest.value).chars;
    cache.delete(oldest.value);
  }
}

// 排序规则，从强到弱：
//   1. 用户指定的接口从它（或其下一个）开始，锁定起点
//   2. auto 模式下让最近成功过的接口先上，避免每次都在用不了的接口上白等一个超时
//   3. 冷却中的接口一律排到最后
function order(startAfter, skipSelf) {
  const now = Date.now();
  const i = startAfter ? providers.findIndex((p) => p.name === startAfter) : -1;
  const start = i < 0 ? 0 : skipSelf ? i + 1 : i;
  let base = [...providers.slice(start), ...providers.slice(0, start)];

  // 用户点名了接口就尊重顺序；auto 才按「最近能用的」重排
  if (i < 0) {
    const recent = [...base].sort(
      (a, b) => (lastSuccess.get(b.name) || 0) - (lastSuccess.get(a.name) || 0)
    );
    // 只把真的成功过的提到前面，没记录过的保持原有优先级
    const tried = recent.filter((p) => lastSuccess.has(p.name));
    const untried = recent.filter((p) => !lastSuccess.has(p.name));
    base = [...tried, ...untried];
  }

  const live = (p) => now - (cooldown.get(p.name) || 0) > COOLDOWN_MS;
  return [...base.filter(live), ...base.filter((p) => !live(p))];
}

async function runProvider(p, text, to) {
  let out = '';
  for (const part of chunkText(text, p.chunk)) {
    out += (await withTimeout((signal) => p.run(part.text, to, signal), p.name)) + part.sep;
  }
  return out.trim();
}

// 超时用 AbortController 真正掐断请求，而不是只把 Promise 丢掉——
// 否则挂起的连接会一直占着，翻几次就堆一堆死请求。
async function withTimeout(task, name) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await task(ctrl.signal);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`${name} 超时（${TIMEOUT_MS / 1000}s）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 接口实现：每个函数只翻一段 ----------

function googleChunk(host) {
  return async (text, to, signal) => {
    const url =
      `https://${host}/translate_a/single?client=gtx&sl=auto&tl=${to}&dt=t&q=` +
      encodeURIComponent(text);
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const segs = (data && data[0]) || [];
    return segs.map((s) => (s && s[0]) || '').join('');
  };
}

// Microsoft Edge 浏览器内置翻译的后端：无需 token/key，支持超长文本，保留换行
async function edgeChunk(text, to, signal) {
  const res = await fetch(
    `https://edge.microsoft.com/translate/translatetext?isEnterpriseClient=false&to=${
      to === 'en' ? 'en' : 'zh-Hans'
    }`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([text]),
      signal,
    }
  );
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const out = data && data[0] && data[0].translations && data[0].translations[0];
  if (!out || !out.text) throw new Error('空结果');
  return out.text;
}

async function youdaoChunk(text, to, signal) {
  const body = new URLSearchParams({ q: text, from: 'Auto', to: to === 'en' ? 'en' : 'zh-CHS' });
  const res = await fetch('https://aidemo.youdao.com/trans', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal,
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const code = data && data.errorCode; // 有道返回字符串 "0" 表示成功
  if (code != null && String(code) !== '0') throw new Error('errorCode ' + code);
  return (data.translation || []).join('');
}

async function mymemoryChunk(text, to, signal) {
  const url =
    `https://api.mymemory.translated.net/get?langpair=Autodetect%7C${to}&q=` +
    encodeURIComponent(text);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const out = data && data.responseData && data.responseData.translatedText;
  if (!out) throw new Error((data && data.responseDetails) || '空结果');
  if (/QUERY LENGTH LIMIT|MYMEMORY WARNING/i.test(out)) throw new Error('超限');
  return decodeEntities(out);
}

function decodeEntities(s) {
  return s
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// ---------- 分段：按行切，单行超长时在标点/空格处切 ----------

function chunkText(text, size) {
  const parts = [];
  let cur = '';

  const flush = (sep) => {
    if (cur) {
      parts.push({ text: cur, sep });
      cur = '';
    }
  };

  for (const line of text.split('\n')) {
    if (line.length > size) {
      flush('\n');
      let rest = line;
      while (rest.length > size) {
        const slice = rest.slice(0, size);
        const idx = Math.max(
          slice.lastIndexOf('。'),
          slice.lastIndexOf('！'),
          slice.lastIndexOf('？'),
          slice.lastIndexOf('；'),
          slice.lastIndexOf('. '),
          slice.lastIndexOf(', '),
          slice.lastIndexOf(' ')
        );
        const cut = idx > size * 0.5 ? idx + 1 : size;
        parts.push({ text: rest.slice(0, cut).trim(), sep: '' });
        rest = rest.slice(cut).trim();
      }
      cur = rest;
      continue;
    }
    if (cur && cur.length + line.length + 1 > size) flush('\n');
    cur = cur ? cur + '\n' + line : line;
  }
  flush('');

  const kept = parts.filter((p) => p.text);
  return kept.length ? kept : [{ text, sep: '' }];
}
