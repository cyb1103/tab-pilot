import browser from '../platform/browser.js';
import { loadConfig } from '../app/store.js';
import { isNameplate, nameWorkspace, openWorkspaces, readWorkspace, removeNameplate } from '../app/workspaces.js';
import { applyI18n, resolveLanguage, setLanguage, t } from './i18n.js';

const $ = id => document.getElementById(id);
function showError(message) {
  $('status').className = 'error';
  $('status').textContent = t(message);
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
    $('editor').hidden = !editing && Boolean(name);
    $('cancel').hidden = !name;
    $('submit').textContent = t(name ? '保存' : '创建工作区');
    document.title = [name, t('LogicTab 工作区')].filter(Boolean).join(' · ');
  }
  async function refresh() {
    const tab = await browser.tabs.getCurrent();
    state = await readWorkspace(tab.windowId);
    renderName();
    $('workspace').hidden = false;
  }

  async function update(operation) {
    if ($('workspace').inert) return;
    $('workspace').inert = true;
    $('status').textContent = '';
    try {
      await operation();
      await refresh().catch(loadFailed);
    } catch {
      showError('无法更新工作区，请重试。');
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

  await refresh();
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
