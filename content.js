// 悬停翻译 —— 鼠标停在文本上，按一下 Option（Alt）键，译文插入原文下方。
// Option+Shift：换下一个接口重译。再按一次 Option：收起。不写任何存储。
// 输入框里连敲三下空格：把框里的文字翻成英文。

(() => {
  const MAX_CHARS = 4000;
  const MAX_BLOCK_CHARS = 1500; // 兜底找块时，文字超过这个量说明是容器不是段落
  const DOUBLE_TAP_MS = 300; // 双击 Option 是你的另一个快捷键：这段时间内的第二下只用来取消
  // 优先当成"一段文本"的标签；不含 span/a 等行内元素，避免贴着行内碎片插块
  const BLOCK_SEL =
    'p,li,h1,h2,h3,h4,h5,h6,td,th,dt,dd,blockquote,figcaption,pre,summary,caption';
  const SKIP_TAGS = /^(INPUT|TEXTAREA|SELECT|OPTION|SCRIPT|STYLE|NOSCRIPT)$/;

  const blocks = new WeakMap(); // 原文元素 -> { host, provider, text }
  const hostOwner = new WeakMap(); // 译文宿主 -> 原文元素

  let mouse = null; // 最后一次鼠标位置
  let altDown = false;
  let altUsed = false; // 按住 Alt 期间是否按了别的键 / 点了鼠标 / 滚了页
  let lastTapAt = 0; // 上一次 Alt 松手的时间（双击判断）
  let pending = null; // 正在翻的那一次，双击 Option 时撤掉
  let busy = false;
  const fieldBusy = new WeakSet(); // 正在翻的输入框，防重复触发

  addEventListener(
    'mousemove',
    (e) => {
      mouse = { x: e.clientX, y: e.clientY };
    },
    { passive: true, capture: true }
  );

  addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Alt') {
        if (e.repeat) return;
        altDown = true;
        altUsed = !!(e.metaKey || e.ctrlKey); // Shift 允许（用于切换接口）
        return;
      }
      if (altDown) altUsed = true; // Option+字母 是在打特殊字符，不触发
    },
    true
  );

  // 按住 Alt 时点鼠标 / 滚动，多半是在用别的功能，不算翻译手势
  addEventListener('mousedown', markAltUsed, true);
  addEventListener('wheel', markAltUsed, { capture: true, passive: true });

  function markAltUsed() {
    if (altDown) altUsed = true;
  }

  addEventListener(
    'keyup',
    (e) => {
      if (e.key !== 'Alt' || !altDown) return;
      const mode = altUsed ? null : e.shiftKey ? 'cycle' : 'translate';
      altDown = false;
      altUsed = false;
      if (!mode) return;
      const now = performance.now();
      const doubleTap = mode === 'translate' && now - lastTapAt < DOUBLE_TAP_MS;
      lastTapAt = now;
      if (doubleTap) {
        cancel(); // 第二下属于双击，刚才那次翻译作废
        return;
      }
      trigger(mode === 'cycle');
    },
    true
  );

  addEventListener('blur', () => {
    altDown = false;
    altUsed = false;
  });

  // ---------- 输入框：连敲三下空格，把框里的文字翻成英文 ----------

  // 认的是三次空格“落进框里”这个结果，不是按键本身：
  // 这样中文输入法、全角空格、敲得慢一点都能生效，选词过程中的空格也不会误触。
  addEventListener('input', onInput, true);

  function onInput(e) {
    if (e.isComposing) return;
    const field = fieldOf(e.target);
    if (!field || fieldBusy.has(field)) return;
    const source = withoutTripleSpace(field);
    if (source != null) translateField(field, source);
  }

  // 光标前正好三个空格（半角或全角）就返回去掉它们的全文，否则 null
  function withoutTripleSpace(el) {
    const raw = rawText(el);
    if (raw.length < 3) return null;
    // contenteditable 拿不到光标坐标，只认行尾
    if (el.isContentEditable) {
      return /[ \u3000]{3}$/.test(raw) ? raw.replace(/[ \u3000]+$/, '') : null;
    }
    const caret = el.selectionStart;
    const end = typeof caret === 'number' ? caret : raw.length;
    if (!/^[ \u3000]{3}$/.test(raw.slice(end - 3, end))) return null;
    return raw.slice(0, end - 3) + raw.slice(end);
  }

  function fieldOf(t) {
    if (!t || t.nodeType !== 1) return null;
    if (t.isContentEditable) return t.closest('[contenteditable]') || t;
    if (t.tagName === 'TEXTAREA') return t;
    if (t.tagName === 'INPUT' && /^(text|search|url|email|tel|)$/i.test(t.type)) return t;
    return null;
  }

  async function translateField(el, text) {
    if (fieldBusy.has(el)) return;
    const source = text.trim();
    if (!source) return;
    fieldBusy.add(el);
    const stopDots = dots(el);
    try {
      const res = await requestTranslation(source.slice(0, MAX_CHARS), null, 'en');
      writeField(el, res.text);
    } catch (err) {
      toast(
        err && err.stale
          ? err.message
          : '翻译失败：' + (err && err.message ? err.message : err)
      );
    } finally {
      stopDots();
      fieldBusy.delete(el);
    }
  }

  // 翻译中的三个点：画在文字末尾（不算进 value），不带底、只呼吸
  function dots(el) {
    const at = textEndPoint(el);
    if (!at) return () => {};
    const cs = getComputedStyle(el);

    const host = document.createElement('hover-translate-dots');
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      i {
        width: .36em; height: .36em; border-radius: 50%;
        background: currentColor; opacity: .25;
        animation: breathe 1.4s ease-in-out infinite;
      }
      i:nth-child(2) { animation-delay: .2s; }
      i:nth-child(3) { animation-delay: .4s; }
      @keyframes breathe {
        0%, 100% { opacity: .25; transform: scale(.8); }
        45% { opacity: 1; transform: scale(1); }
      }
    `;
    const green = matchMedia('(prefers-color-scheme: dark)').matches ? '#4ac26b' : '#1a7f37';
    host.style.cssText =
      `position: fixed; z-index: 2147483647; pointer-events: none; user-select: none;` +
      `display: flex; align-items: center; gap: .14em;` +
      `color: ${green}; font-size: ${cs.fontSize};` +
      `left: ${Math.round(at.left)}px; top: ${Math.round(at.top)}px;` +
      `height: ${Math.round(at.height)}px;`;
    root.append(style);
    root.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
    document.documentElement.append(host);

    return () => host.remove();
  }

  // 文字末尾的位置（页面坐标）：input/textarea 用镜像元素量，contenteditable 用折叠 Range
  function textEndPoint(el) {
    if (el.isContentEditable) {
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      const b = r.getBoundingClientRect();
      if (!b || !b.height) return null;
      return { left: b.left + 2, top: b.top, height: b.height };
    }

    const cs = getComputedStyle(el);
    const pad = (p) => parseFloat(cs[p]) || 0;
    const lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) || 16;

    const mirror = document.createElement('div');
    const copy = [
      'boxSizing', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant',
      'lineHeight', 'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent',
      'tabSize', 'direction', 'textAlign', 'overflowWrap', 'wordBreak',
    ];
    for (const p of copy) mirror.style[p] = cs[p];
    Object.assign(mirror.style, {
      position: 'absolute',
      top: '0',
      left: '-9999px',
      margin: '0',
      padding: '0',
      border: '0',
      height: 'auto',
      visibility: 'hidden',
      whiteSpace: el.tagName === 'TEXTAREA' ? 'pre-wrap' : 'pre',
      width: el.clientWidth - pad('paddingLeft') - pad('paddingRight') + 'px',
    });
    mirror.textContent = el.value || '';
    const mark = document.createElement('span');
    mark.textContent = '\u200b';
    mirror.append(mark);
    document.body.append(mirror);
    const mr = mirror.getBoundingClientRect();
    const kr = mark.getBoundingClientRect();
    mirror.remove();

    const box = el.getBoundingClientRect();
    const left = box.left + pad('borderLeftWidth') + pad('paddingLeft') + (kr.left - mr.left) - (el.scrollLeft || 0);
    // 单行 input 的文字在框里垂直居中，textarea 从顶部开始
    const centerOffset =
      el.tagName === 'INPUT'
        ? Math.max(0, (el.clientHeight - pad('paddingTop') - pad('paddingBottom') - lineHeight) / 2)
        : 0;
    const top =
      box.top + pad('borderTopWidth') + pad('paddingTop') + centerOffset + (kr.top - mr.top) - (el.scrollTop || 0);

    return { left: left + 2, top, height: kr.height || lineHeight };
  }

  // 保留行尾空格：innerText 会把行尾空白吃掉，判断空格数不能用它
  function rawText(el) {
    return el.isContentEditable ? el.textContent || '' : el.value || '';
  }

  function writeField(el, text) {
    if (el.isContentEditable) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {}
      return;
    }
    const proto =
      el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text); // 走原生 setter，React/Vue 才认
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    try {
      el.setSelectionRange(text.length, text.length);
      el.scrollTop = el.scrollHeight;
    } catch {}
  }

  function toast(msg) {
    const host = document.createElement('hover-translate-toast');
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
        z-index: 2147483647; max-width: min(60vw, 460px);
      }
      .t {
        padding: 8px 12px; border-radius: 8px;
        background: #c0392b; color: #fff;
        font: 13px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
        box-shadow: 0 8px 24px rgba(0, 0, 0, .25);
      }
    `;
    const box = document.createElement('div');
    box.className = 't';
    box.textContent = msg;
    root.append(style, box);
    document.documentElement.append(host);
    setTimeout(() => host.remove(), 4000);
  }

  function trigger(cycle) {
    if (busy || !mouse) return;
    const hovered = document.elementFromPoint(mouse.x, mouse.y);
    if (!hovered || hovered.nodeType !== 1) return;

    const ownerEl = hostOwner.get(hovered); // 悬停在自己的译文上
    const el = ownerEl || hovered;
    const existing = blocks.get(el);

    // 空白处、图、输入框上不算翻译目标
    if (!ownerEl && !existing) {
      if (hovered.isContentEditable || SKIP_TAGS.test(hovered.tagName)) return;
      if (!textAtPoint(mouse.x, mouse.y)) return;
    }

    if (cycle) {
      // 换接口重译：沿用已翻译的原文；没译文就当场翻
      const target = existing
        ? { el, text: existing.text, truncated: existing.truncated }
        : pickTarget(el);
      if (target) {
        show(target.el, target.text, existing ? existing.provider : null, target.truncated);
      }
      return;
    }

    if (existing) {
      remove(el);
      return;
    }

    const target = pickTarget(el);
    if (target) show(target.el, target.text, null, target.truncated);
  }

  // 光标点是不是压在真正的文字上：空白、边距、图片都不算
  function textAtPoint(x, y) {
    let range;
    try {
      range = document.caretRangeFromPoint(x, y);
    } catch {
      return false;
    }
    const node = range && range.startContainer;
    if (!node || node.nodeType !== 3 || !node.parentElement) return false;

    const data = node.data || '';
    const i = Math.min(range.startOffset, data.length - 1);
    if (i < 0) return false;

    // 取光标处那个字的外框，点得在框里（含少量容差）才算命中
    const r = document.createRange();
    r.setStart(node, i);
    r.setEnd(node, i + 1);
    const pad = 2;
    for (const b of r.getClientRects()) {
      if (x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad) {
        return true;
      }
    }
    return false;
  }

  function pickTarget(el) {
    // 1) 最近的语义文本块
    const cand = el.closest(BLOCK_SEL);
    if (cand) {
      const got = textOf(cand);
      if (got.text.length >= 2) return { el: cand, text: got.text, truncated: got.truncated };
    }
    // 2) 否则向上找第一个有文字的块级元素
    let depth = 0;
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (++depth > 12) break;
      const display = getComputedStyle(n).display;
      if (display === 'inline' || display === 'contents' || display === 'none') continue;
      const got = textOf(n);
      if (got.text.length > MAX_BLOCK_CHARS) return null; // 已经是大容器，宁可不翻
      if (got.text.length >= 2) return { el: n, text: got.text, truncated: got.truncated };
    }
    return null;
  }

  // 返回 { text, truncated }：超长文本会被截断，调用方要告诉用户，
  // 否则他看到的是一段莫名其妙不完整的译文。
  function textOf(el) {
    const raw = el.innerText || '';
    const text = raw
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (text.length > MAX_CHARS) {
      return { text: text.slice(0, MAX_CHARS), truncated: text.length };
    }
    return { text, truncated: 0 };
  }

  async function show(el, text, prefer, truncated) {
    if (!el.parentNode) return;
    busy = true;
    remove(el);

    const token = { el, cancelled: false };
    pending = token;

    const host = document.createElement('hover-translate');
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { display: block; margin: 0; }
      .box {
        font-family: inherit;
        font-size: 0.95em;
        line-height: 1.65;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        text-align: start;
        color: #1a7f37;
        margin: 4px 0;
        padding: 2px 0 2px 10px;
        border-left: 2px solid currentColor;
      }
      @media (prefers-color-scheme: dark) {
        .box { color: #4ac26b; }
      }
      .busy { font-style: italic; opacity: .5; }
      .error { color: #c0392b; opacity: .9; }
      .note {
        display: block;
        margin-top: 4px;
        font-size: 0.85em;
        opacity: .65;
      }
    `;
    const box = document.createElement('div');
    box.className = 'box busy';
    box.textContent = '翻译中…';
    root.append(style, box);

    // 译文是异步出现的，用 status 让屏幕阅读器播报，而不是静默插一段文字
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');

    try {
      if (/^(TD|TH|CAPTION)$/.test(el.tagName)) el.append(host);
      else el.insertAdjacentElement('afterend', host);
    } catch {
      if (pending === token) pending = null;
      busy = false;
      return;
    }

    blocks.set(el, { host, provider: prefer, text, truncated });
    hostOwner.set(host, el);

    try {
      const res = await requestTranslation(text, prefer, 'zh-CN');
      if (token.cancelled) return;
      box.textContent = res.text;
      box.className = 'box';
      if (truncated) {
        const note = document.createElement('span');
        note.className = 'note';
        note.textContent = `仅翻译前 ${MAX_CHARS} 个字符（原文共 ${truncated}）`;
        box.append(note);
      }
      blocks.set(el, { host, provider: res.provider, text, truncated });
    } catch (err) {
      if (token.cancelled) return;
      if (err && err.stale) {
        // 扩展被重新加载过，本页的内容脚本已和扩展失联，只能刷新页面
        box.textContent = err.message;
      } else {
        box.textContent = '翻译失败：' + (err && err.message ? err.message : err);
      }
      box.className = 'box error';
    } finally {
      if (pending === token) {
        pending = null;
        busy = false;
      }
    }
  }

  function cancel() {
    const token = pending;
    pending = null;
    busy = false;
    if (!token) return;
    token.cancelled = true;
    remove(token.el);
  }

  function remove(el) {
    const rec = blocks.get(el);
    if (!rec) return;
    rec.host.remove();
    blocks.delete(el);
    hostOwner.delete(rec.host);
  }

  async function requestTranslation(text, prefer, to) {
    if (!chrome.runtime || !chrome.runtime.id) throw staleError();
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'translate', text, prefer, to });
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (/Extension context invalidated|Receiving end does not exist/i.test(msg)) {
        throw staleError();
      }
      throw err;
    }
    if (!res) throw new Error('后台无响应');
    if (!res.ok) throw new Error(res.error || '未知错误');
    return res;
  }

  function staleError() {
    const err = new Error('扩展已重新加载，请刷新本页（⌘R）后重试');
    err.stale = true;
    return err;
  }
})();
