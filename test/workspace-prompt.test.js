import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkspacePrompt, updatePromptPreference } from '../src/core/edge-workspace-export.js';
import { GROUP_COLORS } from '../src/core/group-colors.js';

const tab = { title: 'Project "A"', url: 'https://example.org/?account=secret#project', groupId: 7 };
const windows = [
  { windowId: 1, groups: [{ id: 7, title: 'Work', color: 'blue' }], tabs: [tab, { ...tab }] },
  { windowId: 2, groups: [], tabs: [{ ...tab, groupId: null }] }
];

for (const language of ['zh', 'en']) {
  test(`配置提示词保留窗口、群组归属、重复页和完整网址（${language}）`, () => {
    const prompt = buildWorkspacePrompt(windows, language);
    const paragraphs = prompt.split('\n\n');
    assert.deepEqual(JSON.parse(paragraphs.pop()), { windows });
    const instructions = paragraphs.join('\n');
    assert.match(instructions, language === 'zh' ? /等我确认方案后再输出 JSON/ : /confirm the plan before producing JSON/);
    for (const field of ['schemaVersion', 'rules', 'id', 'name', 'patterns', 'tabGroup', 'note', 'highlight', 'titleRule']) {
      assert.ok(instructions.includes(field), field);
    }
    assert.ok(instructions.includes(GROUP_COLORS.join(', ')));
    assert.doesNotMatch(instructions, /配色偏好|高亮偏好|Color preference|Highlight preference/);
  });

  test(`配色和高亮可独立切换，保留手动脱敏后的内容（${language}）`, () => {
    const base = buildWorkspacePrompt(windows, language).replaceAll('?account=secret', '') + '\n\nMy notes';
    const toggle = (text, preference, checked) => updatePromptPreference(text, preference, checked, language);
    const color = toggle(base, 'contrast', true);
    const both = toggle(color, 'highlight', true);
    assert.match(color, language === 'zh' ? /生产用 orange、测试用 blue/ : /orange for production and blue for test/);
    assert.match(both, /border\.sides.+banner\.positions/);
    assert.equal(toggle(both, 'highlight', true), both);
    assert.equal(toggle(both, 'highlight', false), color);
    const highlight = toggle(both, 'contrast', false);
    assert.equal(highlight, toggle(base, 'highlight', true));
    assert.doesNotMatch(highlight, /account=secret|配色偏好|Color preference/);
    assert.equal(toggle(highlight, 'highlight', false), base);
  });
}
