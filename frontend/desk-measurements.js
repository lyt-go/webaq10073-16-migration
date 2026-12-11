import {
  FORMAT_V1,
  FORMAT_V2,
  CHANGE_EVENT,
  SHOW_RECORD_EVENT,
  capabilitiesOf,
  evaluateStageEvidence,
  findRouteRecord,
  formatMs,
  listRouteRecords,
  networkBadge,
  resolveRoot,
  saveV2Record,
  shortId,
  viewSequence,
} from './desk-store.js';

function buildElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function readResources(startedAt) {
  return performance.getEntriesByType('resource')
    .filter(entry => entry.startTime >= startedAt)
    .map(entry => ({
      path: new URL(entry.name).pathname,
      kind: entry.initiatorType,
      startedAt: Math.round(entry.startTime - startedAt),
      elapsed: Math.round(entry.duration),
      bytes: entry.transferSize,
      transferSize: entry.transferSize,
      encodedBodySize: entry.encodedBodySize,
      responseEndAt: Math.round(entry.responseEnd - startedAt),
    }));
}

function evidenceSummary(stages) {
  const charts = stages.filter(s => s?.section === '北坡' && s.stage === 'chart');
  const twoPoints = charts.filter(s => Number.isFinite(s.responseAt) && Number.isFinite(s.visibleAt));
  const transfer = charts.filter(s => s.network === 'transfer');
  return {
    stageCount: stages.length,
    chartCount: charts.length,
    northChartCount: charts.length,
    northTwoPointCount: twoPoints.length,
    actualTransferBytes: charts.reduce((sum, s) => sum + (Number.isFinite(s.transferBytes) ? s.transferBytes : 0), 0),
    hasActualTransfer: transfer.length > 0,
    cacheReuse: charts.some(s => s.reused === true || ['cache', 'memory-cache', 'revalidated'].includes(s.network)),
    completeNorthChart: twoPoints.length > 0,
  };
}

export function createMeasurementPanel(options = {}) {
  const start = document.querySelector('#capture-start');
  const stop = document.querySelector('#capture-stop');
  const status = document.querySelector('#capture-status');
  const measurements = document.querySelector('#measurements');
  const review = document.querySelector('#review-result');
  const layoutShifts = [];
  let capture = null;

  if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
    new PerformanceObserver(list => layoutShifts.push(...list.getEntries()))
      .observe({ type: 'layout-shift', buffered: true });
  }

  // ---------- 明细渲染：只读已保存数据，绝不创建图片 / 发起请求 ----------

  function renderStageTimeline(container, record) {
    const timeline = buildElement('ol', null, 'stage-timeline');
    for (const stage of record.stages ?? []) {
      const badge = networkBadge(stage);
      const item = buildElement('li', null, `stage-item stage-${stage.stage ?? 'unknown'}`);
      const title = buildElement('strong', `${stage.section} · ${stage.label ?? stage.view ?? '阶段'}`);
      const times = buildElement('span',
        `　响应 ${formatMs(stage.responseAt)} → 可见 ${formatMs(stage.visibleAt)}`, 'stage-times');
      const net = buildElement('span', `　[${badge.text}]`, `network-badge tone-${badge.tone}`);
      item.append(title, times, net);
      if (stage.error) item.append(buildElement('p', '该阶段图片读取失败，未取得两个时点。'));
      timeline.append(item);
    }
    container.append(buildElement('h4', '阶段时点（版本 2）'), timeline);
  }

  function renderCapabilities(container, record) {
    const wrap = buildElement('div', null, 'capability-list');
    for (const cap of capabilitiesOf(record)) {
      wrap.append(buildElement('span', cap.label, `capability capability-${cap.key}`));
    }
    container.append(wrap);
  }

  function showDetails(record) {
    if (!record) return;
    review.replaceChildren();
    const isV2 = record.format === FORMAT_V2;

    const heading = buildElement('h3', '本次测量明细');
    const editionText = isV2
      ? `记录格式：版本 2（format: 2）· 编号 ${shortId(record.id)}`
      : `记录格式：旧版 v1（原记录保留，编号 ${shortId(record.id)}）`;
    const edition = buildElement('p', editionText, 'record-lineage');

    const root = resolveRoot(record);
    const lineageText = `原始来源：${root?.id ? `北坡旧测量 ${shortId(root.id)}` : '—'}；`
      + `直接复跑自：${record.previousId ? shortId(record.previousId) : '无（本条即原始访问）'}`;
    const lineage = buildElement('p', lineageText, 'record-lineage');

    review.append(heading, edition, lineage);

    if (isV2) {
      const verdict = evaluateStageEvidence(record);
      const verdictLine = buildElement('p',
        verdict.ok
          ? `北坡高程图阶段证据完整：取得真正的两项时点（实际传输 ${verdict.actualTransferBytes} B）`
          : `阶段证据缺口：${verdict.reasons.join('；')}`);
      verdictLine.className = verdict.ok ? 'evidence-verdict pass' : 'evidence-verdict fail';
      review.append(verdictLine);
      renderStageTimeline(review, record);
    } else {
      const legacyNote = buildElement('p',
        '旧版记录只有查看顺序与请求读数；本页不会把它折算或补填成版本 2 的阶段时点数据。');
      legacyNote.className = 'legacy-note';
      review.append(legacyNote);
    }

    const order = viewSequence(record).join('、');
    review.append(buildElement('p', `查看顺序：${order || '没有成功打开的内容'}`));
    review.append(buildElement('p', `布局位移：${Number(record.shiftScore ?? 0).toFixed(3)}`));

    renderCapabilities(review, record);

    const body = buildElement('ol', null, 'resource-list');
    for (const entry of record.resources ?? []) {
      const cacheMark = entry.bytes === 0 && (entry.encodedBodySize ?? 0) > 0 ? '（缓存，0 B 传输）' : '';
      body.append(buildElement('li',
        `${entry.path}：${entry.bytes} 字节${cacheMark}，${entry.startedAt} ms 发出，耗时 ${entry.elapsed} ms`));
    }
    review.append(buildElement('h4', '请求读数'), body);
  }

  // ---------- 记录列表 ----------

  function rowLabel(record) {
    const views = record.views?.length ?? 0;
    const resources = record.resources?.length ?? 0;
    const base = `${record.viewport ?? '未知视口'} · ${views} 次查看 · ${resources} 个资源`;
    if (record.format === FORMAT_V2) {
      const summary = record.evidence ?? evidenceSummary(record.stages ?? []);
      const chartMark = summary.completeNorthChart
        ? (summary.hasActualTransfer ? `北坡高程图两项时点 · 实际传输 ${summary.actualTransferBytes} B` : '北坡高程图两项时点 · 缓存复用')
        : (summary.chartCount > 0 ? '北坡高程图时点不全' : '仅见北坡概要，未打开高程图');
      return `${base} · 阶段 ${summary.stageCount} · ${chartMark}`;
    }
    return `${base} · 旧版格式`;
  }

  function showRecords() {
    const records = listRouteRecords();
    measurements.replaceChildren();
    if (!records.length) {
      measurements.append(buildElement('p', '还没有保存的测量'));
      return;
    }
    for (const record of records) {
      const row = buildElement('div', rowLabel(record), 'measurement-row');
      row.dataset.recordId = record.id;
      row.dataset.format = String(record.format ?? FORMAT_V1);
      const badge = buildElement('span', record.format === FORMAT_V2 ? 'v2' : 'v1',
        `format-badge format-${record.format === FORMAT_V2 ? 'v2' : 'v1'}`);
      row.prepend(badge);

      const inspect = buildElement('button', '查看请求明细');
      inspect.type = 'button';
      inspect.addEventListener('click', () => showDetails(record));

      const repeat = buildElement('button', '按此记录复跑');
      repeat.type = 'button';
      repeat.addEventListener('click', () => begin(record));

      row.append(inspect, repeat);

      if (record.format === FORMAT_V2 && typeof options.onClaim === 'function') {
        const claim = buildElement('button', '领用为阶段证据');
        claim.type = 'button';
        claim.className = 'claim-evidence-button';
        claim.addEventListener('click', () => options.onClaim(record));
        row.append(claim);
      }
      measurements.append(row);
    }
  }

  // ---------- 采集生命周期 ----------

  function begin(previous = null) {
    if (capture) return;
    capture = {
      startedAt: performance.now(),
      viewport: `${window.innerWidth} × ${window.innerHeight}`,
      views: [],
      stages: [],
      previous,
    };
    start.disabled = true;
    stop.disabled = false;
    const order = previous ? viewSequence(previous).join('、') : '';
    status.textContent = previous
      ? `正在复跑。请按原次序查看：${order || '原测量没有成功查看'}`
      : '已开始记录，请操作路线';
  }

  function recordView(view) {
    if (capture && view) capture.views.push({ ...view });
  }

  function recordStage(stage) {
    if (!capture || !stage) return;
    capture.stages.push(stage);
    // 同步维护与旧格式同构的查看顺序投影，保证原序列可比对、可复核。
    capture.views.push({ section: stage.section, view: stage.label ?? stage.view ?? '阶段', at: stage.visibleAt });
  }

  function offset(perfTimestamp) {
    if (!capture) return Math.round(perfTimestamp);
    return Math.round(perfTimestamp - capture.startedAt);
  }

  function basePerf() {
    return capture?.startedAt ?? 0;
  }

  start.addEventListener('click', () => begin());
  stop.addEventListener('click', () => {
    if (!capture) return;
    const { startedAt, viewport, views, stages, previous } = capture;
    const root = previous ? resolveRoot(previous) : null;
    const record = {
      id: crypto.randomUUID(),
      format: FORMAT_V2,
      schemaVersion: FORMAT_V2,
      kind: 'route-visit',
      createdAt: new Date().toISOString(),
      savedAt: Date.now(),
      previousId: previous?.id ?? null,
      previousFormat: previous?.format ?? null,
      rootId: root?.id ?? previous?.id ?? null,
      rootFormat: root?.format ?? previous?.format ?? null,
      viewport,
      views: views.map(({ section, view }) => ({ section, view })),
      stages,
      resources: readResources(startedAt),
      shiftScore: layoutShifts.filter(entry => entry.startTime >= startedAt)
        .reduce((sum, entry) => sum + entry.value, 0),
      evidence: evidenceSummary(stages),
    };
    try {
      saveV2Record(record);
    } catch {
      status.textContent = '测量未能保存，请释放本地存储空间后再试';
      return;
    }
    capture = null;
    start.disabled = false;
    stop.disabled = true;
    const summary = record.evidence;
    status.textContent = `已保存 ${record.resources.length} 个资源的测量；版本 2 阶段时点 ${summary.stageCount} 个，北坡高程图${summary.completeNorthChart ? '两项时点齐全' : '尚未取得完整两项时点'}，本次图片传输 ${summary.actualTransferBytes} B`;
    if (previous) {
      const matches = JSON.stringify(viewSequence(previous)) === JSON.stringify(viewSequence(record));
      review.textContent = matches ? '本次复跑查看顺序与原记录一致' : '本次复跑查看顺序与原记录不同';
    }
    showRecords();
  });

  // 跨标签 / 跨模块刷新
  window.addEventListener('storage', event => {
    if (event.key === 'bundle-audit-desk:route-visits' || event.key === 'bundle-audit-desk:route-visits-v2') {
      showRecords();
    }
  });
  window.addEventListener(CHANGE_EVENT, showRecords);
  window.addEventListener(SHOW_RECORD_EVENT, event => {
    const record = findRouteRecord(event.detail?.recordId);
    if (record) {
      showDetails(record);
      review.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') showRecords();
  });

  showRecords();

  return { begin, recordView, recordStage, offset, basePerf, showDetails, showRecords, getCapture: () => capture };
}
