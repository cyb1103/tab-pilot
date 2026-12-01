import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as Store from '../src/app/store.js';
import { appendRules } from '../src/core/append-rules.js';
import { setLanguage, t } from '../src/ui/i18n.js';

const source = readFileSync(new URL('../src/ui/options.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const rule = { id: 'work', name: 'Work', patterns: ['https://example.com/*'] };
const incoming = { schemaVersion: 2, groupsFirst: false, rules: [rule] };

function setup(confirm = true) {
  setLanguage('en');
  const state = { schemaVersion: 2, groupsFirst: true, rules: [structuredClone(rule)] };
  const writes = [], confirmations = [], reports = [];
  const element = () => ({ children: [], appendChild(child) { this.children.push(child); } });
  const localStatus = element(), globalStatus = element();
  const context = vm.createContext({
    state, busy: false, externalConfigChanged: false, savedSnapshot: '', els: { status: globalStatus },
    document: { createElement: element },
    Store: { ...Store, async saveConfig(config) {
      writes.push(structuredClone(config));
      return { ok: true, config };
    } },
    window: { confirm(message) { confirmations.push(message); return confirm; } },
    t, appendRules, newRuleId: () => 'new-id', buildConfig: () => structuredClone(state),
    applyConfig(config) { Object.assign(state, config); },
    applyI18n(target) {
      const [heading, list] = target.children;
      reports.push({ message: t(heading.textContent), details: (list?.children || []).map(item => t(item.textContent)), target });
    },
    snapshot: () => JSON.stringify(state), async sendSync() { return {}; },
    persistSelected() {}, renderList() {}, renderDetail() {}, syncDirtyState() {}, normalizeAllPatterns() {}, markInvalid() {}
  });
  vm.runInContext(section('function setStatus(', '// ---------------- 左侧'), context);
  vm.runInContext(section('async function persist(label)', 'async function save()'), context);
  vm.runInContext(section('async function importPastedConfig(', 'function changeLanguage('), context);
  function paste(text, mode) {
    return context.importPastedConfig({ preventDefault() {}, submitter: mode && { value: mode },
      currentTarget: { isConnected: true, querySelector: selector => selector === 'textarea' ? { value: text } : localStatus } });
  }
  return { context, paste, writes, confirmations, reports, localStatus, globalStatus, state };
}

test('粘贴纯 JSON 默认追加，保留全局设置并处理重名和重复 id', async () => {
  const ui = setup();
  await ui.paste(JSON.stringify(incoming));
  assert.equal(ui.confirmations.length, 1);
  assert.equal(ui.writes.length, 1);
  assert.equal(ui.writes[0].groupsFirst, true);
  assert.deepEqual(ui.writes[0].rules.map(({ id, name }) => [id, name]), [['work', 'Work'], ['new-id', 'Work-导入']]);
  assert.equal(ui.writes[0].rules[1].highlight, undefined);
});

test('粘贴完整 JSON 代码块并选择替换，保存导入的全局设置和规则', async () => {
  const ui = setup();
  await ui.paste(['```JSON', JSON.stringify(incoming), '```'].join('\r\n'), 'replace');
  assert.match(ui.confirmations[0], /Replace the current config/);
  assert.equal(ui.writes.length, 1);
  assert.equal(ui.writes[0].groupsFirst, false);
  assert.deepEqual(ui.writes[0].rules, [rule]);
});

test('代码块外的文字不会被静默丢弃，非法 JSON 不发起确认或写入', async () => {
  const ui = setup();
  await ui.paste(['Proposal:', '```json', JSON.stringify(incoming), '```'].join('\n'), 'append');
  assert.equal(ui.confirmations.length, 0);
  assert.equal(ui.writes.length, 0);
  assert.equal(ui.reports[0].target, ui.localStatus);
  assert.match(ui.reports[0].details[0], /^JSON syntax error/);
});

test('取消追加或替换后保留原配置', async () => {
  for (const mode of ['append', 'replace']) {
    const ui = setup(false);
    await ui.paste(JSON.stringify(incoming), mode);
    assert.equal(ui.confirmations.length, 1);
    assert.equal(ui.writes.length, 0);
    assert.deepEqual(ui.state.rules, [rule]);
    assert.equal(ui.state.groupsFirst, true);
    assert.equal(ui.reports[0].message, 'Import cancelled');
  }
});

test('英文文件和粘贴导入均展示字段级校验错误，取消写入', async () => {
  const badRule = { ...rule, titleRule: { testCases: [{ title: 'No URL' }] } };
  const text = JSON.stringify({ schemaVersion: 2, rules: [badRule] });
  for (const mode of ['append', 'replace']) {
    const ui = setup();
    const fileImport = mode === 'append' ? ui.context.appendFromText : ui.context.importFromText;
    await fileImport(text, 'broken.json');
    await ui.paste(text, mode);
    assert.equal(ui.writes.length, 0);
    assert.equal(ui.confirmations.length, 0);
    assert.equal(ui.reports[0].target, ui.globalStatus);
    assert.equal(ui.reports[1].target, ui.localStatus);
    for (const report of ui.reports) {
      assert.match(report.message, mode === 'append' ? /^Could not append/ : /^Import failed/);
      assert.deepEqual(report.details, ['rules[0].titleRule.testCases[0] must contain title and url strings']);
    }
  }
});
