const storageKey = 'bundle-audit-desk:route-visits';

function loadRecords() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function buildElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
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
    }));
}

export function createMeasurementPanel() {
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

  function showDetails(record) {
    const body = document.createElement('ol');
    for (const entry of record.resources) {
      body.append(buildElement('li', `${entry.path}：${entry.bytes} 字节，${entry.startedAt} ms 发出，耗时 ${entry.elapsed} ms`));
    }
    const order = record.views.map(view => `${view.section} ${view.view}`).join('、');
    review.replaceChildren(
      buildElement('h3', '本次测量明细'),
      buildElement('p', `查看顺序：${order || '没有成功打开的内容'}`),
      buildElement('p', `布局位移：${record.shiftScore.toFixed(3)}`),
      body,
    );
  }

  function showRecords() {
    const records = loadRecords();
    if (!records.length) {
      measurements.replaceChildren(buildElement('p', '还没有保存的测量'));
      return;
    }
    const rows = records.map(record => {
      const row = buildElement('div', `${record.viewport} · ${record.views.length} 次查看 · ${record.resources.length} 个资源 `);
      row.className = 'measurement-row';
      row.dataset.recordId = record.id;
      const inspect = buildElement('button', '查看请求明细');
      inspect.type = 'button';
      inspect.addEventListener('click', () => showDetails(record));
      const repeat = buildElement('button', '按此记录复跑');
      repeat.type = 'button';
      repeat.addEventListener('click', () => begin(record));
      row.append(inspect, repeat);
      return row;
    });
    measurements.replaceChildren(...rows);
  }

  function begin(previous = null) {
    if (capture) return;
    capture = {
      startedAt: performance.now(),
      viewport: `${window.innerWidth} × ${window.innerHeight}`,
      views: [],
      previous,
    };
    start.disabled = true;
    stop.disabled = false;
    const order = previous?.views.map(view => `${view.section} ${view.view}`).join('、');
    status.textContent = previous ? `正在复跑。请按原次序查看：${order || '原测量没有成功查看'}` : '已开始记录，请操作路线';
  }

  start.addEventListener('click', () => begin());
  stop.addEventListener('click', () => {
    if (!capture) return;
    const { startedAt, viewport, views, previous } = capture;
    const record = {
      id: crypto.randomUUID(),
      previousId: previous?.id ?? null,
      viewport,
      views,
      resources: readResources(startedAt),
      shiftScore: layoutShifts.filter(entry => entry.startTime >= startedAt)
        .reduce((sum, entry) => sum + entry.value, 0),
    };
    try {
      localStorage.setItem(storageKey, JSON.stringify([record, ...loadRecords()]));
    } catch {
      status.textContent = '测量未能保存，请释放本地存储空间后再试';
      return;
    }
    capture = null;
    start.disabled = false;
    stop.disabled = true;
    status.textContent = `已保存 ${record.resources.length} 个资源的测量`;
    if (previous) {
      const matches = JSON.stringify(previous.views) === JSON.stringify(views);
      review.textContent = matches ? '本次复跑查看顺序与原记录一致' : '本次复跑查看顺序与原记录不同';
    }
    showRecords();
  });

  showRecords();
  return { recordView: view => capture?.views.push(view) };
}
