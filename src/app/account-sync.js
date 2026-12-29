import browser from '../platform/browser.js';
import { GROUP_COLORS, SCHEMA_VERSION, loadConfig, saveConfig, validateConfig } from './store.js';

const KEY = 'logictab:account-config';
const ITEM_LIMIT = 8192;

export class AccountSyncError extends Error {}

// 本机和 JSON 允许额外字段。跨设备只接受已知配置，遇到未知字段整份拒绝。
function only(value, keys) {
  return !value || Object.keys(value).every(key => keys.includes(key));
}

function knownTitle(spec) {
  return only(spec, ['enabled', 'rules', 'testCases']) &&
    (spec?.rules || []).every(entry =>
      only(entry, ['titlePattern', 'titleFlags', 'urlPattern', 'replacement', 'description']) &&
      [undefined, '', 'i'].includes(entry.titleFlags)) &&
    (spec?.testCases || []).every(row => only(row, ['title', 'url']));
}

function checkConfig(config) {
  if (config?.schemaVersion !== SCHEMA_VERSION || !validateConfig(config).ok) {
    throw new AccountSyncError('配置版本不兼容或校验失败，已停止同步。');
  }
  if (!only(config, ['schemaVersion', 'language', 'clickAction', 'groupsFirst', 'autoUpdateGroupRules',
    'showActionResult', 'colorTheme', 'customColorThemes', 'globalTitleRule', 'rules']) ||
    !knownTitle(config.globalTitleRule) ||
    !(config.customColorThemes || []).every(theme =>
      only(theme, ['id', 'name', 'colors']) && only(theme.colors, GROUP_COLORS)) ||
    !config.rules.every(rule =>
      only(rule, ['id', 'name', 'enabled', 'color', 'note', 'patterns', 'tabGroup', 'marker', 'titleRule']) &&
      only(rule.tabGroup, ['enabled', 'minTabs', 'strictMode']) &&
      only(rule.marker, ['enabled', 'border', 'nameplate']) &&
      only(rule.marker?.border, ['sides', 'width', 'opacity']) &&
      only(rule.marker?.nameplate, ['positions', 'size', 'fontSize', 'opacity', 'style']) &&
      [undefined, 'diagonal', 'horizontal'].includes(rule.marker?.nameplate?.style) &&
      knownTitle(rule.titleRule))) {
    throw new AccountSyncError('配置含不支持的字段，已停止同步。请检查配置或使用 JSON 备份。');
  }
}

// 整份压缩后单键替换，不分片、不预先删除旧副本。键和编码后的值均为 ASCII。
async function encode(config) {
  const stream = new Blob([JSON.stringify(config)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const record = { version: 1, savedAt: Date.now(), data: '' };
  const limit = browser.storage.sync.QUOTA_BYTES_PER_ITEM || ITEM_LIMIT;
  if (KEY.length + JSON.stringify(record).length + 4 * Math.ceil(bytes.length / 3) > limit) {
    throw new AccountSyncError('压缩后仍超出浏览器单项容量，未上传。请改用 JSON 备份。');
  }
  record.data = btoa(String.fromCharCode(...bytes));
  return record;
}

async function decode(record) {
  if (record?.version !== 1 || !only(record, ['version', 'savedAt', 'data'])) {
    throw new AccountSyncError('账号副本版本不兼容，已停止同步。请检查扩展版本。');
  }
  try {
    if (!Number.isSafeInteger(record.savedAt) || !Number.isFinite(new Date(record.savedAt).getTime()) ||
        typeof record.data !== 'string') throw new Error();
    const bytes = Uint8Array.from(atob(record.data), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).json();
  } catch {
    throw new AccountSyncError('账号副本损坏，已停止同步。请检查浏览器同步状态。');
  }
}

async function readCopies() {
  const [local, data] = await Promise.all([loadConfig(), browser.storage.sync.get(KEY)]);
  if (local.errors) throw new AccountSyncError('本机配置校验失败，已停止同步。');
  return { local: local.source === 'storage' ? local.config : null, record: data[KEY] };
}

export async function prepareAccountSync(upload) {
  const before = await readCopies();
  const { local, record } = before;
  if (upload && !local) throw new AccountSyncError('本机尚未保存配置，请先保存并应用。');
  if (!upload && record === undefined) throw new AccountSyncError('未找到账号副本，请检查浏览器同步设置或稍后重试。');
  if (local) checkConfig(local);
  const remote = record === undefined ? null : await decode(record);
  if (record !== undefined) checkConfig(remote);
  const next = upload ? await encode(local) : null;

  return {
    localCount: local?.rules.length,
    remoteCount: remote?.rules.length,
    savedAt: record?.savedAt,
    async commit() {
      // 串行化本机多个设置页的确认。其他设备的变更只能在浏览器同步到达后检测。
      return navigator.locks.request(KEY, async () => {
        if (JSON.stringify(await readCopies()) !== JSON.stringify(before)) {
          throw new AccountSyncError('本机配置或账号副本已更新，请重新核对后再试。');
        }
        if (upload) {
          await browser.storage.sync.set({ [KEY]: { ...next, savedAt: Date.now() } });
          return;
        }
        const result = await saveConfig(remote);
        if (!result.ok) throw new AccountSyncError('配置版本不兼容或校验失败，已停止同步。');
      });
    }
  };
}
