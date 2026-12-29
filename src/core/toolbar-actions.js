/** 按域名整理只在 popup 中手动执行，不作为默认图标行为写入配置。 */
export const CLICK_ACTION_OPTIONS = [
  ['actionMenu', '弹出动作菜单'],
  ['syncCollapseInactive', '折叠非活动标签页群组'],
  ['syncCollapseAll', '折叠所有标签页群组'],
  ['renameTab', '标签页重命名'],
  ['findDuplicateTabs', '查找重复标签'],
  ['organizeByRules', '按规则重新分组']
];
export const TOOLBAR_ACTIONS = [...CLICK_ACTION_OPTIONS, ['groupByDomain', '按域名整理未分组标签']];
export const SYNC_ACTIONS = ['sync', 'organizeByRules', 'syncCollapseInactive', 'syncCollapseAll'];
