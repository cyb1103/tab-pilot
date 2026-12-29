import browser from '../platform/browser.js';

export const WORKSPACES_PAGE = 'src/ui/workspaces.html';
export const nameplateUrl = () => browser.runtime.getURL(WORKSPACES_PAGE) + '#nameplate';

export function isNameplate(tab) {
  const url = tab.pendingUrl || tab.url;
  return url?.endsWith('#nameplate') && url === nameplateUrl();
}

// 铭牌被拖入其他组时，不接管用户的组。下次显式命名时单独成组。
export function isNameplateGroup(tabs, id) {
  if (!Number.isInteger(id) || id < 0) return false;
  const members = tabs.filter(tab => tab.groupId === id);
  return members.length === 1 && isNameplate(members[0]);
}

export async function openWorkspaces(windowId) {
  const url = browser.runtime.getURL(WORKSPACES_PAGE);
  const tabs = await browser.tabs.query({ windowId });
  const existing = tabs.find(tab => (tab.pendingUrl || tab.url) === url);
  if (existing) return browser.tabs.update(existing.id, { active: true });
  return browser.tabs.create({ windowId, url });
}

export async function readWorkspace(windowId) {
  const groups = await browser.tabGroups.query({ windowId });
  const win = await browser.windows.get(windowId, { populate: true });
  if (win.incognito || win.type !== 'normal') throw new Error('Unsupported window');
  const tabs = win.tabs.filter(tab => !tab.incognito).sort((a, b) => a.index - b.index);
  const marker = tabs.find(isNameplate);
  const group = marker && isNameplateGroup(tabs, marker.groupId)
    ? groups.find(group => group.id === marker.groupId) : null;
  return { windowId, tabs, groups, marker, group };
}
