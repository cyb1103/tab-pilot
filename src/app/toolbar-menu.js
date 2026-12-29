import { websitePattern } from '../core/manual-group-rule.js';

const OPTIONS_MENU_ID = 'logictab-options';

/** 标签页菜单只处理用户右键选中的 HTTP(S) 标签。 */
export function registerTabMenu(api, id, message, onClick, onError) {
  const menus = api.menus || api.contextMenus;
  if (!menus) return;
  api.runtime.onInstalled.addListener(async () => {
    try {
      await menus.remove(id).catch(() => {});
      menus.create({ id, title: api.i18n.getMessage(message),
        contexts: ['tab'], documentUrlPatterns: ['http://*/*', 'https://*/*'] }, () => {
        if (api.runtime.lastError) onError(api.runtime.lastError.message);
      });
    } catch (err) { onError(String(err)); }
  });
  menus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== id || !Number.isInteger(tab?.id) || !Number.isInteger(tab?.windowId) ||
        !websitePattern(tab.url)) return;
    return onClick(tab).catch(err => onError(String(err)));
  });
}

export function registerRuleDraftMenu(api, onError) {
  registerTabMenu(api, 'logictab-rule-draft', 'ruleDraftMenu', async tab => {
    const page = api.runtime.getURL('src/ui/options.html');
    const tabs = await api.tabs.query({ windowId: tab.windowId });
    const editor = tabs.find(item => item.url === page || item.url?.startsWith(page + '#'));
    // 同页片段导航保留编辑状态，网址和群组名称不写入配置页地址。
    const url = `${page}#draft=${tab.id}`;
    if (editor) await api.tabs.update(editor.id, { url, active: true });
    else await api.tabs.create({ windowId: tab.windowId, url });
  }, onError);
}

/** Firefox 图标右键菜单；菜单持久化，后台唤醒时只重挂事件监听。 */
export function registerToolbarMenu(api, onError = () => {}) {
  if (!api.menus) return;
  api.runtime.onInstalled.addListener(async () => {
    try {
      // 安装或重载时替换当前菜单项，避免重复。
      await api.menus.remove(OPTIONS_MENU_ID).catch(() => {});
      api.menus.create({
        id: OPTIONS_MENU_ID,
        title: api.i18n.getMessage('optionsMenu'),
        contexts: ['action']
      }, () => {
        if (api.runtime.lastError) onError(api.runtime.lastError.message);
      });
    } catch (err) {
      onError(String(err));
    }
  });
  api.menus.onClicked.addListener((info) => {
    if (info.menuItemId === OPTIONS_MENU_ID) {
      return api.runtime.openOptionsPage().catch(err => onError(String(err)));
    }
  });
}
