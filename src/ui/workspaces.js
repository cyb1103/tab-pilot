import browser from '../platform/browser.js';
import { loadConfig } from '../app/store.js';
import { listSnapshots, saveSnapshot, SNAPSHOT_PREFIX } from '../app/workspace-snapshots.js';
import { readWorkspace } from '../app/workspaces.js';
import { applyI18n, resolveLanguage, setLanguage, t } from './i18n.js';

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

async function start() {
  const { config } = await loadConfig();
  setLanguage(resolveLanguage(config.language));
  applyI18n();
  const current = await browser.tabs.getCurrent();
  if (!current || current.incognito || (await browser.windows.get(current.windowId)).type !== 'normal') {
    showError('工作区仅适用于非隐私普通窗口。');
    return;
  }
  const { group } = await readWorkspace(current.windowId);
  $('input').value = group?.title || '';
  $('workspace').hidden = false;

  async function update(operation, failure) {
    if ($('workspace').inert) return;
    $('workspace').inert = true;
    $('status').textContent = '';
    try {
      await operation();
    } catch {
      showError(failure);
    } finally {
      $('workspace').inert = false;
    }
  }
  $('editor').onsubmit = event => {
    event.preventDefault();
    update(async () => {
      const tab = await browser.tabs.getCurrent();
      const count = await saveSnapshot(tab.windowId, $('input').value);
      if (count) showStatus('快照已保存在本机。');
      else showError('当前窗口没有可保存的 HTTP(S) 网页。');
    }, '快照保存失败，请检查可用空间和快照名称。');
  };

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

  const refreshSnapshots = () => renderSnapshots().catch(() => showError('无法读取本机快照，请重试。'));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some(key => key.startsWith(SNAPSHOT_PREFIX))) refreshSnapshots();
  });
  await refreshSnapshots();
}

const loadFailed = () => showError('无法读取工作区，请刷新页面重试。');
start().catch(loadFailed);
