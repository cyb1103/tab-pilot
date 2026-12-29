import browser from '../platform/browser.js';
import { CLICK_ACTIONS, loadConfig } from '../app/store.js';
import { buildConfigPrompt, updatePromptConfig } from '../core/ai-config-prompt.js';
import { applyI18n, getLanguage, t } from './i18n.js';

async function snapshotTab(tab) {
  const url = tab.url || tab.pendingUrl;
  const info = { title: tab.title || '', url, groupId: tab.groupId >= 0 ? tab.groupId : null };
  if (!Number.isInteger(tab.id) || !/^https?:\/\//i.test(url)) return info;
  try {
    const context = await browser.tabs.sendMessage(tab.id, { type: 'logictab:title-context' }, { frameId: 0 });
    if (context?.url === url && typeof context.currentTitle === 'string') {
      info.title = context.currentTitle;
      if (typeof context.title === 'string' && context.title !== context.currentTitle) {
        info.originalTitle = context.title;
      }
    }
  } catch { /* 未注入或正在导航时保留浏览器提供的标题。 */ }
  return info;
}

export async function openAiConfigDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-title-dialog';
  dialog.setAttribute('aria-labelledby', 'ai-config-heading');
  dialog.innerHTML = `
    <div class="ai-title-header">
      <h2 id="ai-config-heading">从已打开的标签页生成配置</h2>
      <form method="dialog"><button type="submit">关闭</button></form>
    </div>
    <p class="hint small">包含所有已打开的普通窗口及其原生标签组。</p>
    <div class="detail-row">
      <label><input type="checkbox" disabled> 提供现有配置</label>
    </div>
    <label class="field">提示词（可编辑）
      <textarea rows="18" spellcheck="false" disabled></textarea>
    </label>
    <p class="hint small ai-title-status" role="status">正在读取标签页和标签组…</p>
    <p class="hint small">提示词在本机生成。复制给 AI 前，请检查网页标题、网址及配置中的敏感信息。</p>
    <div class="ai-title-footer"><button type="button" class="primary" disabled>复制提示词</button></div>`;
  document.body.append(dialog);
  applyI18n(dialog);
  const prompt = dialog.querySelector('textarea');
  const copy = dialog.querySelector('.ai-title-footer button');
  const status = dialog.querySelector('[role="status"]');
  const includeConfig = dialog.querySelector('input[type="checkbox"]');
  const language = getLanguage();
  let tabSummary = '';

  prompt.addEventListener('input', () => { copy.disabled = includeConfig.disabled || !prompt.value.trim(); });
  includeConfig.addEventListener('change', async () => {
    if (!includeConfig.checked) {
      prompt.value = updatePromptConfig(prompt.value, null, language);
      copy.disabled = !prompt.value.trim();
      status.textContent = tabSummary;
      return;
    }
    includeConfig.disabled = true;
    copy.disabled = true;
    try {
      const { config, errors } = await loadConfig();
      if (!dialog.open) return;
      if (errors) throw new Error('Invalid configuration');
      prompt.value = updatePromptConfig(prompt.value, config, language);
      status.textContent = t('已附带现有配置');
    } catch {
      if (!dialog.open) return;
      includeConfig.checked = false;
      status.textContent = t('无法读取现有配置，请重试。');
    } finally {
      if (dialog.open) {
        includeConfig.disabled = false;
        copy.disabled = !prompt.value.trim();
      }
    }
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(prompt.value);
      status.textContent = t('提示词已复制');
    } catch {
      prompt.focus();
      prompt.select();
      status.textContent = t('请手动复制已选中的提示词。');
    }
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();

  try {
    const [windows, groups] = await Promise.all([
      browser.windows.getAll({ populate: true, windowTypes: ['normal'] }),
      browser.tabGroups.query({})
    ]);
    if (!dialog.open) return;
    // 【假设】窗口和标签组可辅助推断分类。只保留浏览器报告的归属和重复打开的网页。
    const snapshot = await Promise.all(windows.filter(win => !win.incognito).map(async win => ({
      windowId: win.id,
      groups: groups.filter(group => group.windowId === win.id).map(group => ({
        id: group.id, title: group.title || '', color: group.color
      })),
      tabs: await Promise.all(win.tabs.filter(tab => tab.url || tab.pendingUrl).map(snapshotTab))
    })));
    if (!dialog.open) return;
    const tabCount = snapshot.reduce((count, win) => count + win.tabs.length, 0);
    prompt.value = buildConfigPrompt(snapshot, language, CLICK_ACTIONS);
    prompt.disabled = false;
    includeConfig.disabled = false;
    copy.disabled = false;
    tabSummary = tabCount
      ? t('窗口') + ' ' + snapshot.length + ' · ' + t('标签页') + ' ' + tabCount
      : t('没有可读取的标签页。');
    status.textContent = tabSummary;
  } catch {
    if (!dialog.open) return;
    status.textContent = t('无法读取窗口或标签组，请关闭弹窗后重试。');
    status.classList.add('error');
  }
}
