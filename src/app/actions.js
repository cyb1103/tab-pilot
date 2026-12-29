import { normalizeTabGroup, tabGroupEnabled } from '../core/tab-group.js';
import browser from '../platform/browser.js';
import { isNameplateGroup } from './workspaces.js';
import { colorOf } from '../core/group-colors.js';
import { countMatchingTabs } from '../core/rules.js';
import { markAutomaticGrouping, clearAutomaticGrouping, finishAutomaticGrouping } from '../core/manual-group-rule.js';

/**
 * LogicTab 动作执行层
 *
 * 规则归组在这里调用 browser.tabs.group / browser.tabGroups.*，
 * 规则引擎只产出“命中了哪条规则”，不关心浏览器 API。
 *
 * 一条规则对应一个分组，规则仅决定 name / color，不声明折叠状态。
 */
function nameOf(rule) {
  return rule && typeof rule.name === 'string' ? rule.name : '';
}

function findGroupByTitle(groups, title, tabs) {
  return groups.find(group => group.title === title && !isNameplateGroup(tabs, group.id)) || null;
}

/** 名称/颜色只更新差异字段；折叠单独在实际入组后处理。 */
function buildGroupPatch(group, rule) {
  const patch = {};
  if (group.title !== nameOf(rule)) patch.title = nameOf(rule);
  if (group.color !== colorOf(rule)) patch.color = colorOf(rule);
  return patch;
}

/** 保障本次插件移入的标签可见；不干预原组成员或手动折叠。 */
async function expandArrivals(groupId, windowId, tabIds) {
  if (!tabIds.length) return;
  const group = await browser.tabGroups.get(groupId);
  if (!group || group.collapsed !== true) return;
  const tabs = await browser.tabs.query({ windowId });
  if (tabs.some(tab => tab.groupId === groupId && tabIds.includes(tab.id))) {
    await browser.tabGroups.update(groupId, { collapsed: false });
  }
}

/**
 * @param {object} rule 命中的规则，其 name / color 决定分组属性
 * @param {object} tab 触发事件的标签页，默认保留其在其他群组中的归属
 * @param {Array<object>} [companions] 同一规则下要一起归组的其他标签页
 */
async function applyRule(rule, tab, companions, options = {}) {
  if (!tabGroupEnabled(rule)) return { ok: true, skipped: true, reason: 'tab-group-disabled', tabIds: [] };
  const groupOptions = normalizeTabGroup(rule);
  const groupName = nameOf(rule);
  if (groupName === '') {
    return { ok: false, error: '规则的 name 为空，无法确定目标分组' };
  }

  const windowId = tab.windowId;
  const groups = await browser.tabGroups.query({ windowId });

  // 读取最新成员，避免同批阈值处理或延迟事件使用旧快照重复触发折叠。
  const currentTabs = await browser.tabs.query({ windowId });
  const existing = findGroupByTitle(groups, groupName, currentTabs);
  const current = currentTabs.find(item => item.id === tab.id);
  if (!current) return { ok: true, skipped: true, reason: 'tab-gone', tabIds: [] };
  if (current.pinned) return { ok: true, skipped: true, reason: 'pinned-tab', tabIds: [] };
  if (Number.isInteger(current.groupId) && current.groupId >= 0 && current.groupId !== existing?.id && options.includeGrouped !== true) {
    return { ok: true, skipped: true, reason: 'already-grouped', tabIds: [] };
  }
  // 阈值只决定是否创建：同窗口同名原生组已存在时，无须再次攒够标签。
  // 使用最新列表，防止上一批入组后的旧快照继续触发建组。
  if (!existing) {
    const count = countMatchingTabs(currentTabs, rule, windowId, options.rules, options);
    if (count < groupOptions.minTabs) return { ok: true, skipped: true, reason: 'below-threshold', count, minTabs: groupOptions.minTabs, tabIds: [] };
  }
  const tabIds = existing && current.groupId === existing.id ? [] : [current.id];
  const companionIds = new Set((companions || []).map(item => item?.id));
  for (const other of currentTabs) {
    if (other.id === current.id || other.pinned || !companionIds.has(other.id) || other.groupId !== -1) continue;
    tabIds.push(other.id);
  }

  if (existing) {
    const patch = buildGroupPatch(existing, rule);
    const entering = tabIds.length > 0;
    if (entering) {
      markAutomaticGrouping(tabIds, existing.id);
      try {
        await browser.tabs.group({ tabIds, groupId: existing.id });
      } catch (err) {
        clearAutomaticGrouping(tabIds);
        throw err;
      }
    }
    if (Object.keys(patch).length > 0) await browser.tabGroups.update(existing.id, patch);
    await expandArrivals(existing.id, windowId, tabIds);
    return { ok: true, skipped: !entering, groupId: existing.id, created: false, tabIds };
  }

  return createGroup(windowId, tabIds, { title: groupName, color: colorOf(rule) });
}

export async function createGroup(windowId, tabIds, properties) {
  // 先建组，再单独设属性：tabs.group 的 createProperties 只保证支持 windowId，
  // title / color 用 tabGroups.update 设置才是跨浏览器都稳的路径。
  markAutomaticGrouping(tabIds);
  let groupId;
  try {
    groupId = await browser.tabs.group({ tabIds, createProperties: { windowId } });
    finishAutomaticGrouping(tabIds, groupId);
  } catch (err) {
    clearAutomaticGrouping(tabIds);
    throw err;
  }

  await browser.tabGroups.update(groupId, properties);
  await expandArrivals(groupId, windowId, tabIds);

  return { ok: true, skipped: false, groupId, created: true, tabIds };
}

/**
 * @param {object} rule 命中的规则
 * @param {object} tab 触发事件的标签页
 * @param {{tabs?: Array, tabIds?: number[], includeGrouped?: boolean, rules?: Array<object>}} [context] 候选标签及是否显式允许跨组
 */
async function apply(rule, tab, context) {
  if (!rule || !tab) return [{ ok: false, error: '缺少规则或标签页信息' }];

  if (!tabGroupEnabled(rule)) return [{ ok: true, skipped: true, reason: 'group-not-requested' }];

  // 版本不支持时给出明确日志，而不是抛一个难懂的 TypeError
  if (!browser.tabs || typeof browser.tabs.group !== 'function' || !browser.tabGroups) {
    return [
      {
        ok: false,
        error: '当前浏览器不支持 tabs.group / tabGroups API（Firefox 140+ / Chromium 116+）'
      }
    ];
  }

  const ctx = context || {};
  const wanted = new Set(
    Array.isArray(ctx.tabIds) && ctx.tabIds.length > 0 ? ctx.tabIds : [tab.id]
  );
  const companions = Array.isArray(ctx.tabs)
    ? ctx.tabs.filter((item) => item && wanted.has(item.id))
    : [];

  try {
    return [await applyRule(rule, tab, companions, ctx)];
  } catch (err) {
    return [{ ok: false, error: String((err && err.message) || err) }];
  }
}

export { apply, applyRule, findGroupByTitle, buildGroupPatch, colorOf, nameOf };
