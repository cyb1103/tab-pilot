import browser from '../platform/browser.js';
import { titleRulePrompt, parseTitleRuleFragment } from '../core/ai-title-rules.js';
import { t, getLanguage } from './i18n.js';
import { ruleMatchesUrl } from '../core/rules.js';

/** 人工复制提示词及回填 JSON，所有信息仅在本地生成。 */
export function openTitleRuleDialog(rule, onApply) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-title-dialog';
  const header = document.createElement('div');
  header.className = 'ai-title-header';
  const heading = document.createElement('h2');
  heading.id = 'ai-title-heading';
  heading.textContent = t('让 AI 帮我写…');
  dialog.setAttribute('aria-labelledby', heading.id);
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = t('关闭');
  close.addEventListener('click', () => dialog.close());
  header.append(heading, close);
  const instructions = document.createElement('p');
  instructions.className = 'hint small';
  instructions.textContent = t('可以直接把左侧提示词复制给 AI，让它引导你描述需求；也可以先在末尾写下想法。把生成的 JSON 贴到右侧，再选择覆盖或合并。合并会追加到现有规则末尾，最后保存并同步即可。');
  const includeLabel = document.createElement('label');
  includeLabel.className = 'field ai-title-tab-scope';
  const include = document.createElement('select');
  include.className = 'ai-title-tab-select';
  include.setAttribute('aria-label', t('标签页信息'));
  for (const [value, label] of [
    ['none', '不带标签页信息'], ['group', '带当前规则组的标签页信息'], ['all', '带当前窗口全部标签页信息']
  ]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = t(label);
    option.disabled = value === 'group' && !Array.isArray(rule.patterns);
    include.append(option);
  }
  include.value = 'none';
  includeLabel.append(include);
  const privacyTip = document.createElement('p');
  privacyTip.className = 'hint small ai-title-privacy-tip';
  privacyTip.textContent = t('小提示：左侧内容可以自由编辑。分享给 AI 前，可以按需隐藏标题、URL、规则和测试用例中的个人信息。');
  const columns = document.createElement('div');
  columns.className = 'ai-title-columns';
  const field = (label, className) => {
    const wrap = document.createElement('label');
    wrap.className = 'field';
    wrap.append(document.createTextNode(t(label)));
    const input = document.createElement('textarea');
    input.className = className;
    input.spellcheck = false;
    input.setAttribute('aria-label', t(label));
    wrap.append(input);
    columns.append(wrap);
    return input;
  };
  const prompt = field('提示词（可编辑）', 'ai-title-prompt');
  const response = field('粘贴 AI 生成的规则 JSON', 'ai-title-response');
  prompt.value = titleRulePrompt(rule, [], getLanguage());
  response.placeholder = '{ "rules": [...], "testCases": [...] }';
  const status = document.createElement('p');
  status.className = 'hint small ai-title-status';
  status.setAttribute('role', 'status');
  const showStatus = (text, error = false) => {
    status.textContent = t(text);
    status.className = `hint small ai-title-status${error ? ' error' : ''}`;
  };
  let sequence = 0;
  include.addEventListener('change', async () => {
    const current = ++sequence;
    const scope = include.value;
    prompt.value = titleRulePrompt(rule, [], getLanguage());
    showStatus('');
    if (scope === 'none') return;
    try {
      const tabs = await browser.tabs.query({ currentWindow: true });
      if (current !== sequence || !dialog.open) return;
      const selected = scope === 'group' ? tabs.filter(tab => ruleMatchesUrl(rule, tab.url || tab.pendingUrl || '')) : tabs;
      prompt.value = titleRulePrompt(rule, selected, getLanguage());
      showStatus('');
    } catch {
      if (current !== sequence || !dialog.open) return;
      include.value = 'none';
      showStatus('无法读取当前窗口的标签页信息，请重试', true);
    }
  });
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = t('复制提示词');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(prompt.value);
      showStatus('提示词已复制');
    } catch { showStatus('复制失败，请手动选择左侧文本复制', true); }
  });
  const footer = document.createElement('div');
  footer.className = 'ai-title-footer';
  copy.className = 'ai-title-copy';
  footer.append(copy);
  for (const merge of [false, true]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = t(merge ? '合并到现有规则' : '覆盖现有规则');
    if (merge) button.className = 'primary';
    button.addEventListener('click', () => {
      try {
        const fragment = parseTitleRuleFragment(response.value);
        if (!merge && !window.confirm(t('将覆盖当前的全部重命名规则。确定继续吗？'))) return;
        onApply(fragment, merge);
        dialog.close();
      } catch (error) { showStatus(error.message, true); }
    });
    footer.append(button);
  }
  dialog.append(header, instructions, includeLabel, privacyTip, columns, status, footer);
  dialog.addEventListener('close', () => { ++sequence; dialog.remove(); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  prompt.focus();
  return dialog;
}
