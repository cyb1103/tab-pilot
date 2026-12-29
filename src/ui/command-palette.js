import { t } from './i18n.js';
import { createIcon } from './icons.js';

export async function showCommandPalette(api, doc, view, windowId, openSettings, collapseInactive) {
  const palette = doc.getElementById('commandPalette');
  const input = doc.getElementById('commandSearch');
  const list = doc.getElementById('commandList');
  const empty = doc.getElementById('commandEmpty');
  const status = doc.getElementById('status');
  doc.getElementById('popupHeader').hidden = true;
  doc.getElementById('commandTitle').textContent = t('命令面板');
  doc.title = 'LogicTab · ' + t('命令面板');
  doc.getElementById('commandHelp').textContent = t('↑ ↓ 选择　Enter 执行　Esc 关闭');
  const close = doc.getElementById('closeCommands');
  close.setAttribute('aria-label', t('关闭'));
  close.addEventListener('click', () => view.close());
  input.placeholder = t('搜索标签页标题、网址或操作');
  input.setAttribute('aria-label', input.placeholder);
  empty.textContent = t('没有匹配的标签页或操作。');
  status.hidden = true;
  palette.hidden = false;
  doc.body.classList.add('palette');
  input.focus();

  let selected;
  let visible = [];
  let busy = false;
  const select = row => {
    selected?.setAttribute('aria-selected', 'false');
    selected = row;
    if (!row) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  };
  doc.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      view.close();
      return;
    }
    if (event.target !== input || !selected) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      selected.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      select(visible[(visible.indexOf(selected) + step + visible.length) % visible.length]);
    }
  });

  const rows = [];
  function group(label) {
    const section = doc.createElement('div');
    section.setAttribute('role', 'group');
    section.setAttribute('aria-label', label);
    const heading = doc.createElement('h2');
    heading.setAttribute('aria-hidden', 'true');
    heading.textContent = label;
    section.append(heading);
    list.append(section);
    return section;
  }
  function add(section, icon, title, run, url = '') {
    const row = doc.createElement('div');
    row.id = 'command-' + rows.length;
    row.setAttribute('role', 'option');
    const text = doc.createElement('span');
    text.textContent = title || url;
    if (url && title && title !== url) {
      const address = doc.createElement('small');
      address.textContent = url;
      text.append(address);
    }
    row.append(createIcon(icon, '', doc), text);
    row.addEventListener('mousedown', event => event.preventDefault());
    row.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try { await run(); }
      finally { busy = false; }
    });
    rows.push({ row, search: (title + '\n' + url).toLowerCase() });
    section.append(row);
  }
  const actions = group(t('快捷操作'));
  add(actions, 'settings', t('设置'), openSettings);
  add(actions, 'collapse-all', t('折叠非活动标签页群组'), collapseInactive);
  const tabs = group(t('当前窗口'));
  const windowTabs = await api.tabs.query({ windowId }).catch(() => {
    status.hidden = false;
    status.className = 'error';
    status.textContent = t('无法读取当前窗口的标签页信息，请重试');
    return [];
  });
  for (const tab of windowTabs) {
    const url = (tab.url || tab.pendingUrl || '').replace(/^(https?:\/\/)[^/?#]*@/i, '$1');
    add(tabs, 'tab', tab.title || '', async () => {
      try {
        const current = await api.tabs.get(tab.id);
        if (current.windowId !== windowId) throw new Error('Tab moved');
        await api.tabs.update(tab.id, { active: true });
        await api.windows.update(windowId, { focused: true });
        view.close();
      } catch {
        status.hidden = false;
        status.className = 'error';
        status.textContent = t('标签页已变化或无法切换，请重新打开面板。');
        input.focus();
      }
    }, url);
  }
  const filter = () => {
    const query = input.value.trim().toLowerCase();
    visible = [];
    for (const { row, search } of rows) {
      row.hidden = !search.includes(query);
      if (!row.hidden) visible.push(row);
    }
    for (const section of [actions, tabs]) section.hidden = !section.querySelector('[role=option]:not([hidden])');
    empty.hidden = visible.length > 0;
    list.scrollTop = 0;
    select(visible[0]);
  };
  input.addEventListener('input', filter);
  filter();
}
