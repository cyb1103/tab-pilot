import { createGroupOrderGuard } from './group-order-guard.js';
import { tabGroupEnabled } from '../core/tab-group.js';
import { SYNC_ACTIONS } from '../core/toolbar-actions.js';
import { registerQuickRename } from './quick-rename.js';
import { effectiveTitleRule } from '../core/quick-rename.js';
import browser from '../platform/browser.js';
import { enforceStrictGroup } from './strict-mode.js';
import { createManualGroupController } from './manual-group.js';
import { registerRuleDraftMenu, registerToolbarMenu } from './toolbar-menu.js';
import { toolbarFeedback } from '../core/toolbar-feedback.js';
import { groupsFirst } from './tab-order.js';
import { WORKSPACES_PAGE } from './workspaces.js';
import { restoreSnapshot, restoringWindows, loadingTabs } from './workspace-snapshots.js';
import * as Rules from '../core/rules.js';
import * as Store from './store.js';
import * as Actions from './actions.js';
import * as Logger from '../core/logger.js';
import * as Marker from '../core/marker.js';

/**
 * LogicTab 后台调度
 *
 * 职责：监听 tab 事件 → 防抖合并 → 读配置 → 纯函数匹配 → 执行动作 → 记日志。
 * 判定逻辑全部在 rules.js，这里只做编排，方便单测其余部分。
 */
const manualGroup = createManualGroupController(browser, Store, () => syncAll(), {
  onPopupError: (err, windowId) => Logger.warn('自动打开分组确认面板失败，待确认项已保留', { windowId, error: String(err) })
});

registerToolbarMenu(browser, error => Logger.warn('图标选项菜单操作失败', error));

// 独立的扩展窗口不依赖网页注入或 action.openPopup，也不会触发图标默认动作。
browser.commands?.onCommand.addListener(async (command, tab) => {
  if (command !== 'open-command-palette') return;
  try {
    const source = tab ?? (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (!Number.isInteger(source?.windowId) || source.windowId < 0) return;
    await browser.windows.create({
      type: 'popup', width: 500, height: 530, incognito: source.incognito,
      url: browser.runtime.getURL('src/ui/popup.html') + '?commands=' + source.windowId
    });
  } catch (err) {
    Logger.warn('打开命令面板失败', String(err));
  }
});

const quickRename = registerQuickRename(browser, Store, error => Logger.warn('快捷重命名操作失败', error));
registerRuleDraftMenu(browser, error => Logger.warn('生成规则草稿失败', error));

const orderWindows = new Set();
let orderTimer = null;
const orderingWindows = new Set();
const domainGroupingTabs = new Set();
const watchingGroupWindows = new Set();
const groupOrderGuard = createGroupOrderGuard(windowId => requestWindowOrder(windowId));
const GROUP_ORDER_EDITING_KEY = 'logictab:group-order-editing';
let savedGroupOrderState = '[]';
let groupOrderWrites = Promise.resolve();
const groupOrderReady = Promise.all([
  browser.storage.local.get(GROUP_ORDER_EDITING_KEY), browser.tabGroups.query({})
]).then(([data, groups]) => {
  groupOrderGuard.prime(groups);
  groupOrderGuard.restore(data[GROUP_ORDER_EDITING_KEY], groups);
  savedGroupOrderState = JSON.stringify(groupOrderGuard.snapshot());
  for (const windowId of new Set(groupOrderGuard.snapshot().map(group => group.windowId))) syncGroupInteractionWatch(windowId);
}).catch(err => Logger.warn('读取待命名群组状态失败', String(err)));

function persistGroupOrderState() {
  const state = groupOrderGuard.snapshot();
  const signature = JSON.stringify(state);
  if (signature === savedGroupOrderState) return;
  savedGroupOrderState = signature;
  groupOrderWrites = groupOrderWrites.catch(() => {}).then(() =>
    browser.storage.local.set({ [GROUP_ORDER_EDITING_KEY]: state })
  ).catch(err => Logger.warn('保存待命名群组状态失败', String(err)));
}

function requestWindowOrder(windowId) {
  if (!Number.isInteger(windowId) || restoringWindows.has(windowId)) return;
  orderWindows.add(windowId);
  manualGroup.deferPopup(windowId);
  if (orderTimer !== null) clearTimeout(orderTimer);
  orderTimer = setTimeout(() => {
    orderTimer = null;
    flushWindowOrder().catch(err => Logger.warn('分组前置失败', String(err)));
  }, 150);
}

async function flushWindowOrder() {
  if (orderTimer !== null) { clearTimeout(orderTimer); orderTimer = null; }
  const windows = [...orderWindows];
  orderWindows.clear();
  if (!windows.length) return;
  const { config } = await Store.loadConfig();
  for (const windowId of windows) await orderGroups({ windowId, nameplateOnly: !config.groupsFirst });
}

async function orderGroups(options = {}) {
  await groupOrderReady;
  if (Number.isInteger(options.windowId)) orderingWindows.add(options.windowId);
  try {
    return await groupsFirst({ ...options, shouldDeferWindow: windowId =>
      restoringWindows.has(windowId) || groupOrderGuard.shouldDefer(windowId) });
  } finally {
    if (Number.isInteger(options.windowId)) orderingWindows.delete(options.windowId);
  }
}

async function syncGroupInteractionWatch(windowId) {
  const editing = groupOrderGuard.isEditing(windowId);
  if (editing === watchingGroupWindows.has(windowId)) return;
  try {
    const [tab] = await browser.tabs.query({ windowId, active: true });
    if (!tab) return;
    const enabled = groupOrderGuard.isEditing(windowId);
    await browser.tabs.sendMessage(tab.id, {
      type: 'logictab:group-order-watch', enabled
    });
    if (enabled) watchingGroupWindows.add(windowId);
    else watchingGroupWindows.delete(windowId);
  } catch { /* 受限页面通过切换标签或主动点击插件继续整理。 */ }
}

function automaticGroupsNamed(results, windowId, title) {
  for (const result of results) {
    if (result.ok && Number.isInteger(result.groupId)) {
      groupOrderGuard.automatic(result.groupId, windowId, title);
      persistGroupOrderState();
      syncGroupInteractionWatch(windowId);
    }
  }
}

const DEBOUNCE_MS = 50;
const IGNORED_PREFIXES = ['about:', 'moz-extension:', 'chrome-extension:', 'chrome:', 'resource:', 'view-source:'];

/** tabId -> 事件项，合并最新状态与分组变化标记。 */
const pending = new Map();
let flushTimer = null;
let configLogged = false;

/**
 * 把 explain() 的判断过程压成一句人话，直接写进日志消息里，
 * 免得排查时还要展开 detail 才知道“为什么没进组”。
 */
function describeSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return '没有可用规则';

  const note = steps.find((step) => step.note);
  if (note) return note.note;

  const belowThreshold = steps.find(
    (step) => step.urlMatched && step.thresholdMet === false
  );
  if (belowThreshold) {
    return `${belowThreshold.ruleName || belowThreshold.ruleId} 数量不足（${belowThreshold.count}/${belowThreshold.minTabs}）`;
  }

  const urlMissed = steps.filter((step) => step.urlMatched === false);
  if (urlMissed.length > 0) {
    return `${urlMissed.map((step) => step.ruleName || step.ruleId).join('、')} 的匹配路径都没命中`;
  }
  return '没有可用规则';
}

function isIgnorable(url) {
  if (typeof url !== 'string' || url === '') return true;
  return IGNORED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

function schedule(tab, options = {}) {
  if (!tab || typeof tab.id !== 'number') return;
  const previous = pending.get(tab.id);
  pending.set(tab.id, {
    tab,
    groupChanged: options.groupChanged === true || previous?.groupChanged === true,
    orderOnly: options.orderOnly === true && (!previous || previous.orderOnly === true)
  });
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush().catch((err) => Logger.error('批量处理失败', String(err)));
  }, DEBOUNCE_MS);
}

/** 每批为各窗口获取阈值快照；动作层另读实时成员，避免重复入组。 */
async function tabsInWindow(windowId) {
  try {
    return await browser.tabs.query({ windowId });
  } catch (err) {
    Logger.warn('读取窗口标签页列表失败，阈值判断降级为单标签', String(err));
    return null;
  }
}

async function processTab(tab, rules, allTabs) {
  const { matched, steps } = Rules.explain(tab, rules, {
    tabs: allTabs,
    windowId: tab.windowId
  });

  if (!matched) {
    Logger.info(`无规则命中：${describeSteps(steps)}`, {
      tabId: tab.id,
      url: tab.url,
      steps
    });
    return;
  }

  const detail = { tabId: tab.id, ruleId: matched.ruleId, ruleName: matched.rule.name };
  if (!matched.groupEnabled) {
    Logger.info('已确定规则归属，未执行标签页群组', { ...detail, steps });
    return false;
  }

  // 配了阈值的规则：达成时把同窗口内命中该规则的标签一起归组，
  // 否则“攒够 3 个再归组”会退化成“只归组第 3 个”。
  const tabIds = matched.minTabs > 1 ? matched.tabIds : [tab.id];
  const results = await Actions.apply(matched.rule, tab, { tabs: allTabs, tabIds, rules });
  if (results.some(result => result.reason === 'below-threshold')) {
    Logger.info('已确定规则归属，未执行标签页群组', { ...detail, steps, results });
    return false;
  }
  automaticGroupsNamed(results, tab.windowId, matched.rule.name);
  const failed = results.filter((r) => r.ok === false);

  if (failed.length > 0) {
    Logger.error('动作执行失败', { ...detail, results });
  } else {
    Logger.info('命中规则并执行动作', {
      ...detail,
      url: tab.url,
      results
    });
  }
  // 失败可能发生在已创建组之后；仍重新读取实际状态整理。
  return results.some(result => result.skipped !== true);
}

async function flush() {
  await groupOrderReady;
  const batch = Array.from(pending.values());
  pending.clear();
  if (batch.length === 0) return;

  const { config, source, errors } = await Store.loadConfig();
  if (errors) {
    Logger.warn('配置校验失败，已回退到内置默认配置', { source, errors });
  }
  if (!configLogged) {
    configLogged = true;
    Logger.info(
      `生效配置：${source === 'storage' ? '来自 storage' : '内置默认'}，规则 ${config.rules.length} 条`,
      { rules: config.rules.map(({ id, name }) => ({ id, name })) }
    );
  }

  const byWindow = new Map();
  for (const entry of batch) {
    const { tab } = entry;
    if (isIgnorable(tab.url || tab.pendingUrl) && !entry.groupChanged) continue;
    const list = byWindow.get(tab.windowId);
    if (list) list.push(entry);
    else byWindow.set(tab.windowId, [entry]);
  }

  for (const [windowId, tabs] of byWindow) {
    const allTabs = await tabsInWindow(windowId);
    let orderNeeded = tabs.some(entry => entry.groupChanged);
    for (const { tab, orderOnly } of tabs) {
      try {
        if (orderOnly) continue;
        if (await enforceStrictGroup(browser, config, tab)) {
          orderNeeded = true;
          continue;
        }
        if (isIgnorable(tab.url || tab.pendingUrl)) continue;
        const changed = await processTab(tab, config.rules, allTabs);
        orderNeeded = changed || orderNeeded;
      } catch (err) {
        // 单个标签出错不影响同批次的其他标签（可靠性要求）
        Logger.error('处理标签页异常', { tabId: tab.id, error: String(err) });
      }
    }
    if (config.groupsFirst === true && orderNeeded) {
      try {
        const order = await orderGroups({ windowId });
        Logger.info('自动处理后分组前置完成', { windowId, ...order });
      } catch (err) {
        Logger.warn('自动处理后分组前置失败', { windowId, error: String(err) });
      }
    }
  }
}

/** 显式重新分组时清理受控群组；重读归属和 URL，保护操作期间的手动调整。 */
async function removeUnmatchedControlledTab(tab, config) {
  if (tab.pinned || !Number.isInteger(tab.groupId) || tab.groupId < 0) return false;
  const current = await browser.tabs.get(tab.id);
  if (current.pinned || current.groupId !== tab.groupId || current.windowId !== tab.windowId ||
      !/^https?:\/\//i.test(current.pendingUrl || current.url || '')) return false;
  if (Rules.match(current, config.rules)) return false;
  const group = await browser.tabGroups.get(current.groupId);
  if (!group || group.windowId !== current.windowId || !config.rules.some(rule =>
    rule.enabled !== false && tabGroupEnabled(rule) && rule.name.trim() === group.title)) return false;
  await browser.tabs.ungroup(current.id);
  return true;
}

/**
 * 全量同步：把当前已打开的标签页按规则过一遍。
 *
 * 事件监听只能覆盖“之后新发生的变化”，已经开着的标签永远不会被处理，
 * 所以改配置后、或想立刻整理现有窗口时，走这里。
 *
 * 默认跳过已经在分组里的标签，避免把用户手动整理过的标签重新拽回规则组；
 * 需要强制全部重排时传 { includeGrouped: true }。
 */
async function syncAll(options) {
  await groupOrderReady;
  const opts = options || {};
  const includeGrouped = opts.includeGrouped === true;

  const { config, errors } = await Store.loadConfig();
  if (errors) {
    Logger.warn('配置校验失败，已回退到内置默认配置', { errors });
  }

  const allTabs = await browser.tabs.query({});
  const byWindow = new Map();
  for (const tab of allTabs) {
    const list = byWindow.get(tab.windowId);
    if (list) list.push(tab);
    else byWindow.set(tab.windowId, [tab]);
  }

  const stats = { checked: 0, grouped: 0, ungrouped: 0, skipped: 0, failed: 0 };

  for (const [windowId, windowTabs] of byWindow) {
    if (restoringWindows.has(windowId)) continue;
    for (const tab of windowTabs) {
      if (isIgnorable(tab.url || tab.pendingUrl)) continue;
      stats.checked += 1;

      if (!includeGrouped && tab.groupId !== -1) {
        stats.skipped += 1;
        continue;
      }

      try {
        const { matched } = Rules.explain(tab, config.rules, {
          tabs: windowTabs,
          windowId,
          includeGrouped
        });
        if (!matched && includeGrouped && await removeUnmatchedControlledTab(tab, config)) {
          stats.ungrouped += 1;
          continue;
        }
        if (!matched || !matched.groupEnabled) {
          stats.skipped += 1;
          continue;
        }
        const results = await Actions.apply(matched.rule, tab, {
          tabs: windowTabs,
          includeGrouped,
          rules: config.rules,
          tabIds: matched.minTabs > 1 ? matched.tabIds : [tab.id]
        });
        automaticGroupsNamed(results, windowId, matched.rule.name);
        if (results.some((result) => result.ok === false)) {
          stats.failed += 1;
        } else if (results.some((result) => result.skipped !== true)) {
          stats.grouped += 1;
        } else {
          stats.skipped += 1;
        }
      } catch (err) {
        stats.failed += 1;
        Logger.error('同步标签页异常', { tabId: tab.id, error: String(err) });
      }
    }
  }

  if (config.groupsFirst === true) {
    const order = await orderGroups();
    Logger.info('分组前置完成', order);
  }

  Logger.info(
    `同步完成：检查 ${stats.checked} 个，归组 ${stats.grouped} 个，移出 ${stats.ungrouped} 个，跳过 ${stats.skipped} 个，失败 ${stats.failed} 个`,
    stats
  );
  return stats;
}

/**
 * 折叠分组。只处理 windowId 指定的窗口（点击发生时所在的窗口）；
 * 没有窗口信息时退化为所有窗口。
 *
 * @param {'syncCollapseInactive'|'syncCollapseAll'} mode
 * @param {object} config 生效配置
 * @param {number} [windowId]
 * @returns {Promise<number>} 实际折叠的分组数
 */
async function collapseGroups(mode, config, windowId) {
  if (!['syncCollapseInactive', 'syncCollapseAll'].includes(mode)) return 0;
  const scope = typeof windowId === 'number' ? { windowId } : {};
  // “非活动分组”= 不含当前活动标签的分组
  const keepGroupIds = new Set();
  if (mode === 'syncCollapseInactive') {
    try {
      const activeTabs = await browser.tabs.query({ active: true, ...scope });
      for (const tab of activeTabs) {
        if (tab && typeof tab.groupId === 'number' && tab.groupId !== -1) {
          keepGroupIds.add(tab.groupId);
        }
      }
    } catch (err) {
      Logger.warn('读取活动标签失败，跳过折叠', String(err));
      return 0;
    }
  }

  let groups;
  try {
    groups = await browser.tabGroups.query(scope);
  } catch (err) {
    Logger.warn('读取分组列表失败，跳过折叠', String(err));
    return 0;
  }

  let collapsed = 0;
  for (const group of groups) {
    if (!group || group.collapsed === true) continue;
    if (keepGroupIds.has(group.id)) continue;

    try {
      await browser.tabGroups.update(group.id, { collapsed: true });
      collapsed += 1;
    } catch (err) {
      // 单个分组失败不影响其他分组
      Logger.warn('折叠分组失败', { groupId: group.id, groupName: group.title, error: String(err) });
    }
  }

  return collapsed;
}

function ungroupedHostname(tab, windowId) {
  if (tab.windowId !== windowId || !Number.isInteger(tab.id) || tab.pinned || tab.groupId !== -1) return null;
  try {
    const url = new URL(tab.pendingUrl || tab.url);
    return ['http:', 'https:'].includes(url.protocol) ? url.hostname : null;
  } catch { return null; }
}

async function groupByDomain(windowId) {
  await groupOrderReady;
  const candidates = new Map();
  for (const tab of await browser.tabs.query({ windowId })) {
    const host = ungroupedHostname(tab, windowId);
    if (!host) continue;
    if (!candidates.has(host)) candidates.set(host, new Set());
    candidates.get(host).add(tab.id);
  }

  const stats = { action: 'groupByDomain', created: 0, grouped: 0, failed: 0 };
  for (const [host, ids] of candidates) {
    if (ids.size < 2) continue;
    try {
      // 只复查点击时的候选，避免移走刚固定、换窗口、入组或跳转到其他站点的标签。
      const current = await browser.tabs.query({ windowId });
      const tabIds = current.filter(tab => ids.has(tab.id) && ungroupedHostname(tab, windowId) === host).map(tab => tab.id);
      if (tabIds.length < 2) continue;
      // 建组产生的移动和归属事件不应触发整个窗口的分组前置。
      for (const id of tabIds) domainGroupingTabs.add(id);
      const result = await Actions.createGroup(windowId, tabIds, { title: host });
      automaticGroupsNamed([result], windowId, host);
      stats.created += 1;
      stats.grouped += tabIds.length;
    } catch (err) {
      stats.failed += 1;
      Logger.warn('按域名建组失败', { windowId, error: String(err) });
    } finally {
      for (const id of ids) domainGroupingTabs.delete(id);
    }
  }
  return stats;
}

/**
 * 点击工具栏图标的入口：普通同步保留已有归属，显式整理允许跨组；折叠动作在同步后执行。
 * 同步和以前一样覆盖所有窗口；折叠只影响点击时所在的窗口。
 */
async function handleToolbarClick(tab, requestedAction) {
  if (requestedAction === 'groupByDomain') return groupByDomain(tab.windowId);
  const { config } = await Store.loadConfig();
  const action = requestedAction ?? Store.normalizeClickAction(config.clickAction);
  // 重命名和动作菜单由 popup 展示，不能误走同步 / 折叠分支。
  if (!SYNC_ACTIONS.includes(action)) throw new Error('Unsupported sync action');
  const stats = await syncAll({ includeGrouped: action === 'organizeByRules' });
  if (action === 'organizeByRules') return { ...stats, action };
  if (action === 'sync') return stats;

  const windowId = tab && typeof tab.windowId === 'number' ? tab.windowId : undefined;
  const collapsed = await collapseGroups(action, config, windowId);
  Logger.info(
    `点击行为：${action}，折叠 ${collapsed} 个分组${typeof windowId === 'number' ? `（窗口 ${windowId}）` : ''}`,
    { action, windowId, collapsed }
  );
  return { ...stats, action, collapsed };
}

/** popup 请求在后台执行，面板关闭也不影响已经开始的动作。 */
async function executeToolbarClick(tab, action) {
  let result;
  let failed = false;
  try {
    result = await handleToolbarClick(tab, action);
  } catch (err) {
    failed = true;
    result = {};
    Logger.error('工具栏按钮处理失败', String(err));
  }
  const { config } = await Store.loadConfig();
  const locale = config.language === 'auto' || !config.language
    ? browser.i18n?.getUILanguage?.() || 'en'
    : config.language;
  const language = locale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const text = toolbarFeedback(result, language, failed);
  return { ok: !failed, text, result };
}

browser.tabs.onCreated.addListener((tab) => {
  if (restoringWindows.has(tab.windowId)) return;
  schedule(tab, { groupChanged: Number.isInteger(tab?.groupId) && tab.groupId >= 0 });
});

browser.tabs.onRemoved?.addListener(tabId => loadingTabs.delete(tabId));

/** URL 更新独立刷新页面效果，不依赖群组开关、阈值或动作结果。 */
async function refreshNavigatedPage(tabId) {
  try {
    await browser.tabs.sendMessage(tabId, { type: 'logictab:refresh', reason: 'navigation' });
  } catch {
    // 新文档可能尚未注入，或该页面不允许内容脚本；初始化查询/URL 兜底负责恢复。
  }
}

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) refreshNavigatedPage(tabId);
  if (loadingTabs.has(tabId) && (changeInfo.status || changeInfo.url)) {
    if (changeInfo.status === 'complete') loadingTabs.delete(tabId);
    return;
  }
  if (restoringWindows.has(tab.windowId)) return;
  manualGroup.capture(tabId, changeInfo, tab).catch(err => Logger.warn('手动分组提示失败', String(err)));
  const navigation = changeInfo.status === 'complete' || Boolean(changeInfo.url);
  const groupChanged = Number.isInteger(changeInfo.groupId) && !domainGroupingTabs.has(tabId);
  if (!navigation && !groupChanged) return;
  // 单纯归属变化只整理位置，不重新匹配规则，避免干预手动归组结果。
  schedule(tab, { groupChanged, orderOnly: !navigation });
});

// 拖拽落位和群组前置都会产生移动事件；仅推迟已存在的待弹出任务，不扫描标签。
browser.tabs.onMoved?.addListener((tabId, moveInfo) => {
  manualGroup.deferPopup(moveInfo.windowId);
  if (!domainGroupingTabs.has(tabId) && !orderingWindows.has(moveInfo.windowId)) requestWindowOrder(moveInfo.windowId);
});

browser.tabs.onActivated?.addListener(async info => {
  await groupOrderReady;
  if (!groupOrderGuard.isEditing(info.windowId)) return;
  try {
    const tab = await browser.tabs.get(info.tabId);
    if (!groupOrderGuard.activationCanFinish(tab)) return;
  } catch { return; }
  groupOrderGuard.interaction(info.windowId);
  persistGroupOrderState();
  syncGroupInteractionWatch(info.windowId);
});
browser.tabGroups.onCreated?.addListener(async group => {
  if (restoringWindows.has(group.windowId)) return;
  await groupOrderReady;
  groupOrderGuard.created(group);
  persistGroupOrderState();
  syncGroupInteractionWatch(group.windowId);
});
browser.tabGroups.onUpdated?.addListener(async group => {
  if (restoringWindows.has(group.windowId)) return;
  await groupOrderReady;
  groupOrderGuard.updated(group);
  persistGroupOrderState();
  syncGroupInteractionWatch(group.windowId);
  if (!groupOrderGuard.shouldDefer(group.windowId)) requestWindowOrder(group.windowId);
});
browser.tabGroups.onRemoved?.addListener(async group => {
  await groupOrderReady;
  groupOrderGuard.removed(group);
  persistGroupOrderState();
  syncGroupInteractionWatch(group.windowId);
  requestWindowOrder(group.windowId);
});
browser.tabGroups.onMoved?.addListener(group => {
  if (!orderingWindows.has(group.windowId)) requestWindowOrder(group.windowId);
});

browser.runtime.onInstalled.addListener((details) => {
  Logger.info('插件已安装/更新', { version: browser.runtime.getManifest().version, reason: details.reason });
});

browser.runtime.onStartup.addListener(() => {
  Logger.info('浏览器启动', { version: browser.runtime.getManifest().version });
});

/**
 * 页面内标识：给定 URL，返回该页面应渲染的分组标识（没有则 null）。
 * 与规则引擎共用首条 URL 命中的归属，忽略群组开关和阈值。
 */
async function resolvePageStyle(tab, url) {
  const { config } = await Store.loadConfig();

  const targetUrl = typeof url === 'string' && url !== '' ? url : (tab && tab.url) || '';
  if (targetUrl === '' || isIgnorable(targetUrl)) return null;

  const windowId = tab && typeof tab.windowId === 'number' ? tab.windowId : undefined;
  const pseudoTab = { id: -1, windowId, url: targetUrl, groupId: -1 };

  const { matched } = Rules.explain(pseudoTab, config.rules, { windowId });
  const marker = Marker.normalizeMarker(matched?.rule);
  const titleRule = effectiveTitleRule(config.globalTitleRule, matched?.rule?.titleRule, targetUrl);
  const needsMarker =
    marker.enabled && (marker.border.sides.length > 0 || marker.nameplate.positions.length > 0);
  const needsTitle = titleRule.enabled && titleRule.rules.some((entry) => entry.titlePattern.trim() !== '' || entry.urlPattern.trim() !== '');

  if (!needsMarker && !needsTitle) {
    Logger.info('页面标识查询：分组未启用页面内标识或标题规则', {
      url: targetUrl,
      ruleId: matched?.ruleId,
      ruleName: matched?.rule.name
    });
    return null;
  }

  Logger.info('页面标识查询：返回配置', {
    url: targetUrl,
    ruleId: matched?.ruleId || '__global-title__',
    ruleName: matched?.rule.name || '全局标题规则',
    marker: needsMarker,
    title: needsTitle
  });

  return {
    ruleId: matched?.ruleId || '__global-title__',
    name: matched?.rule?.name || '',
    colorHex: Store.colorHexOf(matched?.rule, config.colorTheme, config.customColorThemes),
    marker,
    titleRule
  };
}

/** 配置变化后通知所有页面重绘标识。 */
async function refreshPages() {
  let tabs = [];
  try {
    tabs = await browser.tabs.query({});
  } catch (err) {
    Logger.warn('无法读取标签页以刷新页面标识', String(err));
    return;
  }
  await Promise.all(tabs.filter(tab => tab && typeof tab.id === 'number' && /^https?:\/\//i.test(tab.url || tab.pendingUrl || '')).map(async tab => {
    try {
      await browser.tabs.sendMessage(tab.id, { type: 'logictab:refresh' });
    } catch (err) {
      Logger.warn('页面标识刷新通知失败', { tabId: tab.id, error: String(err) });
    }
  }));
}

// 配置页是独立上下文，保存后通过消息请求一次全量同步
// 用 sendResponse + return true 的写法：Firefox 和 Chromium 都支持，
// 避免依赖「监听器返回 Promise」这种只在 Firefox 生效的行为。
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;
  if (message.type === 'workspace-restore') {
    if (!sender.tab || sender.tab.incognito || sender.url !== browser.runtime.getURL(WORKSPACES_PAGE)) return undefined;
    restoreSnapshot(message.key).then(sendResponse).catch(() => sendResponse({ error: true }));
    return true;
  }
  if (message.type === 'logictab:page-interaction') {
    if (!Number.isInteger(sender?.tab?.windowId)) return undefined;
    groupOrderReady.then(() => {
      groupOrderGuard.interaction(sender.tab.windowId);
      persistGroupOrderState();
      syncGroupInteractionWatch(sender.tab.windowId);
      sendResponse({ ok: true });
    });
    return true;
  }
  if (['quick-rename-pending', 'quick-rename-active', 'quick-rename-save', 'quick-rename-reset'].includes(message.type)) {
    return quickRename.handleMessage(message, sender, sendResponse);
  }

  if (['manual-group-pending', 'manual-group-add', 'manual-group-cancel'].includes(message.type)) {
    if (sender.tab || sender.url !== browser.runtime.getURL('src/ui/popup.html') ||
        !Number.isInteger(message.windowId) || message.windowId < 0) return undefined;
    const operation = message.type === 'manual-group-pending'
      ? manualGroup.pending(message.windowId)
      : message.type === 'manual-group-add'
        ? manualGroup.add(message.windowId, message.id, message.input)
        : manualGroup.cancel(message.windowId, message.id);
    operation.then(sendResponse).catch(err => {
      Logger.warn('手动分组规则操作失败', String(err));
      sendResponse({ ok: false, reason: 'save-failed' });
    });
    return true;
  }

  if (message.type === 'toolbar-execute') {
    if (!Number.isInteger(message.windowId) || message.windowId < 0) return undefined;
    const popup = browser.runtime.getURL('src/ui/popup.html');
    const fromToolbar = !sender.tab && sender.url === popup;
    const fromPalette = sender.url === popup + '?commands=' + message.windowId &&
      message.action === 'syncCollapseInactive';
    if (!fromToolbar && !fromPalette) return undefined;
    if (message.action !== 'groupByDomain') {
      if (message.action !== undefined && !SYNC_ACTIONS.includes(message.action)) return undefined;
      groupOrderGuard.interaction(message.windowId);
      persistGroupOrderState();
    }
    executeToolbarClick({ windowId: message.windowId }, message.action)
      .then(sendResponse)
      .catch((err) => {
        Logger.error('popup 动作失败', String(err));
        sendResponse({ ok: false });
      });
    return true;
  }

  if (message.type === 'sync-all') {
    syncAll()
      .then((stats) => sendResponse(stats))
      .catch((err) => {
        Logger.error('手动同步失败', String(err));
        sendResponse(null);
      });
    return true;
  }

  if (message.type === 'page-style') {
    // 页面重载后重新接上尚未结束的命名交互，不额外增加启动查询。
    if (sender?.tab?.active && groupOrderGuard.isEditing(sender.tab.windowId)) {
      browser.tabs.sendMessage(sender.tab.id, { type: 'logictab:group-order-watch', enabled: true }).catch(() => {});
    }
    resolvePageStyle(sender && sender.tab, message.url)
      .then((style) => sendResponse(style))
      .catch((err) => {
        Logger.error('页面标识查询失败', String(err));
        sendResponse(null);
      });
    return true;
  }

  return undefined;
});

// 无论从配置页、控制台还是导入修改配置，都让已打开的页面刷新标识
browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[Store.CONFIG_KEY]) return;
  refreshPages().catch((err) => Logger.error('刷新页面标识失败', String(err)));
  manualGroup.settingsChanged().catch(err => Logger.warn('更新分组提示设置失败', String(err)));
});

// 测试直接导入编排接口；控制台调试使用下方的 LogicTabDebug。
export { flush, flushWindowOrder, schedule, syncAll, collapseGroups, handleToolbarClick, executeToolbarClick };

/**
 * v0.1.0 还没有配置界面，用它在扩展控制台里改配置：
 * 走的是和将来 UI 相同的校验路径，非法配置不会被写入，错误会直接打印。
 * 保存成功后立即同步已打开的标签页——事件监听管不到它们。
 *
 * 注意：setConfig 是**整份替换**，不会与已有规则合并；
 * 想保留现有规则请在 addRule / removeRule 上操作。
 */
const Debug = {
  async setConfig(config) {
    const result = await Store.saveConfig(config);
    if (result.ok !== true) {
      Logger.error('配置未保存：校验失败', result.errors);
      return result;
    }
    Logger.info('配置已保存', { rules: result.config.rules.map(({ id, name }) => ({ id, name })) });
    const sync = await syncAll();
    return { ...result, sync };
  },

  getConfig() {
    return Store.loadConfig();
  },

  async resetConfig() {
    await Store.resetConfig();
    Logger.info('已恢复内置默认配置');
    await syncAll();
    return Store.loadConfig();
  },

  /** 在现有配置上新增/覆盖一条规则（按 id 去重），其余规则保持不变。 */
  async addRule(rule) {
    if (!rule || typeof rule.id !== 'string' || rule.id === '') {
      const result = { ok: false, errors: ['rule.id 必须是非空字符串'] };
      Logger.error('配置未保存：校验失败', result.errors);
      return result;
    }
    const { config } = await Store.loadConfig();
    const rules = config.rules.filter((existing) => existing.id !== rule.id);
    rules.push(rule);
    return Debug.setConfig({ ...config, rules });
  },

  /** 按 id 删除一条规则，其余规则保持不变。 */
  async removeRule(id) {
    const { config } = await Store.loadConfig();
    const rules = config.rules.filter((rule) => rule.id !== id);
    if (rules.length === config.rules.length) {
      Logger.warn('没有找到要删除的规则', { id });
      return { ok: false, errors: [`规则不存在：${id}`] };
    }
    return Debug.setConfig({ ...config, rules });
  },

  syncAll
};

Debug.openOptions = () => browser.runtime.openOptionsPage();

globalThis.LogicTabDebug = Debug;
export { Debug };
