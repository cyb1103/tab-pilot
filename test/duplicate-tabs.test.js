import test from 'node:test';
import assert from 'node:assert/strict';
import { duplicateUrl } from '../src/ui/duplicate-tabs.js';

const report = 'https://example.com/report';

test('重复网址只忽略名称以小写 utm_ 开头的查询参数', () => {
  const url = `${report}?utm_source=mail&id=42&%75tm_medium=social&UTM_term=manual&from=utm_source`;
  assert.equal(duplicateUrl(url), `${report}?id=42&UTM_term=manual&from=utm_source`);
  assert.equal(duplicateUrl(`${report}?utm_source=mail&utm_medium=feed`), report);
});

test('重复网址保留其他参数的顺序和重复键', () => {
  assert.equal(duplicateUrl(`${report}?z=2&utm_content=card&a=1&z=3`), `${report}?z=2&a=1&z=3`);
  assert.equal(duplicateUrl(`${report}?a=1&z=2&utm_content=card&z=3`), `${report}?a=1&z=2&z=3`);
});

test('重复网址保留空格和百分号转义的原始编码', () => {
  assert.equal(duplicateUrl(`${report}?q=a%20b&utm_source=mail&next=%2fpage`), `${report}?q=a%20b&next=%2fpage`);
  assert.equal(duplicateUrl(`${report}?q=a+b&utm_source=mail&next=%2Fpage`), `${report}?q=a+b&next=%2Fpage`);
});

test('重复网址保留不同片段以及片段里的 utm_ 文本', () => {
  const fragment = '#/view?utm_source=inside&tab=one';
  assert.equal(duplicateUrl(`${report}?utm_source=mail&id=42${fragment}`), `${report}?id=42${fragment}`);
  assert.equal(duplicateUrl(`${report}${fragment}`), `${report}${fragment}`);
  assert.notEqual(duplicateUrl(`${report}?utm_source=mail#day`), duplicateUrl(`${report}?utm_source=mail#week`));
});
