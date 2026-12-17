// 配置页：只做一件事 —— 选首选接口，选中即保存，没有保存按钮。
// 接口清单由 background 提供，这里不再维护第二份，加接口只改 background.js。

const AUTO = { id: 'auto', label: '自动', desc: 'Google 打头，失败自动降级' };

const list = document.getElementById('list');
const rows = [];

let options = [AUTO];

chrome.runtime
  .sendMessage({ type: 'providerList' })
  .then((res) => {
    if (res && Array.isArray(res.providers) && res.providers.length) {
      options = [AUTO, ...res.providers];
    }
  })
  .catch(() => {
    // 后台没响应时退化成只有「自动」，至少不会白屏
  })
  .finally(() => {
    build();
    syncChecked();
  });

function build() {
  list.textContent = '';
  rows.length = 0;

  for (const opt of options) {
    const row = document.createElement('label');
    row.className = 'row';

    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'provider';
    input.value = opt.id;

    const text = document.createElement('span');
    text.className = 'text';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = opt.label;
    const desc = document.createElement('span');
    desc.className = 'desc';
    desc.textContent = opt.desc;
    text.append(name, desc);

    row.append(input, text);
    list.append(row);
    rows.push({ row, input, id: opt.id });

    input.addEventListener('change', () => {
      if (!input.checked) return;
      chrome.storage.local.set({ provider: opt.id });
      paint(opt.id);
    });
  }
}

function paint(id) {
  for (const r of rows) r.row.classList.toggle('on', r.id === id);
}

// 存着的值可能是已下线的接口，回落到「自动」
async function syncChecked() {
  const { provider } = await chrome.storage.local.get('provider');
  const id = rows.some((r) => r.id === provider) ? provider : AUTO.id;
  for (const r of rows) r.input.checked = r.id === id;
  paint(id);
}
