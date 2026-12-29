import browser from '../platform/browser.js';
import { colorHexOf, loadConfig } from '../app/store.js';
import { isNameplate, nameWorkspace, openWorkspaces, readWorkspace, removeNameplate } from '../app/workspaces.js';
import { applyI18n, resolveLanguage, setLanguage, t } from './i18n.js';
import { createIcon } from './icons.js';

const $ = id => document.getElementById(id);
const showError = message => {
  $('status').className = 'error';
  $('status').textContent = t(message);
};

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
    renderGroups(state, tab.id, config);
    $('workspace').hidden = false;
  }

  async function update(operation) {
    if ($('workspace').inert) return;
    $('workspace').inert = true;
    $('status').textContent = '';
    try {
      await operation();
      editing = false;
      $('input').value = '';
      await refresh();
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
    if (name) update(async () => nameWorkspace((await browser.tabs.getCurrent()).windowId, name));
  };
  $('remove').onclick = () => update(() => removeNameplate(state.windowId, state.marker.id));

  await refresh();
  let timer;
  function scheduleRefresh() {
    if (document.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(loadFailed), 120);
  }
  document.addEventListener('visibilitychange', scheduleRefresh);
  window.addEventListener('focus', scheduleRefresh);
  for (const event of [browser.tabs.onCreated, browser.tabs.onRemoved, browser.tabs.onMoved,
    browser.tabs.onAttached, browser.tabs.onDetached, browser.tabGroups.onUpdated, browser.tabGroups.onMoved]) {
    event.addListener(scheduleRefresh);
  }
  browser.tabs.onUpdated.addListener((id, change, tab) => {
    if (tab.windowId === state.windowId && ['title', 'url', 'groupId', 'pinned'].some(key => key in change)) scheduleRefresh();
  });
}

const loadFailed = () => showError('无法读取工作区，请刷新页面重试。');
start().catch(loadFailed);
