import browser from '../platform/browser.js';
import { isNameplate } from './workspaces.js';

/** 整组前移，不调用 tabs.move，避免 Firefox 将游离标签并入相邻分组。 */
export async function groupsFirst(options = {}) {
  const scope = Number.isInteger(options.windowId) ? { windowId: options.windowId } : {};
  const tabs = await browser.tabs.query(scope);
  const windows = new Map();
  for (const tab of tabs) {
    if (!windows.has(tab.windowId)) windows.set(tab.windowId, []);
    windows.get(tab.windowId).push(tab);
  }
  const result = { moved: 0, failed: 0 };
  for (const [windowId, windowTabs] of windows) {
    if (options.shouldDeferWindow?.(windowId)) continue;
    const sorted = windowTabs.slice().sort((a, b) => a.index - b.index);
    const groups = new Map();
    for (const tab of sorted) {
      if (tab.pinned || !Number.isInteger(tab.groupId) || tab.groupId < 0) continue;
      if (!groups.has(tab.groupId)) groups.set(tab.groupId, []);
      groups.get(tab.groupId).push(tab);
    }
    let index = sorted.filter(tab => tab.pinned).length;
    // 铭牌单独占首位；混入用户标签的组仍按普通组处理。
    const marker = sorted.find(isNameplate);
    const moveMarker = marker && groups.get(marker.groupId)?.length === 1 && marker.index !== index;
    if (moveMarker) {
      try {
        await browser.tabGroups.move(marker.groupId, { windowId, index });
        result.moved++;
      } catch {
        result.failed++;
        continue;
      }
      groups.delete(marker.groupId);
      index++;
    }
    if (options.nameplateOnly) continue;
    for (const [groupId, members] of groups) {
      if (options.shouldDeferWindow?.(windowId)) break;
      // 前面的组只会向左移动，不影响后面尚未处理的组的起始位置。
      const shifted = moveMarker && members[0].index < marker.index;
      if (members[0].index + (shifted ? 1 : 0) !== index) {
        try {
          await browser.tabGroups.move(groupId, { windowId, index });
          result.moved += members.length;
        } catch {
          result.failed += members.length;
          // 前一个组没有到达目标位置，停止本窗口，避免拆乱组的顺序。
          break;
        }
      }
      index += members.length;
    }
  }
  return result;
}
