import browser from '../platform/browser.js';
import { buildWorkspacePrompt, updatePromptPreference } from '../core/edge-workspace-export.js';
import { applyI18n, getLanguage, t } from './i18n.js';

export async function openEdgeWorkspaceDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-title-dialog';
  dialog.setAttribute('aria-labelledby', 'edge-workspaces-heading');
  dialog.innerHTML = `
    <div class="ai-title-header">
      <h2 id="edge-workspaces-heading">从已打开的标签页生成配置</h2>
      <form method="dialog"><button type="submit">关闭</button></form>
    </div>
    <p class="hint small">包含所有已打开的普通窗口及其原生标签组。</p>
    <div class="detail-row">
      <label><input type="checkbox" value="contrast" disabled> 同一业务的不同环境使用高对比色</label>
      <label><input type="checkbox" value="highlight" disabled> 为新规则组启用页面内标识</label>
    </div>
    <label class="field">提示词（可编辑）
      <textarea rows="18" spellcheck="false" disabled></textarea>
    </label>
    <p class="hint small ai-title-status" role="status">正在读取标签页和标签组…</p>
    <p class="hint small">提示词包含网页标题和完整网址，仅在本机生成。复制给 AI 前，请删去账号、跟踪参数等敏感信息。</p>
    <div class="ai-title-footer"><button type="button" class="primary" disabled>复制提示词</button></div>`;
  document.body.append(dialog);
  applyI18n(dialog);
  const prompt = dialog.querySelector('textarea');
  const copy = dialog.querySelector('.ai-title-footer button');
  const status = dialog.querySelector('[role="status"]');
  const preferences = dialog.querySelectorAll('input[type="checkbox"]');

  prompt.addEventListener('input', () => { copy.disabled = !prompt.value.trim(); });
  for (const option of preferences) {
    option.addEventListener('change', () => {
      prompt.value = updatePromptPreference(prompt.value, option.value, option.checked, getLanguage());
      copy.disabled = !prompt.value.trim();
    });
  }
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
    const snapshot = windows.filter(win => !win.incognito).map(win => ({
      windowId: win.id,
      groups: groups.filter(group => group.windowId === win.id).map(group => ({
        id: group.id, title: group.title || '', color: group.color
      })),
      tabs: win.tabs.filter(tab => tab.url || tab.pendingUrl).map(tab => ({
        title: tab.title || '', url: tab.url || tab.pendingUrl,
        groupId: tab.groupId >= 0 ? tab.groupId : null
      }))
    }));
    const tabCount = snapshot.reduce((count, win) => count + win.tabs.length, 0);
    if (!tabCount) {
      status.textContent = t('没有可读取的标签页。');
      return;
    }
    prompt.value = buildWorkspacePrompt(snapshot, getLanguage());
    prompt.disabled = false;
    for (const option of preferences) option.disabled = false;
    copy.disabled = false;
    status.textContent = t('窗口') + ' ' + snapshot.length + ' · ' + t('标签页') + ' ' + tabCount;
  } catch {
    if (!dialog.open) return;
    status.textContent = t('无法读取窗口或标签组，请关闭弹窗后重试。');
    status.classList.add('error');
  }
}
