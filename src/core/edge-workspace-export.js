import { GROUP_COLORS } from './group-colors.js';
import { DEFAULT_HIGHLIGHT } from './highlight.js';

export function buildWorkspacePrompt(windows, language = 'zh') {
  const colors = GROUP_COLORS.join(', ');
  const highlight = JSON.stringify({ ...DEFAULT_HIGHLIGHT, enabled: true });
  const instructions = language === 'en' ? [
    'Help me create TabPilot automatic tab group rules from my open Edge tabs.',
    'The JSON lists open windows. Each tab’s groupId refers to a group in that window. A null groupId means the tab is ungrouped. Edge workspace names and membership are unavailable. Use window boundaries only as context.',
    'Use existing tab groups and their names as a starting point. For ungrouped pages, suggest an existing group, a new group, or leaving them ungrouped. Explain each recommendation briefly.',
    'Use page titles as context. Write reusable HTTP(S) URL patterns. When a whole host belongs to one group, use a pattern such as https://example.com/*. Keep production and test subdomains distinct. On shared hosts, keep the shortest stable path or identifier that distinguishes groups. Omit incidental account IDs, tracking parameters, and sign-in redirects. Use * as the wildcard and write dots and colons literally. Put specific rules first. Flag conflicting or uncertain matches for review.',
    `Give every rule a color from ${colors}. Reserve the strongest visual contrasts for different environments of the same service first. For example, production could be orange and test blue. Use names or URLs to identify environments. Groups that differ only by function, such as video, image, and music sites, may use neighboring colors. If colors are scarce, reuse colors among functional groups first.`,
    `Enable in-page highlighting for every generated group. Set each rule’s highlight field to ${highlight} so matching pages display a four-sided border and the group name in the upper-left corner.`,
    'Give the recommendations first, then one valid JSON code block that I can paste into Global settings → Config management → Paste JSON… → Append rule groups. Use schemaVersion 2 and a rules array. Every rule must include a unique nonempty id, name, enabled set to true, color, highlight, and a nonempty patterns array.'
  ] : [
    '请根据我在 Edge 中打开的网页，生成 TabPilot 自动分组规则。',
    '以下 JSON 按已打开的窗口组织。每个标签页的 groupId 对应同一窗口 groups 中的 id，null 表示尚未加入标签组。Edge 工作区名称和归属未知，窗口边界仅供参考。',
    '优先沿用已有标签组的分类和组名。对未分组的网页，分别建议加入已有组、新建一组或继续不归组，并简要说明理由。',
    '网页标题用作分类参考。为 HTTP(S) 网页生成可复用的匹配模式。整站属于同一组时，使用类似 https://example.com/* 的域名规则。生产和测试使用不同子域名时，分别匹配各自的域名。同一域名跨组时，只保留能区分业务的最短稳定路径或标识。省略无关的账号编号、跟踪参数和登录回跳地址。用 * 表示通配，直接写网址中的点和冒号。具体规则排在宽泛规则之前，归属冲突或不确定的网页单独列出。',
    `每条规则的 color 从 ${colors} 中选。先为同一业务的不同环境留出视觉差异最大的颜色，例如生产可选 orange、测试可选 blue。根据组名或网址识别环境。仅功能不同的组可以用近色，例如视频、图片、音乐网站。颜色不够时优先在功能组间复用，保留同一业务各环境的色差。`,
    `每个新生成的组都默认开启页面内突出显示。将每条规则的 highlight 设为 ${highlight}，让匹配的网页显示四边边框和左上角组名。`,
    '先给出分组建议，再用一个合法的 JSON 代码块输出可在「全局配置 → 配置管理 → 粘贴 JSON… → 追加规则组」导入的配置。顶层使用 schemaVersion 2 和 rules 数组。每条规则都必须包含唯一非空 id、组名 name、值为 true 的 enabled、color、highlight 和非空 patterns 数组。'
  ];
  return instructions.join('\n\n') + '\n\n' + JSON.stringify({ windows }, null, 2);
}
