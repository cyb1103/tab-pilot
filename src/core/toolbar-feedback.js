/** 工具栏结果只描述已完成的动作，不使用批量归组中的估算数量。 */
export function toolbarFeedback(result, language, failed = false) {
  const en = language === 'en';
  if (failed) return en ? 'LogicTab: Action failed. Try again.' : 'LogicTab：操作失败，请重试。';
  const parts = [];
  if (result.action === 'groupByDomain') {
    if (!result.created && !result.failed) return en ? 'No tabs to group by domain in this window.' : '当前窗口没有可按域名归组的标签页。';
    parts.push(en
      ? `Grouped ${result.grouped} tabs by domain into ${result.created} new ${result.created === 1 ? 'group' : 'groups'}.`
      : `已按域名新建 ${result.created} 个群组，共 ${result.grouped} 个标签页。`);
  } else if (result.action === 'organizeByRules') {
    parts.push(en ? 'LogicTab: Regrouping complete' : 'LogicTab：重新分组完成');
  } else {
    parts.push(en ? 'LogicTab: Sync complete' : 'LogicTab：同步完成');
  }
  const actions = {
    syncCollapseInactive: en ? 'collapsed inactive groups' : '折叠非活动标签页群组',
    syncCollapseAll: en ? 'collapsed all groups' : '折叠所有标签页群组'
  };
  if (actions[result.action]) parts.push(`${actions[result.action]} ${result.collapsed}`);
  if (result.failed) parts.push(en ? `${result.failed} failed` : `${result.failed} 项失败`);
  return parts.join(' · ');
}
