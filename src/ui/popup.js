import { TOOLBAR_ACTIONS } from '../core/toolbar-actions.js';
import { match } from '../core/rules.js';
import { startQuickRename } from './quick-rename.js';
import { showDuplicateTabs } from './duplicate-tabs.js';
import { showCommandPalette } from './command-palette.js';
import browser from '../platform/browser.js';
import { loadConfig } from '../app/store.js';
import { openWorkspaces } from '../app/workspaces.js';
import { applyI18n, resolveLanguage, setLanguage, t } from './i18n.js';
import { toolbarFeedback } from '../core/toolbar-feedback.js';

async function openCurrentRule(api, windowId, rules) {
  const tabs = await api.tabs.query({});
  const active = tabs.find(tab => tab.windowId === windowId && tab.active);
  const hit = /^https?:\/\//i.test(active?.url || active?.pendingUrl || '') && match(active, rules);
  if (!hit) return false;
  const page = api.runtime.getURL('src/ui/options.html');
  const url = page + '#rule=' + encodeURIComponent(hit.ruleId);
  const editors = tabs.filter(tab => tab.incognito === active.incognito && tab.url?.split('#')[0] === page);
  const editor = editors.find(tab => tab.windowId === windowId) || editors[0];
  if (editor) {
    // 只切换片段，让已打开的配置页保留内存中的草稿。
    await api.tabs.update(editor.id, { url, active: true });
    if (editor.windowId !== windowId) await api.windows.update(editor.windowId, { focused: true });
  } else {
    await api.tabs.create({ windowId, url });
  }
  return true;
}

/** popup 负责展示，耗时动作由后台执行；后续可在面板内扩展操作。 */
export async function startPopup(api = browser, doc = document, view = window, readConfig = loadConfig) {
  const panel = doc.getElementById('panel');
  const status = doc.getElementById('status');
  const settings = doc.getElementById('settings');
  let language = 'en';
  let showActionResult = true;
  let interacted = false;
  let fadeTimer;
  let closeTimer;
  const cancelClose = () => {
    interacted = true;
    view.clearTimeout(fadeTimer);
    view.clearTimeout(closeTimer);
    panel.classList.remove('fading');
  };
  const closeAfterResult = () => {
    if (interacted) return;
    fadeTimer = view.setTimeout(() => {
      panel.classList.add('fading');
      closeTimer = view.setTimeout(() => view.close(), 300);
    }, 3000);
  };
  const showFailure = () => {
    if (!showActionResult) { view.close(); return; }
    status.hidden = false;
    status.textContent = toolbarFeedback({}, language, true);
    status.className = 'error';
    closeAfterResult();
  };
  // 用户操作面板时保持打开，为设置入口和后续交互留出时间。
  settings.addEventListener('pointerenter', cancelClose);
  panel.addEventListener('keydown', cancelClose);
  const openSettings = async () => {
    cancelClose();
    try {
      await api.runtime.openOptionsPage();
      view.close();
    } catch {
      status.hidden = false;
      status.textContent = t('无法打开设置，请重试。');
      status.className = 'error';
    }
  };
  settings.addEventListener('click', openSettings);
  try {
    const { config } = await readConfig();
    showActionResult = config.showActionResult !== false;
    status.hidden = !showActionResult;
    language = resolveLanguage(config.language);
    setLanguage(language);
    doc.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
    doc.title = t('LogicTab 操作');
    settings.textContent = t('设置');
    status.textContent = t('正在执行…');
    const commandWindow = view.location?.search.match(/^\?commands=(\d+)$/);
    const current = commandWindow ? { id: Number(commandWindow[1]) } : await api.windows.getCurrent();
    const workspaces = doc.getElementById('workspaces');
    if (workspaces && !commandWindow) {
      workspaces.textContent = t('工作区');
      workspaces.disabled = current.incognito || current.type !== 'normal';
      if (workspaces.disabled) workspaces.title = t('工作区仅适用于非隐私普通窗口。');
      workspaces.addEventListener('pointerenter', cancelClose);
      workspaces.addEventListener('click', async () => {
        cancelClose();
        try {
          await openWorkspaces(current.id);
          view.close();
        } catch {
          status.hidden = false;
          status.className = 'error';
          status.textContent = t('无法打开工作区，请重试。');
        }
      });
    }
    const executeToolbar = async requestedAction => {
      status.hidden = !showActionResult;
      status.textContent = t('正在执行…');
      const response = await api.runtime.sendMessage({ type: 'toolbar-execute', windowId: current.id,
        ...(requestedAction === undefined ? {} : { action: requestedAction }) });
      if (!showActionResult) { view.close(); return; }
      if (!response || typeof response.text !== 'string') throw new Error('No result');
      status.textContent = response.text;
      status.className = response.ok ? '' : 'error';
      closeAfterResult();
    };
    const openCommands = () => showCommandPalette(api, doc, view, current.id, openSettings, async () => {
      doc.getElementById('commandPalette').hidden = true;
      doc.getElementById('popupHeader').hidden = false;
      interacted = false;
      try { await executeToolbar('syncCollapseInactive'); }
      catch { showFailure(); }
    });
    if (commandWindow) {
      if (workspaces) workspaces.hidden = true;
      doc.body.classList.add('detached');
      await openCommands();
      return;
    }
    const rename = await api.runtime.sendMessage({ type: 'quick-rename-pending', windowId: current.id });
    if (rename?.tabId !== undefined) {
      cancelClose();
      await startQuickRename(api, doc, view, rename, config);
      return;
    }
    if (rename?.ok === false) throw new Error('Rename request failed');
    const pending = await api.runtime.sendMessage({ type: 'manual-group-pending', windowId: current.id });
    if (pending?.id) {
      cancelClose();
      status.hidden = false;
      const form = doc.getElementById('ruleForm');
      const input = doc.getElementById('pattern');
      const add = doc.getElementById('addPattern');
      const cancel = doc.getElementById('cancelPattern');
      form.hidden = false;
      doc.getElementById('question').textContent = t('是否将该网站加入“{name}”的匹配规则？').replace('{name}', () => pending.name);
      // 名称通过 textContent 写入，避免用户规则组名被当作 HTML。
      doc.getElementById('patternLabel').textContent = t('匹配地址');
      input.value = pending.pattern;
      input.setAttribute('aria-describedby', 'question');
      add.textContent = t('加入规则组');
      cancel.textContent = t('取消');
      status.textContent = '';
      let busy = false;
      const submit = async (event, adding) => {
        event.preventDefault();
        if (busy) return;
        busy = true;
        add.disabled = cancel.disabled = true;
        try {
          const response = await api.runtime.sendMessage({
            type: adding ? 'manual-group-add' : 'manual-group-cancel',
            windowId: current.id, id: pending.id, input: input.value
          });
          if (!response?.ok) {
            const messages = {
              'invalid-pattern': '请输入有效的匹配地址。',
              stale: '页面或标签页群组已变化，请关闭后重新操作。'
            };
            status.textContent = t(messages[response?.reason] || '保存失败，请重试。');
            status.className = 'error';
            return;
          }
          if (!adding) { view.close(); return; }
          form.hidden = true;
          status.textContent = t(response.syncFailed ? '规则已保存，但同步失败，请稍后重试同步。' : '已加入匹配规则。');
          status.className = '';
          fadeTimer = view.setTimeout(() => {
            panel.classList.add('fading');
            closeTimer = view.setTimeout(() => view.close(), 300);
          }, 3000);
        } catch {
          status.textContent = t('保存失败，请重试。');
          status.className = 'error';
        } finally {
          busy = false;
          add.disabled = cancel.disabled = false;
        }
      };
      form.addEventListener('submit', event => submit(event, true));
      cancel.addEventListener('click', event => submit(event, false));
      input.focus();
      return;
    }
    if (pending?.ok === false) throw new Error('Pending request failed');
    const execute = async requestedAction => {
      const action = requestedAction ?? config.clickAction;
      if (action === 'findDuplicateTabs') {
        cancelClose();
        await showDuplicateTabs(api, doc, view, current.id);
        return;
      }
      if (action === 'renameTab') {
        cancelClose();
        const request = await api.runtime.sendMessage({ type: 'quick-rename-active', windowId: current.id });
        if (!request?.ok) {
          // 无法重命名的页面保留错误信息和关闭入口，不误执行同步。
          await startQuickRename(api, doc, view, { ok: false }, config);
          return;
        }
        await startQuickRename(api, doc, view, request, config);
        return;
      }
      await executeToolbar(requestedAction);
    };
    if (config.clickAction === 'actionMenu') {
      cancelClose();
      status.hidden = true;
      const menu = doc.getElementById('actionMenu');
      applyI18n(menu);
      menu.hidden = false;
      let busy = false;
      doc.getElementById('showCommands')?.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        menu.hidden = true;
        try { await openCommands(); }
        catch { showFailure(); }
      });
      doc.getElementById('currentRule')?.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        try {
          if (await openCurrentRule(api, current.id, config.rules)) {
            view.close();
            return;
          }
          status.hidden = false;
          status.className = '';
          status.textContent = t('当前页面没有匹配的已启用规则组。');
        } catch {
          status.hidden = false;
          status.className = 'error';
          status.textContent = t('无法打开设置，请重试。');
        } finally { busy = false; }
      });
      for (const [action, label] of TOOLBAR_ACTIONS) {
        if (action === 'actionMenu') continue;
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = t(label);
        if (action === 'groupByDomain') button.title = t('仅整理当前窗口中未固定、未分组的网页。同一主机名至少有两个标签页才建组，子域名分开，不创建规则。');
        if (action === 'organizeByRules') button.title = t('按规则对指定群组的标签页进行整理，可能会跨群组移动标签页，不满足所在群组规则的标签页将被移出群组；其他手动群组保持原状。');
        button.addEventListener('click', async () => {
          if (busy) return;
          busy = true;
          menu.hidden = true;
          interacted = false;
          try { await execute(action); }
          catch { showFailure(); }
        });
        menu.appendChild(button);
      }
      return;
    }
    await execute();
  } catch {
    showFailure();
  }
}

if (typeof document !== 'undefined') startPopup();
