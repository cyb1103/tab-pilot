import browser from '../platform/browser.js';
import { colorHexOf, loadConfig } from '../app/store.js';
import { listSnapshots, saveSnapshot, SNAPSHOT_PREFIX } from '../app/workspace-snapshots.js';
import { isNameplate, nameWorkspace, openWorkspaces, readWorkspace, removeNameplate } from '../app/workspaces.js';
import { applyI18n, resolveLanguage, setLanguage, t } from './i18n.js';
import { createIcon } from './icons.js';

const $ = id => document.getElementById(id);
function showStatus(message, error = false) {
  $('status').className = error ? 'error' : '';
  $('status').textContent = t(message);
}
const showError = message => showStatus(message, true);

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function tabButton(tab) {
  const url = tab.pendingUrl || tab.url || '';
  const button = element('button', '', 'tab');
  button.title = url;
  button.append(element('span', tab.title || url));
  if (tab.pinned) button.append(element('span', t('已固定'), 'pinned'));
  let site = '';
  try {
    const address = new URL(url);
    site = /^https?:$/.test(address.protocol) ? address.host : address.protocol.slice(0, -1);
  } catch { /* 标签刚创建时可能没有网址。 */ }
  button.append(element('small', site), createIcon('chevron-right'));
  button.addEventListener('click', async () => {
    try {
      const current = await browser.tabs.get(tab.id);
      if (current.incognito || current.windowId !== tab.windowId) throw new Error('Tab moved');
      await browser.tabs.update(tab.id, { active: true });
    } catch {
      showError('标签页已变化或无法切换。');
    }
  });
  return button;
}

function renderGroups({ tabs, groups }, currentId, config) {
  const byGroup = new Map();
  for (const tab of tabs) {
    if (tab.id === currentId || isNameplate(tab)) continue;
    if (!byGroup.has(tab.groupId)) byGroup.set(tab.groupId, []);
    byGroup.get(tab.groupId).push(tab);
  }
  const list = $('groups');
  list.replaceChildren();
  if (!byGroup.size) list.append(element('p', t('当前窗口没有其他标签页。')));
  for (const [id, members] of byGroup) {
    const group = groups.find(item => item.id === id);
    const card = element('section', '', 'card');
    const heading = element('div', '', 'heading row');
    const dot = element('span', '', 'dot');
    if (group) dot.style.background = colorHexOf(group, config.colorTheme, config.customColorThemes);
    const title = group ? group.title || t('未命名标签组') : t('未分组');
    heading.append(dot, element('h3', title), element('small', members.length, 'count'));
    if (group?.collapsed) heading.append(element('small', t('已折叠')));
    card.append(heading, ...members.map(tabButton));
    list.append(card);
  }
}

async function start() {
  const { config } = await loadConfig();
  setLanguage(resolveLanguage(config.language));
  applyI18n();
  const current = await browser.tabs.getCurrent();
  if (!current || current.incognito || (await browser.windows.get(current.windowId)).type !== 'normal') {
    showError('工作区仅适用于非隐私普通窗口。');
    return;
  }
  if (isNameplate(current)) {
    document.title = t('工作区铭牌');
    $('nameplate').hidden = false;
    async function showName() {
      const tab = await browser.tabs.getCurrent();
      const { group } = await readWorkspace(tab.windowId);
      $('plateTitle').textContent = group?.title || t('工作区铭牌');
    }
    browser.tabs.onActivated.addListener(({ tabId }) => {
      if (tabId === current.id) showName().catch(loadFailed);
    });
    if (current.active) await showName();
    $('open').onclick = async () => {
      try {
        const tab = await browser.tabs.getCurrent();
        await openWorkspaces(tab.windowId);
        const { group } = await readWorkspace(tab.windowId);
        if (group) await browser.tabGroups.update(group.id, { collapsed: true });
      } catch {
        showError('无法打开工作区，请重试。');
      }
    };
    return;
  }

  let state;
  let editing = false;
  function renderName() {
    const name = state.group?.title || '';
    $('name').textContent = name;
    $('titleRow').hidden = editing || !name;
    $('notice').hidden = $('titleRow').hidden;
    $('editor').hidden = !editing && Boolean(name);
    $('cancel').hidden = !name;
    $('submit').textContent = t(name ? '保存' : '创建工作区');
    document.title = [name, t('LogicTab 工作区')].filter(Boolean).join(' · ');
  }
  async function refresh() {
    const tab = await browser.tabs.getCurrent();
    state = await readWorkspace(tab.windowId);
    renderName();
    renderGroups(state, tab.id, config);
    $('workspace').hidden = false;
  }

  async function update(operation, failure = '无法更新工作区，请重试。') {
    if ($('workspace').inert) return;
    $('workspace').inert = true;
    $('status').textContent = '';
    try {
      await operation();
      await refresh().catch(loadFailed);
    } catch {
      showError(failure);
    } finally {
      $('workspace').inert = false;
    }
  }
  $('rename').onclick = () => {
    editing = true;
    renderName();
    $('input').value = state.group.title;
    $('input').select();
  };
  $('cancel').onclick = () => {
    editing = false;
    renderName();
  };
  $('editor').onsubmit = event => {
    event.preventDefault();
    const name = $('input').value.trim();
    if (name) update(async () => {
      await nameWorkspace((await browser.tabs.getCurrent()).windowId, name);
      editing = false;
      $('input').value = '';
    });
  };
  $('remove').onclick = () => update(async () => {
    const tab = await browser.tabs.getCurrent();
    await removeNameplate(tab.windowId, state.marker.id);
    $('input').value = '';
  });
  $('save').onclick = () => update(async () => {
    const count = await saveSnapshot((await browser.tabs.getCurrent()).windowId);
    if (count) showStatus('快照已保存在本机。');
    else showError('当前窗口没有可保存的 HTTP(S) 网页。');
  }, '快照保存失败，请检查可用空间和工作区名称。');

  async function restore(key) {
    showStatus('正在新窗口中恢复快照…');
    const result = await browser.runtime.sendMessage({ type: 'workspace-restore', key });
    if (!result || result.error) throw new Error('Restore failed');
    if (result.skipped || result.failedGroups) {
      showError(t('已打开 {opened} 个网页，跳过 {skipped} 个，{failed} 个标签组恢复失败。')
        .replace('{opened}', result.opened).replace('{skipped}', result.skipped).replace('{failed}', result.failedGroups));
    } else {
      showStatus('已在新窗口恢复快照。');
    }
  }

  const dateFormat = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'medium' });
  async function renderSnapshots() {
    const snapshots = await listSnapshots();
    const list = $('snapshots');
    list.replaceChildren();
    if (!snapshots.length) list.append(element('p', t('暂无快照。'), 'card'));
    for (const { key, name, savedAt, count } of snapshots) {
      const card = element('section', '', 'card snapshot');
      const total = count === 1 ? t('1 个标签页') : t('{n} 个标签页').replace('{n}', count);
      const info = [dateFormat.format(savedAt), total].join(' · ');
      const buttons = element('div', '', 'row');
      const open = element('button', t('在新窗口打开'), 'restore');
      open.onclick = () => update(() => restore(key), '快照恢复失败，请检查快照和新窗口。');
      const remove = element('button', t('删除'), 'quiet');
      remove.onclick = () => {
        if (confirm(t('要删除“{name}”的这份本机快照吗？删除后无法恢复。').replace('{name}', () => name))) {
          update(() => browser.storage.local.remove(key), '快照删除失败，请重试。');
        }
      };
      buttons.append(open, remove);
      card.append(element('h3', name), element('p', info), buttons);
      list.append(card);
    }
  }

  await refresh();
  const refreshSnapshots = () => renderSnapshots().catch(() => showError('无法读取本机快照，请重试。'));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some(key => key.startsWith(SNAPSHOT_PREFIX))) refreshSnapshots();
  });
  await refreshSnapshots();
  let timer;
  function scheduleRefresh() {
    if (document.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(loadFailed), 120);
  }
  document.addEventListener('visibilitychange', scheduleRefresh);
  window.addEventListener('focus', scheduleRefresh);
  for (const event of [browser.tabs.onCreated, browser.tabGroups.onUpdated, browser.tabGroups.onMoved]) {
    event.addListener(item => {
      if (item.windowId === state.windowId) scheduleRefresh();
    });
  }
  for (const event of [browser.tabs.onRemoved, browser.tabs.onMoved, browser.tabs.onAttached, browser.tabs.onDetached]) {
    event.addListener((id, info) => {
      const windowId = info.windowId ?? info.newWindowId ?? info.oldWindowId;
      if (id === current.id || windowId === state.windowId) scheduleRefresh();
    });
  }
  browser.tabs.onUpdated.addListener((id, change, tab) => {
    if (id !== current.id && tab.windowId === state.windowId &&
        ['title', 'url', 'groupId', 'pinned'].some(key => key in change)) scheduleRefresh();
  });
}

const loadFailed = () => showError('无法读取工作区，请刷新页面重试。');
start().catch(loadFailed);
