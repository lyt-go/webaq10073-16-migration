// 路线图册访问记录：版本化存储 / 非破坏性迁移 / 来源谱系 / 证据门槛。
//
// 存储约定：
// - LEGACY_KEY（bundle-audit-desk:route-visits）：旧发布（格式 v1）唯一拥有的数组，
//   旧版页面只读写它；迁移过程绝不改写或删除其中的原记录。
// - V2_KEY（bundle-audit-desk:route-visits-v2）：版本 2 台账，包含
//   { schemaVersion:2, migratedAt, legacy:[v1 原记录的只读快照], records:[v2 记录] }。
// - REVIEW_KEY（bundle-audit-desk:stage-reviews-v2）：阶段对照与领用台账。

export const LEGACY_KEY = 'bundle-audit-desk:route-visits';
export const V2_KEY = 'bundle-audit-desk:route-visits-v2';
export const REVIEW_KEY = 'bundle-audit-desk:stage-reviews-v2';

export const FORMAT_V1 = 1;
export const FORMAT_V2 = 2;

export const CHANGE_EVENT = 'route-desk:changed';
export const CLAIM_REQUEST_EVENT = 'route-desk:claim-request';
export const SHOW_RECORD_EVENT = 'route-desk:show-record';

export function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function emitChange(detail = {}) {
  try {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail }));
  } catch {
    /* 非浏览器环境或事件不可用时忽略 */
  }
}

export function shortId(id) {
  if (!id) return '—';
  return String(id).slice(0, 8);
}

export function loadLegacyRecords() {
  const value = readJSON(LEGACY_KEY, []);
  return Array.isArray(value) ? value.filter(r => r && typeof r === 'object') : [];
}

export function loadV2State() {
  const state = readJSON(V2_KEY, null);
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { schemaVersion: FORMAT_V2, migratedAt: null, legacy: [], records: [] };
  }
  return {
    schemaVersion: FORMAT_V2,
    migratedAt: typeof state.migratedAt === 'string' ? state.migratedAt : null,
    legacy: Array.isArray(state.legacy) ? state.legacy.filter(r => r && typeof r === 'object') : [],
    records: Array.isArray(state.records) ? state.records.filter(r => r && typeof r === 'object') : [],
  };
}

/**
 * 把现用的 v1 访问记录迁移进版本 2 台账。
 * 原记录仍保留在 LEGACY_KEY；这里只保存带 migratedFrom 的快照，
 * 快照保持 v1 形态（查看顺序 + 请求读数），绝不补造新版时点。
 * 幂等：按原记录 id 去重；旧标签在迁移之后新保存的 v1 记录也会在每次读取时补迁。
 */
export function migrateLegacyRecords() {
  const state = loadV2State();
  const legacy = loadLegacyRecords();
  const known = new Set(state.legacy.map(r => r.migratedFrom ?? r.id).filter(Boolean));
  let imported = 0;
  for (const record of legacy) {
    if (!record.id || known.has(record.id)) continue;
    state.legacy.push({
      ...record,
      format: FORMAT_V1,
      migratedFrom: record.id,
      migratedAt: new Date().toISOString(),
    });
    known.add(record.id);
    imported += 1;
  }
  if (imported > 0 || state.migratedAt == null) {
    state.migratedAt = state.migratedAt ?? new Date().toISOString();
    writeJSON(V2_KEY, state);
  }
  return { state, imported };
}

export function saveV2Record(record) {
  const { state } = migrateLegacyRecords();
  state.records.unshift(record);
  writeJSON(V2_KEY, state);
  emitChange({ type: 'record-saved', recordId: record.id, format: FORMAT_V2 });
  return record;
}

/** 统一读取所有可复核的路线访问记录（v2 新记录 + 已迁移/实时的 v1 原记录）。 */
export function listRouteRecords() {
  const { state } = migrateLegacyRecords();
  const rows = [];
  for (const record of state.records) {
    rows.push({ ...record, format: FORMAT_V2, edition: FORMAT_V2, rowKey: record.id });
  }
  for (const record of state.legacy) {
    rows.push({
      ...record,
      format: FORMAT_V1,
      edition: FORMAT_V1,
      rowKey: `legacy:${record.migratedFrom ?? record.id}`,
    });
  }
  // 最新保存在前：v2 有 savedAt；v1 保持其在旧数组中的相对顺序（旧数组本身最新在前）。
  return rows.map((row, index) => ({ ...row, __order: index }))
    .sort((a, b) => recordSortTime(b) - recordSortTime(a) || a.__order - b.__order)
    .map(({ __order, ...row }) => row);
}

function recordSortTime(record) {
  if (Number.isFinite(record.savedAt)) return record.savedAt;
  const parsed = Date.parse(record.createdAt ?? record.migratedAt ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

export function findRouteRecord(idOrRowKey) {
  if (!idOrRowKey) return null;
  const records = listRouteRecords();
  return records.find(r => r.rowKey === idOrRowKey || r.id === idOrRowKey || `legacy:${r.id}` === idOrRowKey) ?? null;
}

/** 沿 previousId 链找到最原始的那条访问记录（原访问）。 */
export function resolveRoot(record, records = listRouteRecords()) {
  const byId = new Map();
  for (const r of records) byId.set(r.id, r);
  let current = record;
  const seen = new Set();
  while (current?.previousId && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = byId.get(current.previousId);
    if (!parent) break; // 来源记录不在当前台账中，停在已有的最上游
    current = parent;
  }
  return current;
}

/** 找出从某条原始记录谱系下来的所有复跑（含根记录自身），按格式分组。 */
export function rerunsOfRoot(rootId, records = listRouteRecords()) {
  if (!rootId) return { root: null, legacy: [], v2: [], all: [] };
  const root = records.find(r => r.id === rootId) ?? null;
  const descendants = records.filter(r => r.id !== rootId && (r.rootId === rootId || belongsToRoot(r, rootId, records)));
  const all = root ? [root, ...descendants] : descendants;
  return {
    root,
    legacy: all.filter(r => (r.format ?? FORMAT_V1) === FORMAT_V1),
    v2: all.filter(r => r.format === FORMAT_V2),
    all,
  };
}

function belongsToRoot(record, rootId, records) {
  const byId = new Map(records.map(r => [r.id, r]));
  let current = record;
  const seen = new Set();
  while (current?.previousId && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.previousId === rootId) return true;
    current = byId.get(current.previousId);
    if (!current) return false;
  }
  return false;
}

/** 一条记录在业务上“能办理什么”。新旧格式的能力严格分开。 */
export function capabilitiesOf(record) {
  if (!record) return [];
  if (record.format === FORMAT_V2) {
    return [
      { key: 'stage-two-times', label: '核对实际响应 / 可见两项时点' },
      { key: 'transfer-proof', label: '核验本次实际传输或缓存复用' },
      { key: 'order-review', label: '保留查看顺序复核' },
    ];
  }
  return [
    { key: 'view-order', label: '复核查看顺序' },
    { key: 'legacy-requests', label: '复核旧版请求读数' },
    { key: 'cannot-stage', label: '不能充当新版阶段时点证据' },
  ];
}

export function viewSequence(record) {
  const views = Array.isArray(record.views) ? record.views : [];
  return views.map(v => `${v.section ?? ''}｜${v.view ?? ''}`);
}

export function northChartStages(record) {
  if (!record || !Array.isArray(record.stages)) return [];
  return record.stages.filter(s => s?.section === '北坡' && (s.stage === 'chart' || s.label === '高程详图' || s.view === '高程详图'));
}

/**
 * 阶段证据门槛。
 * requireTransfer=true 时，必须存在一次“图片本体实际传输”的北坡高程详图阶段
 * （network==='transfer'，即完整 200 响应）；缓存/记忆复用/304 再验证都不算。
 */
export function evaluateStageEvidence(record, { requireTransfer = false } = {}) {
  if (!record) return { ok: false, code: 'MISSING', reasons: ['证据记录不存在'] };
  if (record.format !== FORMAT_V2) {
    return {
      ok: false,
      code: 'NOT_V2',
      reasons: ['旧版记录只保存查看顺序与请求读数，没有版本 2 的响应 / 可见两项时点，不能作为新版阶段证据'],
    };
  }
  const charts = northChartStages(record);
  const withTwoPoints = charts.filter(s => Number.isFinite(s.responseAt) && Number.isFinite(s.visibleAt));
  const transferStages = charts.filter(s => s.network === 'transfer');
  const reusedStages = charts.filter(s => s.reused === true || s.network === 'cache' || s.network === 'memory-cache' || s.network === 'revalidated');
  const actualTransferBytes = charts.reduce((sum, s) => sum + (Number.isFinite(s.transferBytes) ? s.transferBytes : (s.resource?.transferSize ?? 0)), 0);
  const reasons = [];
  if (charts.length === 0) reasons.push('该补件没有真正打开北坡高程详图（只看到路段概要也不算）');
  if (charts.length > 0 && withTwoPoints.length === 0) reasons.push('北坡高程详图缺少“实际响应”或“可见”时点');
  if (requireTransfer && transferStages.length === 0) {
    reasons.push('该证据的北坡高程详图为缓存复用 / 再验证，没有本次图片本体实际传输，不能通过仍要求测量实际传输的复核');
  }
  return {
    ok: reasons.length === 0,
    code: reasons.length === 0 ? 'OK' : 'INSUFFICIENT',
    reasons,
    charts,
    withTwoPoints,
    transferStages,
    reusedStages,
    actualTransferBytes,
    hasActualTransfer: transferStages.length > 0,
    cacheOnly: charts.length > 0 && transferStages.length === 0,
  };
}

export function formatMs(value) {
  if (!Number.isFinite(value)) return '—';
  return `${Math.round(value)} ms`;
}

export function networkBadge(stage) {
  if (!stage) return { text: '无网络读数', tone: 'unknown' };
  if (stage.network === 'transfer') {
    return { text: `实际传输 ${stage.transferBytes ?? stage.resource?.transferSize ?? 0} B`, tone: 'transfer' };
  }
  if (stage.network === 'memory-cache') return { text: '同页复用 · 无新增网络', tone: 'cache' };
  if (stage.network === 'cache') return { text: '缓存复用 · 无新增传输', tone: 'cache' };
  if (stage.network === 'revalidated') return { text: '条件再验证 · 图片本体取自缓存', tone: 'cache' };
  return { text: '网络情况未明', tone: 'unknown' };
}
