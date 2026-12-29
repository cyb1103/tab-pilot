import { websitePattern } from './manual-group-rule.js';
import { colorOf } from './group-colors.js';
import { expandPatterns, globToRegExp } from './rules.js';

// 与保存时一样先扩写简写。遇到通配符、查询或片段，只用前面确定的路径判断重叠。
function existingPaths(existing) {
  const paths = [];
  for (const rule of existing) {
    for (const pattern of expandPatterns(rule.patterns)) {
      const match = /^(\S+?:\/\/[^/]+)(\/.*)$/.exec(pattern);
      if (!match) continue;
      const prefix = match[2].split(/[*?#]/, 1)[0];
      paths.push({ name: rule.name.trim(), site: globToRegExp(`${match[1]}/*`), prefix });
    }
  }
  return paths;
}

// /a/* 同时包含 /a 和 /a/b。按完整路径段取最短前缀，父子路径也不能互相覆盖。
function separatePath(pathname, others) {
  let prefix = '/';
  for (const part of pathname.slice(1).split('/')) {
    if (part.includes('*')) return null;
    prefix += part + '/';
    if (part && !others.some(path => prefix.startsWith(path.prefix) || path.prefix.startsWith(prefix))) {
      return prefix + '*';
    }
  }
  return null;
}

/** 从指定窗口的原生分组生成草稿；已有同名规则（含停用规则）保持不变。 */
export function rulesFromGroups(existing, groups, tabs, windowId, createId, { target, onOverlap } = {}) {
  const existingNames = new Set(existing.map(rule => rule.name.trim()));
  const ids = new Set(existing.map(rule => rule.id));
  const members = new Map();
  for (const tab of tabs.filter(tab => tab.windowId === windowId).slice().sort((a,b) => a.index-b.index)) {
    if (tab.pinned || !Number.isInteger(tab.groupId) || tab.groupId < 0) continue;
    if (!members.has(tab.groupId)) members.set(tab.groupId, []);
    members.get(tab.groupId).push(tab);
  }
  const scoped = groups.filter(group => group.windowId === windowId)
    .slice().sort((a,b) => (members.get(a.id)?.[0]?.index ?? Infinity) - (members.get(b.id)?.[0]?.index ?? Infinity));
  const targetGroupId = target?.groupId ?? -1;
  if (target && (target.windowId !== windowId || !websitePattern(target.url))) return [];
  if (target && targetGroupId === -1) {
    members.set(-1, [target]);
    scoped.push({ id: -1, color: target.color });
  }

  // 右键只生成目标组，其他组和已跳过的同名规则仍参与冲突检查。
  const reserved = existingPaths(existing);
  const sites = new Map();
  const sources = [];
  for (const group of scoped) {
    const selected = target && group.id === targetGroupId;
    const name = group.title?.trim() || (selected ? new URL(target.url).host : '');
    if (!name) continue;
    for (const tab of members.get(group.id) || []) {
      if (!websitePattern(tab.url)) continue;
      const { origin, pathname, host } = new URL(tab.url);
      if (host.includes('*')) continue;
      if (!sites.has(origin)) sites.set(origin, reserved.filter(path => path.site.test(origin + '/')));
      const paths = sites.get(origin);
      paths.push({ name, prefix: pathname.endsWith('/') ? pathname : pathname + '/' });
      if (!existingNames.has(name) && (!target || selected)) {
        sources.push({ group, name, origin, pathname, paths });
      }
    }
  }

  const drafts = new Map();
  for (const { group, name, origin, pathname, paths } of sources) {
    const others = paths.filter(path => path.name !== name);
    const suffix = others.length ? separatePath(pathname, others) : '/*';
    if (others.length) onOverlap?.({ origin, names: [...new Set(paths.map(path => path.name))], skipped: !suffix });
    if (!suffix) continue;
    const pattern = origin + suffix;
    if (drafts.has(name)) {
      const rule = drafts.get(name);
      if (!rule.patterns.includes(pattern)) rule.patterns.push(pattern);
      continue;
    }
    let id;
    let attempts = 0;
    do {
      if (++attempts > 100) throw new Error('无法生成唯一的规则 id');
      id = createId();
    } while (typeof id !== 'string' || !id.trim() || ids.has(id));
    ids.add(id);
    drafts.set(name, { id, name, enabled: true, color: colorOf(group),
      tabGroup: { enabled: true, strictMode: false, minTabs: 1 }, note: '', patterns: [pattern] });
  }
  return [...drafts.values()];
}
