import browser from '../platform/browser.js';
import { colorOf } from '../core/group-colors.js';
import { nameplateUrl, nameWorkspace, openWorkspaces, readWorkspace } from './workspaces.js';

export const SNAPSHOT_PREFIX = 'logictab:workspace-snapshot:';

// 恢复期间跳过新窗口的自动整理；较慢的页面继续跳过第一次加载。
export const restoringWindows = new Set();
export const loadingTabs = new Set();

function canRestore(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
  try {
    const address = new URL(url);
    return Boolean(address.hostname) && !address.username && !address.password;
  } catch {
    return false;
  }
}

export async function saveSnapshot(windowId) {
  const { group, tabs, groups } = await readWorkspace(windowId);
  if (!group?.title?.trim()) throw new Error('Missing workspace');
  const pages = [];
  const groupIds = new Set();
  for (const tab of tabs) {
    const url = tab.pendingUrl || tab.url;
    if (!canRestore(url)) continue;
    pages.push({ url, pinned: tab.pinned, groupId: tab.groupId });
    if (tab.groupId >= 0) groupIds.add(tab.groupId);
  }
  if (!pages.length) return 0;
  const savedGroups = groups.filter(item => groupIds.has(item.id))
    .map(({ id, title, color, collapsed }) => ({ id, title: title || '', color, collapsed }));
  if (savedGroups.length !== groupIds.size) throw new Error('Group changed');
  const snapshot = { name: group.title, savedAt: Date.now(), tabs: pages, groups: savedGroups };
  await browser.storage.local.set({ [SNAPSHOT_PREFIX + crypto.randomUUID()]: snapshot });
  return pages.length;
}

export async function listSnapshots() {
  const data = await browser.storage.local.get(null);
  return Object.entries(data)
    .filter(([key, value]) => key.startsWith(SNAPSHOT_PREFIX) && Array.isArray(value?.tabs) &&
      Number.isFinite(value.savedAt) && typeof value.name === 'string')
    .map(([key, value]) => ({ key, name: value.name, savedAt: value.savedAt, count: value.tabs.length }))
    .sort((a, b) => b.savedAt - a.savedAt);
}

export async function restoreSnapshot(key) {
  if (typeof key !== 'string' || !key.startsWith(SNAPSHOT_PREFIX)) throw new Error('Invalid key');
  const snapshot = (await browser.storage.local.get(key))[key];
  if (typeof snapshot?.name !== 'string' || !snapshot.name.trim() ||
      !Array.isArray(snapshot.tabs) || !Array.isArray(snapshot.groups)) {
    throw new Error('Missing snapshot');
  }
  const pages = snapshot.tabs.filter(tab => canRestore(tab?.url));
  if (!pages.length) throw new Error('No pages');
  const groups = new Map(snapshot.groups.filter(group => Number.isInteger(group?.id) && group.id >= 0)
    .map(group => [group.id, group]));
  const win = await browser.windows.create({
    type: 'normal', incognito: false, url: nameplateUrl()
  });
  restoringWindows.add(win.id);
  let opened = 0;
  let failedGroups = 0;
  try {
    const members = new Map();
    let activeId;
    for (const page of pages) {
      try {
        const tab = await browser.tabs.create({
          windowId: win.id, url: page.url, pinned: page.pinned === true, active: false
        });
        opened++;
        if (tab.status !== 'complete') loadingTabs.add(tab.id);
        const group = groups.get(page.groupId);
        if (!group?.collapsed) activeId ??= tab.id;
        if (group && !tab.pinned) {
          if (!members.has(group)) members.set(group, []);
          members.get(group).push(tab.id);
        }
      } catch { /* 继续打开其他网页，最后统一报告失败数量。 */ }
    }
    // 所有网页都在折叠组中时，保留启动页承接焦点。
    if (activeId !== undefined) await browser.tabs.update(activeId, { active: true });
    else await openWorkspaces(win.id);
    try {
      await nameWorkspace(win.id, snapshot.name);
    } catch { failedGroups++; }
    for (const [group, tabIds] of members) {
      try {
        const id = await browser.tabs.group({ tabIds, createProperties: { windowId: win.id } });
        await browser.tabGroups.update(id, {
          title: group.title, color: colorOf(group), collapsed: group.collapsed === true
        });
      } catch { failedGroups++; }
    }
    return { opened, skipped: snapshot.tabs.length - opened, failedGroups };
  } finally {
    restoringWindows.delete(win.id);
  }
}
