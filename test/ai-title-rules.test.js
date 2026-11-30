import test from 'node:test';
import assert from 'node:assert/strict';
import { titleRulePrompt, parseTitleRuleFragment, applyTitleRuleFragment } from '../src/core/ai-title-rules.js';
import { applyTitleRules } from '../src/core/title-rule.js';
const entry = () => ({ description: '工单', titlePattern: '', urlPattern: 'https://example\\.com/ticket/(\\d+).*', replacement: 'Ticket ${url.1}' });
const current = () => ({ enabled: false, rules: [entry()], testCases: [{ title: 'App', url: 'https://example.com/ticket/1' }] });

test('提示词说明实际语义、JSON转义及双源引用，标签信息仅在显式传入时包含', () => {
  const rule = { titleRule: current() };
  const prompt = titleRulePrompt(rule);
  assert.ok(prompt.includes('${url.1}'));
  assert.ok(prompt.includes('完整匹配'));
  assert.ok(prompt.includes('\\\\d+'));
  assert.ok(!prompt.includes('sensitive.example'));
  const withTabs = titleRulePrompt(rule, [{ title: 'Private page', url: 'https://sensitive.example/?token=secret', id: 99 }]);
  assert.ok(withTabs.includes('https://sensitive.example/?token=secret'));
  assert.ok(!withTabs.includes('"id": 99'));
  assert.ok(titleRulePrompt(rule, [], 'en').includes('ENTIRE title/URL'));
  assert.deepEqual(rule.titleRule, current());
});

test('需求始终放在末尾，未编辑的提示词要求 AI 先澄清而非猜测需求', () => {
  for (const language of ['zh', 'en']) {
    for (const tabs of [[], [{ title: 'Reference', url: 'https://reference.example/' }]]) {
      const prompt = titleRulePrompt({ titleRule: current() }, tabs, language);
      const requirement = language === 'en' ? '\n\nMy requirements:\n' : '\n\n我的需求：\n';
      assert.ok(prompt.lastIndexOf(requirement) > prompt.lastIndexOf('"rules"'));
      if (tabs.length) assert.ok(prompt.lastIndexOf(requirement) > prompt.indexOf('https://reference.example/'));
      assert.ok(prompt.endsWith(']'));
      assert.ok(prompt.includes(language === 'en' ? 'do not generate rules yet' : '暂时不要生成规则'));
      assert.ok(prompt.includes(language === 'en' ? 'code block labeled json' : '标记为 json 的 Markdown 代码块'));
      assert.ok(prompt.includes(language === 'en' ? 'paste it into the right-hand field of TabPilot' : '粘贴到 TabPilot 的 AI 辅助编写弹框右侧'));
    }
  }
});

test('纯JSON或完整代码围栏片段可导入并执行，覆盖和合并保留开关与测试语义', () => {
  const raw = { rules: [entry()], testCases: [{ title: 'App', url: 'https://example.com/ticket/2' }] };
  for (const text of [JSON.stringify(raw), '```json\n' + JSON.stringify(raw) + '\n```']) {
    const fragment = parseTitleRuleFragment(text);
    assert.deepEqual(fragment, raw);
    const merged = applyTitleRuleFragment(current(), fragment, true);
    assert.equal(merged.enabled, false);
    assert.equal(merged.rules.length, 2);
    assert.equal(merged.testCases.length, 2);
    const replaced = applyTitleRuleFragment(current(), fragment, false);
    assert.equal(replaced.rules.length, 1);
    assert.equal(replaced.testCases.length, 1);
    assert.equal(replaced.enabled, false);
    assert.equal(applyTitleRules({ titleRule: { ...replaced, enabled: true } }, 'App', 'https://example.com/ticket/2').result, 'Ticket 2');
  }
  assert.equal(applyTitleRuleFragment(current(), { rules: [entry()] }, false).testCases.length, 1, '省略测试用例时保留现有用例');
  assert.equal(applyTitleRuleFragment(current(), { rules: [entry()], testCases: [] }, false).testCases.length, 0);
  assert.equal(applyTitleRuleFragment(current(), { rules: [entry()], testCases: current().testCases }, true).testCases.length, 1);
});

test('拒绝无效 JSON、整份配置、残缺规则、非法正则、捕获引用和测试数据', () => {
  const invalid = ['', '{', '说明\n{}', [], {}, { rules: [] }, { rules: [entry()], enabled: true },
    { rules: [{ ...entry(), titlePattern: '', urlPattern: '' }] },
    { rules: [{ ...entry(), urlPattern: '(' }] }, { rules: [{ ...entry(), replacement: '${url.2}' }] },
    { rules: [{ ...entry(), replacement: '${title.missing}' }] },
    { rules: [{ ...entry(), titlePattern: 42 }] }, { rules: [{ pattern: '(.*)', replacement: '$1' }] },
    { rules: [null] }, { rules: [entry()], testCases: [{}] }];
  for (const raw of invalid) assert.throws(() => parseTitleRuleFragment(typeof raw === 'string' ? raw : JSON.stringify(raw)));
});

test('捕获引用检查遵循正则引擎的编号、命名组、转义及美元转义语义', () => {
  const rules = [{ ...entry(), titlePattern: '(?<name>.*)', replacement: '${title.name} ${title.1} ${url.1} ${url.0} $${title.missing}' },
    { ...entry(), titlePattern: '(?<\\u0061>.*)', replacement: '${title.a}' }];
  assert.equal(parseTitleRuleFragment(JSON.stringify({ rules })).rules.length, 2);
  assert.throws(() => parseTitleRuleFragment(JSON.stringify({ rules: [{ ...entry(), titlePattern: '(?:a)\\(b\\)', replacement: '${title.1}' }] })));
});
