import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ruleMatchesUrl } from '../src/core/rules.js';
import { titleRulePrompt, parseTitleRuleFragment } from '../src/core/ai-title-rules.js';

const source = fs.readFileSync(new URL('../src/ui/ai-title-dialog.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replace('export function', 'function');
function setup(query, rule = { titleRule: { enabled: false, rules: [], testCases: [] } }, confirm = () => true) {
  const create = tag => ({ tag, children: [], handlers: {}, value: '', checked: false, open: false,
    append(...items) { this.children.push(...items); }, setAttribute() {}, focus() {},
    addEventListener(type, fn) { this.handlers[type] = fn; },
    showModal() { this.open = true; }, close() { this.open = false; this.handlers.close?.(); }, remove() { this.removed = true; } });
  const body = create('body');
  const calls = [], copied = [];
  const context = vm.createContext({ document: { createElement: create, createTextNode: text => ({ textContent: text }), body },
    window: { confirm }, browser: { tabs: { query } }, navigator: { clipboard: { async writeText(text) { copied.push(text); } } },
    t: text => text, getLanguage: () => 'zh', titleRulePrompt, parseTitleRuleFragment, ruleMatchesUrl });
  vm.runInContext(source, context);
  const dialog = context.openTitleRuleDialog(rule, (...args) => calls.push(args));
  const flatten = node => [node, ...(node.children || []).flatMap(flatten)];
  const all = flatten(dialog);
  return { dialog, calls, copied, include: all.find(el => el.className === 'ai-title-tab-select'),
    prompt: all.find(el => el.className === 'ai-title-prompt'), response: all.find(el => el.className === 'ai-title-response'),
    status: all.find(el => el.className?.includes('ai-title-status')), buttons: all.filter(el => el.tag === 'button') };
}

test('弹框默认不读取标签页，可编辑并复制提示词；异步读取不会覆盖选择不带信息后的内容', async () => {
  let queries = 0, resolve;
  const f = setup(() => { queries++; return new Promise(done => { resolve = done; }); });
  assert.equal(queries, 0);
  f.prompt.value = 'redacted prompt';
  await f.buttons.find(el => el.textContent === '复制提示词').handlers.click();
  assert.deepEqual(f.copied, ['redacted prompt']);
  f.include.value = 'all';
  const pending = f.include.handlers.change();
  assert.equal(queries, 1);
  f.include.value = 'none';
  await f.include.handlers.change();
  resolve([{ title: 'private', url: 'https://secret.example/' }]);
  await pending;
  assert.ok(!f.prompt.value.includes('secret.example'));
  f.include.value = 'all';
  const next = f.include.handlers.change();
  resolve([{ title: 'page', url: 'https://example.com/' }]);
  await next;
  assert.ok(f.prompt.value.includes('https://example.com/'));
});

test('读取失败可重试；无效片段不修改草稿，合法片段只提交所选覆盖或合并操作', async () => {
  for (const merge of [false, true]) {
    const f = setup(async () => { throw new Error('unavailable'); });
    f.include.value = 'all';
    await f.include.handlers.change();
    assert.equal(f.include.value, 'none');
    assert.ok(f.status.textContent.includes('无法读取'));
    const apply = f.buttons.find(el => el.textContent === (merge ? '合并到现有规则' : '覆盖现有规则'));
    f.response.value = '{}';
    apply.handlers.click();
    assert.equal(f.calls.length, 0);
    assert.ok(f.status.className.includes('error'), '校验失败使用错误样式');
    assert.equal(f.dialog.open, true);
    f.response.value = JSON.stringify({ rules: [{ description: 'custom', titlePattern: '.*', urlPattern: '', replacement: 'new title' }] });
    apply.handlers.click();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0][1], merge);
    assert.equal(f.calls[0][0].rules[0].replacement, 'new title');
    assert.equal(f.dialog.open, false);
    assert.equal(f.dialog.removed, true);
  }
});

test('当前组按正在编辑的规则组匹配 URL 筛选，全部范围保留当前窗口所有标签', async () => {
  const rule = { name: '工作', patterns: ['https://work.example/app/*'], titleRule: { enabled: true, rules: [], testCases: [] } };
  const f = setup(async query => {
    assert.equal(query.currentWindow, true);
    return [{ title: 'app', url: 'https://work.example/app', groupId: -1 },
      { title: 'other', url: 'https://other.example/', groupId: 3 },
      { title: 'pending', pendingUrl: 'https://work.example/app/detail', groupId: -1 }];
  }, rule);
  assert.equal(f.include.value, 'none');
  assert.equal(f.include.children.find(option => option.value === 'group').disabled, false);
  f.include.value = 'group';
  await f.include.handlers.change();
  assert.ok(f.prompt.value.includes('https://work.example/app'));
  assert.ok(f.prompt.value.includes('https://work.example/app/detail'));
  assert.ok(!f.prompt.value.includes('https://other.example/'));
  f.include.value = 'all';
  await f.include.handlers.change();
  assert.ok(f.prompt.value.includes('https://other.example/'));
  const global = setup(async () => []);
  assert.equal(global.include.children.find(option => option.value === 'group').disabled, true);
});


test('覆盖先校验再确认，取消保留弹框与输入，合并不要求确认', () => {
  let confirmations = 0, approved = false;
  const f = setup(async () => [], undefined, () => { confirmations++; return approved; });
  const replace = f.buttons.find(el => el.textContent === '覆盖现有规则');
  f.response.value = '{}';
  replace.handlers.click();
  assert.equal(confirmations, 0, '无效片段不弹出覆盖确认');
  const json = JSON.stringify({ rules: [{ description: 'test', titlePattern: '.*', urlPattern: '', replacement: 'new' }] });
  f.response.value = json;
  replace.handlers.click();
  assert.equal(confirmations, 1);
  assert.equal(f.calls.length, 0);
  assert.equal(f.dialog.open, true);
  assert.equal(f.response.value, json);
  approved = true;
  replace.handlers.click();
  assert.equal(f.calls.length, 1);
  const merged = setup(async () => [], undefined, () => { assert.fail('合并不应确认'); });
  merged.response.value = json;
  merged.buttons.find(el => el.textContent === '合并到现有规则').handlers.click();
  assert.equal(merged.calls.length, 1);
});
