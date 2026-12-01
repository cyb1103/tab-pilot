import { t } from './i18n.js';

export function duplicateUrl(url) {
  if (!/^https?:\/\//i.test(url)) return null;
  const hash = url.indexOf('#');
  const address = hash === -1 ? url : url.slice(0, hash);
  const query = address.indexOf('?');
  if (query === -1) return url;

  // 【假设】utm_ 为小写查询参数名前缀。只解码名称作判断，其余字段的顺序、编码和片段原样保留。
  const fields = address.slice(query + 1).split('&');
  const kept = fields.filter(field => {
    const encodedName = field.split('=', 1)[0];
    const name = new URLSearchParams('name=' + encodedName).get('name');
    return !name.startsWith('utm_');
  });
  if (kept.length === fields.length) return url;
  const search = kept.join('&');
  return address.slice(0, query) + (search ? '?' + search : '') + url.slice(address.length);
}

export async function showDuplicateTabs(api, doc, view, currentWindowId) {
  const list = doc.getElementById('duplicateList');
  const status = doc.getElementById('status');
  status.hidden = false;
  status.className = '';
  status.textContent = t('正在查找重复标签…');
  let windows, groups;
  try {
    [windows, groups] = await Promise.all([
      api.windows.getAll({ populate: true, windowTypes: ['normal'] }),
      api.tabGroups.query({})
    ]);
  } catch {
    status.className = 'error';
    status.textContent = t('无法读取标签页或标签组，请重新打开面板。');
    return;
  }

  const groupNames = new Map(groups.map(group => [group.id, group.title]));
  const byUrl = new Map();
  const regularWindows = windows.filter(win => !win.incognito);
  for (const [index, win] of regularWindows.entries()) {
    const windowLabel = win.id === currentWindowId ? t('当前窗口') : t('窗口 {n}').replace('{n}', index + 1);
    for (const tab of win.tabs) {
      const url = duplicateUrl(tab.url || tab.pendingUrl);
      if (!url) continue;
      if (!byUrl.has(url)) byUrl.set(url, []);
      byUrl.get(url).push({ tab, windowLabel });
    }
  }

  const duplicates = [...byUrl].filter(([, copies]) => copies.length > 1);
  if (!duplicates.length) {
    status.textContent = t('没有找到重复网页。');
    return;
  }
  const total = duplicates.reduce((sum, [, copies]) => sum + copies.length, 0);
  status.textContent = t('{urls} 个重复网址，共 {tabs} 个标签页')
    .replace('{urls}', duplicates.length).replace('{tabs}', total);
  list.hidden = false;
  for (const [url, copies] of duplicates) {
    const section = doc.createElement('section');
    const heading = doc.createElement('h2');
    heading.textContent = url;
    section.append(heading);
    for (const { tab, windowLabel } of copies) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = tab.title || tab.url || tab.pendingUrl;
      const location = doc.createElement('small');
      const group = tab.groupId >= 0 ? groupNames.get(tab.groupId) || t('未命名标签组') : t('未分组');
      location.textContent = [windowLabel, group, t('第 {n} 个标签页').replace('{n}', tab.index + 1)].join(' · ');
      button.append(location);
      button.addEventListener('click', async () => {
        try {
          const current = await api.tabs.get(tab.id);
          if (current.incognito || duplicateUrl(current.url || current.pendingUrl) !== url) throw new Error('Tab changed');
          const selected = await api.tabs.update(tab.id, { active: true });
          const target = await api.windows.get(selected?.windowId ?? current.windowId);
          const bringForward = target.state === 'minimized' ? { state: 'normal', focused: true } : { focused: true };
          await api.windows.update(target.id, bringForward);
          view.close();
        } catch {
          status.className = 'error';
          status.textContent = t('标签页已变化或无法切换，请重新打开面板。');
        }
      });
      section.append(button);
    }
    list.append(section);
  }
}
