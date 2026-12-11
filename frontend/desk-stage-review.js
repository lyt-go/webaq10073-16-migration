// 阶段对照与领用台账（版本 2）。
//
// 核心不变量：
// 1. 每笔领用按 evidenceId 钉住一条具体的版本 2 补件，不以“最后写入”或
//    “同一个原记录号（rootId/previousId）”替换已领证据；
// 2. 一次对照同时只有一笔在办领用；改用晚到补件必须先明确终止原领用，
//    原领用的已生效读数作为 retainedReadings 永久保留；
// 3. 复核门槛分“阶段时点可见”与“要求本次实际传输”两档；
//    缓存复用证据可以通过前者，不能通过后者；
// 4. 旧版 v1 记录只能办理旧版事项，永远不能被领用为新版阶段证据。

import {
  FORMAT_V1,
  FORMAT_V2,
  REVIEW_KEY,
  CHANGE_EVENT,
  SHOW_RECORD_EVENT,
  readJSON,
  writeJSON,
  emitChange,
  listRouteRecords,
  findRouteRecord,
  rerunsOfRoot,
  capabilitiesOf,
  evaluateStageEvidence,
  formatMs,
  networkBadge,
  shortId,
  viewSequence,
} from './desk-store.js';

const CLAIM_STATES = {
  applied: '已申请领用（待领取）',
  claimed: '已领取（待确认）',
  confirmed: '已确认受理',
  terminated: '已终止（读数保留）',
};

const REQUIREMENTS = {
  visibility: { label: '阶段时点可见', requireTransfer: false },
  transfer: { label: '要求本次实际传输', requireTransfer: true },
};

function h(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, onClick, className) {
  const node = h('button', label, className);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

export function readReviewState() {
  const state = readJSON(REVIEW_KEY, null);
  if (!state || typeof state !== 'object') {
    return { schemaVersion: FORMAT_V2, comparisons: [], claims: [], events: [] };
  }
  return {
    schemaVersion: FORMAT_V2,
    comparisons: Array.isArray(state.comparisons) ? state.comparisons : [],
    claims: Array.isArray(state.claims) ? state.claims : [],
    events: Array.isArray(state.events) ? state.events : [],
  };
}

function persist(state) {
  writeJSON(REVIEW_KEY, state);
  emitChange({ type: 'review-changed' });
}

function logEvent(state, type, detail) {
  state.events.unshift({ id: crypto.randomUUID(), at: new Date().toISOString(), type, ...detail });
  if (state.events.length > 200) state.events.length = 200;
}

function claimSnapshot(record) {
  const evaluation = evaluateStageEvidence(record);
  return {
    evidenceId: record.id,
    format: FORMAT_V2,
    rootId: record.rootId ?? null,
    previousId: record.previousId ?? null,
    viewSequence: viewSequence(record),
    stages: (record.stages ?? []).map(s => ({
      id: s.id,
      section: s.section,
      stage: s.stage,
      label: s.label,
      requestedAt: s.requestedAt ?? null,
      responseAt: s.responseAt ?? null,
      visibleAt: s.visibleAt ?? null,
      responseAtIso: s.responseAtIso ?? null,
      visibleAtIso: s.visibleAtIso ?? null,
      network: s.network ?? 'unknown',
      reused: Boolean(s.reused),
      transferBytes: s.transferBytes ?? s.resource?.transferSize ?? 0,
    })),
    evidence: record.evidence ?? null,
    evaluation: { ok: evaluation.ok, reasons: evaluation.reasons, actualTransferBytes: evaluation.actualTransferBytes, cacheOnly: evaluation.cacheOnly },
  };
}

function activeClaimOf(comparison, state) {
  return state.claims.find(c => c.id === comparison.activeClaimId)
    ?? state.claims.find(c => c.comparisonId === comparison.id && ['applied', 'claimed', 'confirmed'].includes(c.state))
    ?? null;
}

// ---------------- 动作（数据层，可被页面或 window.__routeDesk 调用） ----------------

export function createComparison({ rootRecordId, requirement = 'visibility', title = '' } = {}) {
  const root = findRouteRecord(rootRecordId);
  if (!root) throw new Error('请选择一条原始北坡测量作为来源');
  if (!REQUIREMENTS[requirement]) requirement = 'visibility';
  const state = readReviewState();
  const sameRoot = state.comparisons.filter(c => c.rootRecordId === root.id);
  const round = sameRoot.length + 1;
  const comparison = {
    id: crypto.randomUUID(),
    round,
    title: title || `北坡阶段对照 · 第 ${round} 轮浏览器比较`,
    rootRecordId: root.id,
    rootLabel: `${root.viewport ?? ''} · ${viewSequence(root).slice(0, 3).join('、')}`,
    requirement,
    status: 'open', // open | accepted
    createdAt: new Date().toISOString(),
    activeClaimId: null,
    acceptedClaimId: null,
    reviewRuns: [],
  };
  state.comparisons.unshift(comparison);
  logEvent(state, 'comparison-created', { comparisonId: comparison.id, rootRecordId: root.id, requirement });
  persist(state);
  return comparison;
}

export function applyClaim({ comparisonId, evidenceId, operator = '新版经办人' } = {}) {
  const state = readReviewState();
  const comparison = state.comparisons.find(c => c.id === comparisonId);
  if (!comparison) throw new Error('阶段对照不存在，请先发起对照');
  const evidence = findRouteRecord(evidenceId);
  if (!evidence) throw new Error('请选择一条版本 2 的新版补件');
  if (evidence.format !== FORMAT_V2) {
    throw new Error('旧版 v1 记录只能办理旧版查看顺序事项，不能领用为新版阶段证据');
  }
  const active = activeClaimOf(comparison, state);
  if (active) {
    throw new Error(`该对照已有在办领用（${shortId(active.evidenceId)} · ${CLAIM_STATES[active.state]}）；请先明确终止原领用，或使用“改用所选补件”`);
  }
  const claim = {
    id: crypto.randomUUID(),
    comparisonId,
    evidenceId: evidence.id,
    operator,
    state: 'applied',
    createdAt: new Date().toISOString(),
    claimedAt: null,
    confirmedAt: null,
    terminatedAt: null,
    terminateReason: null,
    snapshot: claimSnapshot(evidence),
    retainedReadings: claimSnapshot(evidence),
    switchFromClaimId: null,
    supersededByClaimId: null,
  };
  state.claims.unshift(claim);
  comparison.activeClaimId = claim.id;
  logEvent(state, 'claim-applied', { comparisonId, claimId: claim.id, evidenceId: evidence.id });
  persist(state);
  return claim;
}

export function advanceClaim(claimId, next) {
  const state = readReviewState();
  const claim = state.claims.find(c => c.id === claimId);
  if (!claim) throw new Error('领用记录不存在');
  const comparison = state.comparisons.find(c => c.id === claim.comparisonId);
  if (next === 'claim') {
    if (claim.state !== 'applied') throw new Error('只有已申请的领用可以领取');
    claim.state = 'claimed';
    claim.claimedAt = new Date().toISOString();
    logEvent(state, 'claim-claimed', { claimId });
  } else if (next === 'confirm') {
    if (claim.state !== 'claimed') throw new Error('只有已领取且待确认的领用可以确认受理');
    claim.state = 'confirmed';
    claim.confirmedAt = new Date().toISOString();
    if (comparison) {
      comparison.status = 'accepted';
      comparison.acceptedClaimId = claim.id;
      comparison.activeClaimId = claim.id;
    }
    logEvent(state, 'claim-confirmed', { claimId, comparisonId: claim.comparisonId, evidenceId: claim.evidenceId });
  } else {
    throw new Error(`未知流转：${next}`);
  }
  persist(state);
  return claim;
}

export function terminateClaim(claimId, reason = '值班人终止领用') {
  const state = readReviewState();
  const claim = state.claims.find(c => c.id === claimId);
  if (!claim) throw new Error('领用记录不存在');
  if (claim.state === 'terminated') return claim;
  claim.state = 'terminated';
  claim.terminatedAt = new Date().toISOString();
  claim.terminateReason = reason;
  // 已生效读数保留在 retainedReadings（创建时即与 snapshot 同值，终止时再显式固化）。
  claim.retainedReadings = claim.snapshot ?? claim.retainedReadings;
  const comparison = state.comparisons.find(c => c.id === claim.comparisonId);
  if (comparison && comparison.activeClaimId === claim.id) comparison.activeClaimId = null;
  if (comparison && comparison.acceptedClaimId === claim.id) {
    comparison.acceptedClaimId = null;
    comparison.status = 'open';
  }
  logEvent(state, 'claim-terminated', { claimId, reason, evidenceId: claim.evidenceId });
  persist(state);
  return claim;
}

/**
 * 改用另一笔晚到补件：明确终止当前在办领用（保留其读数），再为新补件建立领用。
 * 这是“正在办理的原领用须明确终止或者保留已生效的读数”的合规路径（两者同时做到）。
 */
export function switchClaim({ comparisonId, evidenceId, reason = '改用晚到的新版补件', operator = '值班人' } = {}) {
  const state = readReviewState();
  const comparison = state.comparisons.find(c => c.id === comparisonId);
  if (!comparison) throw new Error('阶段对照不存在');
  const nextEvidence = findRouteRecord(evidenceId);
  if (!nextEvidence) throw new Error('请选择要改用的新版补件');
  if (nextEvidence.format !== FORMAT_V2) throw new Error('旧版记录不能作为新版阶段补件');
  const current = activeClaimOf(comparison, state);
  let oldClaim = null;
  if (current) {
    if (current.evidenceId === nextEvidence.id) {
      throw new Error('所选补件就是当前已领用的证据，无需改用');
    }
    oldClaim = terminateClaim(current.id, `${reason}；原领用读数已保留`);
    // terminateClaim / applyClaim 都会各自读盘并落盘；这里在新领用建立后重新读取最新状态再补接替关系。
    const claim = applyClaim({ comparisonId, evidenceId: nextEvidence.id, operator });
    const finalState = readReviewState();
    const created = finalState.claims.find(c => c.id === claim.id) ?? claim;
    created.switchFromClaimId = current.id;
    const old = finalState.claims.find(c => c.id === current.id);
    if (old) old.supersededByClaimId = claim.id;
    logEvent(finalState, 'claim-switched', { comparisonId, fromClaimId: current.id, toClaimId: claim.id, reason });
    persist(finalState);
    const finalComparison = finalState.comparisons.find(c => c.id === comparisonId);
    return { oldClaim, newClaim: created, comparison: finalComparison };
  }
  const claim = applyClaim({ comparisonId, evidenceId: nextEvidence.id, operator });
  return { oldClaim: null, newClaim: claim, comparison };
}

export function runReview({ comparisonId, requirement } = {}) {
  const state = readReviewState();
  const comparison = state.comparisons.find(c => c.id === comparisonId);
  if (!comparison) throw new Error('阶段对照不存在');
  const req = REQUIREMENTS[requirement] ? requirement : comparison.requirement;
  const claim = activeClaimOf(comparison, state);
  if (!claim) throw new Error('该对照还没有在办领用的补件，无法复核');
  const record = findRouteRecord(claim.evidenceId);
  const evaluation = record
    ? evaluateStageEvidence(record, { requireTransfer: REQUIREMENTS[req].requireTransfer })
    : { ok: false, reasons: ['已领用的证据记录在当前台账中不可用'], actualTransferBytes: claim.snapshot?.evaluation?.actualTransferBytes ?? 0 };
  const run = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    requirement: req,
    requirementLabel: REQUIREMENTS[req].label,
    claimId: claim.id,
    evidenceId: claim.evidenceId,
    evidenceState: claim.state,
    passed: evaluation.ok,
    reasons: evaluation.reasons,
    actualTransferBytes: evaluation.actualTransferBytes ?? 0,
    cacheOnly: evaluation.cacheOnly ?? false,
  };
  comparison.reviewRuns.unshift(run);
  logEvent(state, 'review-run', { comparisonId, runId: run.id, passed: run.passed, requirement: req });
  persist(state);
  return run;
}

// ---------------- 界面 ----------------

export function createStageReview(options = {}) {
  const rootSelect = document.querySelector('#comparison-root');
  const requirementSelect = document.querySelector('#comparison-requirement');
  const form = document.querySelector('#comparison-form');
  const list = document.querySelector('#comparison-list');
  const claimLog = document.querySelector('#claim-log');
  const status = document.querySelector('#review-ledger-status');
  let quickEvidenceId = null;

  function setStatus(message, tone = '') {
    status.textContent = message;
    status.className = `ledger-status ${tone}`;
  }

  function evidenceOptions(selectedId) {
    const select = document.createElement('select');
    select.className = 'evidence-select';
    const records = listRouteRecords().filter(r => r.format === FORMAT_V2);
    if (!records.length) {
      select.append(new Option('（还没有版本 2 测量，请先在上方复跑并保存）', ''));
      return select;
    }
    for (const record of records) {
      const ev = record.evidence ?? evaluateStageEvidence(record);
      const mark = ev.completeNorthChart
        ? (ev.hasActualTransfer ? `实际传输 ${ev.actualTransferBytes}B` : '缓存复用')
        : '北坡图不齐';
      const option = new Option(`${shortId(record.id)} · 根 ${shortId(record.rootId)} · ${mark} · ${record.savedAt ? new Date(record.savedAt).toLocaleTimeString() : ''}`, record.id);
      if (record.id === selectedId) option.selected = true;
      select.append(option);
    }
    return select;
  }

  function showRecordButton(recordId, label = '查看来源明细') {
    return button(label, () => {
      window.dispatchEvent(new CustomEvent(SHOW_RECORD_EVENT, { detail: { recordId } }));
    }, 'link-button');
  }

  function renderRootTrace(comparison) {
    const wrap = h('div', null, 'root-trace');
    const { root, legacy, v2 } = rerunsOfRoot(comparison.rootRecordId);
    wrap.append(h('p', null, `原始来源（原访问）：${root ? `${root.viewport ?? ''} 北坡旧测量 ${shortId(root.id)}` : shortId(comparison.rootRecordId)}`));
    if (root) wrap.append(showRecordButton(root.id, '查看原始记录的查看顺序与请求读数'));

    const oldBox = h('div', null, 'rerun-group rerun-legacy');
    oldBox.append(h('p', null, `旧版复跑（v1）${legacy.length ? ` · ${legacy.length} 笔独立依据` : ' · 暂无'}：`));
    for (const r of legacy) {
      const line = h('div', null, 'rerun-line');
      line.append(h('span', `[v1] ${shortId(r.id)} · ${viewSequence(r).length} 次查看`));
      line.append(showRecordButton(r.id, '明细'));
      line.append(h('span', capabilitiesOf(r).map(c => c.label).join('；'), 'capability-text'));
      oldBox.append(line);
    }
    const newBox = h('div', null, 'rerun-group rerun-v2');
    newBox.append(h('p', null, `新版复跑（v2）${v2.length ? ` · ${v2.length} 笔独立依据` : ' · 暂无'}：`));
    for (const r of v2) {
      const ev = r.evidence ?? evaluateStageEvidence(r);
      const line = h('div', null, 'rerun-line');
      line.append(h('span', `[v2] ${shortId(r.id)} · ${ev.completeNorthChart ? (ev.hasActualTransfer ? `北坡图两项时点·实际传输 ${ev.actualTransferBytes}B` : '北坡图两项时点·缓存复用') : '北坡图未齐'}`));
      line.append(showRecordButton(r.id, '明细'));
      line.append(h('span', capabilitiesOf(r).map(c => c.label).join('；'), 'capability-text'));
      newBox.append(line);
    }
    wrap.append(oldBox, newBox);
    return wrap;
  }

  function renderClaimBlock(comparison, state, card) {
    const block = h('div', null, 'claim-block');
    const claim = activeClaimOf(comparison, state);
    if (!claim) {
      block.append(h('p', '当前没有在办领用。请选择一笔版本 2 补件申请领用；旧版 v1 记录不可领用。', 'muted'));
      const picker = evidenceOptions(quickEvidenceId);
      const reasonInput = h('input');
      reasonInput.type = 'text';
      reasonInput.placeholder = '领用说明（可选）';
      reasonInput.className = 'claim-reason';
      const applyBtn = button('申请领用所选补件', () => {
        try {
          const created = applyClaim({ comparisonId: comparison.id, evidenceId: picker.value, operator: reasonInput.value || '新版经办人' });
          quickEvidenceId = null;
          setStatus(`已申请领用补件 ${shortId(created.evidenceId)}，等待值班人领取`, 'ok');
          refresh();
        } catch (error) {
          setStatus(error.message, 'error');
        }
      }, 'primary-button');
      block.append(h('label', '选择新版补件：'), picker, reasonInput, applyBtn);
      return block;
    }

    const pinned = h('div', null, `pinned-claim state-${claim.state}`);
    pinned.append(h('p', null, `已领证据（按编号钉住，不会被最后写入或同一原记录号替换）：${shortId(claim.evidenceId)} · ${CLAIM_STATES[claim.state]} · 经办人 ${claim.operator}`));
    pinned.append(h('p', null, `领用时间 ${new Date(claim.createdAt).toLocaleString()}${claim.confirmedAt ? ` · 确认时间 ${new Date(claim.confirmedAt).toLocaleString()}` : ''}`));

    const timeline = h('ul', null, 'pinned-times');
    for (const stage of claim.snapshot?.stages ?? []) {
      if (stage.section !== '北坡' || stage.stage !== 'chart') continue;
      const badge = networkBadge(stage);
      timeline.append(h('li',
        `北坡 · 高程详图：实际响应 ${formatMs(stage.responseAt)} → 可见 ${formatMs(stage.visibleAt)}；[${badge.text}]`));
    }
    if (!timeline.children.length) {
      timeline.append(h('li', '该补件没有北坡高程详图的两项时点（仅见概要或未打开图）。', 'warn-text'));
    }
    pinned.append(timeline);
    if (claim.snapshot?.evaluation && !claim.snapshot.evaluation.ok) {
      pinned.append(h('p', `领用当时的缺口：${claim.snapshot.evaluation.reasons.join('；')}`, 'warn-text'));
    }
    block.append(pinned);

    const actions = h('div', null, 'claim-actions');
    if (claim.state === 'applied') {
      actions.append(button('领取这笔阶段对照', () => {
        try { advanceClaim(claim.id, 'claim'); setStatus('已领取，尚未确认；核对两项时点后可确认受理', 'ok'); refresh(); }
        catch (e) { setStatus(e.message, 'error'); }
      }, 'primary-button'));
    }
    if (claim.state === 'claimed') {
      actions.append(button('确认受理', () => {
        try { advanceClaim(claim.id, 'confirm'); setStatus('已确认受理该阶段对照，证据编号保持不变', 'ok'); refresh(); }
        catch (e) { setStatus(e.message, 'error'); }
      }, 'primary-button'));
    }
    const terminateReason = h('input');
    terminateReason.type = 'text';
    terminateReason.placeholder = '终止原因（如：更正说明——原样本只看到北坡概要）';
    terminateReason.className = 'claim-reason';
    actions.append(terminateReason);
    actions.append(button('明确终止原领用', () => {
      try {
        terminateClaim(claim.id, terminateReason.value || '值班人终止领用');
        setStatus('原领用已明确终止，已生效读数保留在领用记录中', 'ok');
        refresh();
      } catch (e) { setStatus(e.message, 'error'); }
    }, 'danger-button'));
    block.append(actions);

    // 改用晚到补件
    const switchRow = h('div', null, 'switch-row');
    switchRow.append(h('span', '改用晚到补件：'));
    const switchPicker = evidenceOptions(claim.evidenceId);
    const switchReason = h('input');
    switchReason.type = 'text';
    switchReason.placeholder = '改用原因（默认：晚到的新版补件用于本轮比较）';
    switchReason.className = 'claim-reason';
    switchRow.append(switchPicker, switchReason);
    switchRow.append(button('终止原领用并改用', () => {
      try {
        switchClaim({ comparisonId: comparison.id, evidenceId: switchPicker.value, reason: switchReason.value || '改用晚到的新版补件' });
        setStatus('原领用已终止并保留读数，新补件已建立领用，请继续领取 / 确认', 'ok');
        refresh();
      } catch (e) { setStatus(e.message, 'error'); }
    }, 'primary-button'));
    block.append(switchRow);

    // 复核运行
    const reviewActions = h('div', null, 'review-actions');
    reviewActions.append(button('运行阶段时点复核', () => runAndRender(comparison.id, 'visibility'), 'review-button'));
    reviewActions.append(button('运行实际传输复核', () => runAndRender(comparison.id, 'transfer'), 'review-button strict'));
    block.append(reviewActions);

    const runs = h('div', null, 'review-runs');
    for (const run of comparison.reviewRuns ?? []) {
      const line = h('div', null, `review-run ${run.passed ? 'pass' : 'fail'}`);
      line.append(h('strong', `[${run.requirementLabel}] ${run.passed ? '通过' : '不通过'}`));
      line.append(h('span', ` · 证据 ${shortId(run.evidenceId)} · 实际传输 ${run.actualTransferBytes} B · ${new Date(run.at).toLocaleTimeString()}`));
      if (!run.passed) line.append(h('p', run.reasons.join('；'), 'review-reasons'));
      runs.append(line);
    }
    block.append(runs);
    return block;
  }

  function runAndRender(comparisonId, requirement) {
    try {
      const run = runReview({ comparisonId, requirement });
      setStatus(run.passed ? `复核通过（${run.requirementLabel}）` : `复核不通过：${run.reasons.join('；')}`, run.passed ? 'ok' : 'error');
      refresh();
    } catch (error) {
      setStatus(error.message, 'error');
    }
  }

  function renderComparison(comparison, state) {
    const card = h('article', null, `comparison-card status-${comparison.status}`);
    card.dataset.comparisonId = comparison.id;
    const req = REQUIREMENTS[comparison.requirement] ?? REQUIREMENTS.visibility;
    const head = h('header', null, 'comparison-head');
    head.append(
      h('h3', `${comparison.title}`, 'comparison-title'),
      h('span', req.label, `requirement-badge req-${comparison.requirement}`),
      h('span', comparison.status === 'accepted' ? '已受理' : '进行中', `status-badge status-${comparison.status}`),
      h('span', `对照编号 ${shortId(comparison.id)}`, 'muted'),
    );
    card.append(head);
    card.append(renderRootTrace(comparison));
    card.append(renderClaimBlock(comparison, state, card));

    const history = state.claims.filter(c => c.comparisonId === comparison.id);
    if (history.length) {
      const hist = h('details', null, 'claim-history');
      hist.append(h('summary', `领用历史（${history.length} 笔，含已终止且保留读数的记录）`));
      const ul = h('ul', null, 'claim-history-list');
      for (const c of history) {
        const li = h('li', null, `claim-history-item state-${c.state}`);
        li.append(h('span', `${shortId(c.id)}：证据 ${shortId(c.evidenceId)} · ${CLAIM_STATES[c.state]} · ${new Date(c.createdAt).toLocaleString()}`));
        if (c.terminateReason) li.append(h('span', `；终止原因：${c.terminateReason}`, 'muted'));
        if (c.supersededByClaimId) li.append(h('span', `；已被新领用 ${shortId(c.supersededByClaimId)} 接替`, 'muted'));
        ul.append(li);
      }
      hist.append(ul);
      card.append(hist);
    }
    return card;
  }

  function renderRootOptions() {
    const current = rootSelect.value;
    const records = listRouteRecords().filter(r => (r.views ?? []).some(v => v.section === '北坡') || (r.stages ?? []).some(s => s.section === '北坡'));
    rootSelect.replaceChildren();
    const choices = records.length ? records : listRouteRecords();
    if (!choices.length) {
      rootSelect.append(new Option('（暂无北坡测量，请先在路线图册中复跑保存）', ''));
      return;
    }
    for (const r of choices) {
      const tag = r.format === FORMAT_V2 ? 'v2' : 'v1';
      rootSelect.append(new Option(`[${tag}] ${shortId(r.id)} · ${viewSequence(r).slice(0, 2).join(' / ') || '无查看序列'}`, r.id));
    }
    if (current && choices.some(r => r.id === current)) rootSelect.value = current;
  }

  function renderClaimLog(state) {
    claimLog.replaceChildren();
    if (!state.claims.length) {
      claimLog.append(h('li', '还没有领用记录'));
      return;
    }
    for (const c of state.claims.slice(0, 30)) {
      const li = h('li', null, `claim-log-item state-${c.state}`);
      li.textContent = `领用 ${shortId(c.id)} → 对照 ${shortId(c.comparisonId)} · 钉住补件 ${shortId(c.evidenceId)} · ${CLAIM_STATES[c.state]}${c.state === 'terminated' ? '（读数已保留）' : ''}`;
      claimLog.append(li);
    }
  }

  function refresh() {
    renderRootOptions();
    const state = readReviewState();
    list.replaceChildren();
    if (!state.comparisons.length) {
      list.append(h('p', '还没有阶段对照。选择一条原始北坡测量发起对照，再把真正显示高程图的版本 2 补件领用进来。', 'muted'));
    } else {
      for (const comparison of state.comparisons) list.append(renderComparison(comparison, state));
    }
    renderClaimLog(state);
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      const comparison = createComparison({
        rootRecordId: rootSelect.value,
        requirement: requirementSelect.value,
      });
      setStatus(`已发起${comparison.title}，请选择版本 2 补件领用`, 'ok');
      refresh();
      const card = list.querySelector(`[data-comparison-id="${comparison.id}"]`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      setStatus(error.message, 'error');
    }
  });

  window.addEventListener('storage', event => {
    if (event.key === REVIEW_KEY || event.key === 'bundle-audit-desk:route-visits-v2' || event.key === 'bundle-audit-desk:route-visits') refresh();
  });
  window.addEventListener(CHANGE_EVENT, refresh);

  function claimFromRow(record) {
    if (!record || record.format !== FORMAT_V2) return;
    quickEvidenceId = record.id;
    document.querySelector('#stage-review')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setStatus(`已选中新版补件 ${shortId(record.id)}，请在对应阶段对照中点击“申请领用所选补件”（或先发起对照）`, 'ok');
    refresh();
  }

  refresh();
  return { refresh, claimFromRow, readReviewState };
}
