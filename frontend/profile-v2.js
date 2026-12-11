// 版本 2 路线剖面：在旧版“查看顺序”之外，为每个路段阶段记录
// 「实际接收到响应」与「画面可见」两个时点，以及图片资源的真实传输情况
// （完整传输 / 缓存复用 / 304 再验证 / 同页记忆缓存且无新增网络）。
// 本模块只在用户真正点击“打开高程详图”时创建 Image 并请求图片；
// 查看已保存记录的明细不会经过这里，因此绝不会重新访问旧图片。

const sections = [
  { name: '北坡', start: 116, finish: 238, moduleMatch: /north(?:-[A-Za-z0-9_-]+)?\.js(?:\?|$)/, load: () => import('./desk-segments/north.js') },
  { name: '山脊', start: 238, finish: 351, moduleMatch: /ridge(?:-[A-Za-z0-9_-]+)?\.js(?:\?|$)/, load: () => import('./desk-segments/ridge.js') },
  { name: '东谷', start: 351, finish: 127, moduleMatch: /valley(?:-[A-Za-z0-9_-]+)?\.js(?:\?|$)/, load: () => import('./desk-segments/valley.js') },
];

function textElement(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function action(text, run) {
  const button = textElement('button', text);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

function findLatestEntry(matcher) {
  const entries = performance.getEntriesByType('resource').filter(matcher);
  if (!entries.length) return null;
  return entries.reduce((latest, entry) => (entry.startTime > latest.startTime ? entry : latest));
}

// 找到本次打开图片对应的 ResourceTiming 条目。
// 同页再次打开已缓存图片时浏览器可能不新增条目，此时回退到该 URL 的最近条目，
// 由调用方据此判定“复用、无新增网络”。
function findImageEntry(url, sincePerf) {
  // 模块导出的 chart 可能是根相对路径（dev / build 均如此），统一成绝对 URL 再比对。
  const absoluteUrl = new URL(url, window.location.href).href;
  const exact = entry => entry.name === absoluteUrl;
  const all = performance.getEntriesByType('resource').filter(exact);
  if (!all.length) return null;
  const fresh = all.filter(entry => entry.startTime >= sincePerf - 10);
  const pool = fresh.length ? fresh : all;
  return pool.reduce((latest, entry) => (entry.startTime > latest.startTime ? entry : latest));
}

function resourceSnapshot(entry, startPerf) {
  return {
    path: new URL(entry.name).pathname,
    url: entry.name,
    initiatorType: entry.initiatorType,
    startedAt: Math.round(entry.startTime - startPerf),
    requestStartAt: Number.isFinite(entry.requestStart) ? Math.round(entry.requestStart - startPerf) : null,
    responseStartAt: Number.isFinite(entry.responseStart) ? Math.round(entry.responseStart - startPerf) : null,
    responseEndAt: Math.round(entry.responseEnd - startPerf),
    elapsed: Math.round(entry.duration),
    transferSize: entry.transferSize,
    encodedBodySize: entry.encodedBodySize,
    decodedBodySize: entry.decodedBodySize,
  };
}

// 依据 ResourceTiming 区分图片本体是否在本次真正传输。
function classifyNetwork(entry, hasFreshEntry) {
  if (!entry) return { network: 'unknown', reused: false, cached: false, transferBytes: 0 };
  if (!hasFreshEntry) {
    return { network: 'memory-cache', reused: true, cached: true, transferBytes: 0 };
  }
  if (entry.transferSize === 0) {
    return { network: 'cache', reused: true, cached: true, transferBytes: 0 };
  }
  // 304 再验证：只传了响应头（transferSize 小于缓存正文 encodedBodySize），图片本体取自缓存。
  if (entry.encodedBodySize > 0 && entry.transferSize < entry.encodedBodySize) {
    return { network: 'revalidated', reused: true, cached: true, transferBytes: entry.transferSize };
  }
  return {
    network: 'transfer',
    reused: false,
    cached: false,
    transferBytes: entry.transferSize,
  };
}

function timingCaption(stage) {
  const badge = stage.network === 'transfer'
    ? `实际接收到响应：${stage.responseAt} ms（本次传输 ${stage.transferBytes} B）`
    : stage.network === 'memory-cache'
      ? `响应来自同页缓存：${stage.responseAt} ms（没有新增网络）`
      : stage.network === 'cache'
        ? `响应来自缓存：${stage.responseAt} ms（无新增传输）`
        : stage.network === 'revalidated'
          ? `条件再验证响应：${stage.responseAt} ms（高程图本体复用缓存）`
          : `响应时点：${stage.responseAt ?? '—'} ms`;
  const visible = Number.isFinite(stage.visibleAt) ? `画面可见：${stage.visibleAt} ms` : '画面尚未可见';
  return `${badge}；${visible}`;
}

export function renderProfile(container, recorder) {
  const list = document.createElement('ol');
  const detail = document.createElement('div');
  detail.className = 'profile-detail';
  detail.setAttribute('aria-live', 'polite');

  // 记录中统一使用“距本次记录开始”的毫秒偏移；未开始记录时退回页面时间轴。
  const offset = perfTs => (typeof recorder?.offset === 'function' ? recorder.offset(perfTs) : Math.round(perfTs));
  const basePerf = () => (typeof recorder?.basePerf === 'function' ? recorder.basePerf() : 0);

  for (const section of sections) {
    const row = textElement('li', `${section.name}：${section.start} 至 ${section.finish} 米 `);
    row.append(action(`查看${section.name}`, async () => {
      detail.replaceChildren(textElement('p', `正在读取${section.name}`));
      const openPerf = performance.now();
      try {
        const { description, chart } = await section.load();
        const moduleEntry = findLatestEntry(entry => section.moduleMatch.test(entry.name) && entry.startTime >= openPerf - 20)
          ?? findLatestEntry(entry => section.moduleMatch.test(entry.name));
        const renderedPerf = performance.now();
        const summaryStage = {
          id: crypto.randomUUID(),
          section: section.name,
          stage: 'summary',
          label: '路段概要',
          requestedAt: offset(openPerf),
          responseAt: moduleEntry ? offset(moduleEntry.responseEnd) : offset(renderedPerf),
          visibleAt: offset(renderedPerf),
          responseAtIso: moduleEntry ? new Date(performance.timeOrigin + moduleEntry.responseEnd).toISOString() : new Date().toISOString(),
          resource: moduleEntry ? resourceSnapshot(moduleEntry, basePerf()) : null,
          network: moduleEntry ? 'transfer' : 'unknown',
          reused: false,
          transferBytes: moduleEntry?.transferSize ?? 0,
        };
        recorder?.recordStage?.(summaryStage);

        const heading = textElement('h3', section.name);
        const summary = textElement('p', description);
        const graphic = document.createElement('div');
        graphic.className = 'chart-graphic';

        const showChart = action('打开高程详图', () => {
          if (graphic.dataset.open === '1') return;
          graphic.dataset.open = '1';
          const requestedPerf = performance.now();
          const placeholder = textElement('p', `正在读取${section.name}高程详图…`, 'chart-loading');
          graphic.replaceChildren(placeholder);

          const image = new Image();
          image.alt = `${section.name}高程详图`;
          image.className = 'elevation-chart';

          image.addEventListener('load', () => {
            const visiblePerf = performance.now();
            const entry = findImageEntry(chart, requestedPerf);
            const hasFreshEntry = Boolean(entry && entry.startTime >= requestedPerf - 10);
            const classification = classifyNetwork(entry, hasFreshEntry);
            const responsePerf = hasFreshEntry && entry ? entry.responseEnd : requestedPerf;
            const stage = {
              id: crypto.randomUUID(),
              section: section.name,
              stage: 'chart',
              label: '高程详图',
              requestedAt: offset(requestedPerf),
              responseAt: offset(responsePerf),
              visibleAt: offset(visiblePerf),
              responseAtIso: new Date(performance.timeOrigin + responsePerf).toISOString(),
              visibleAtIso: new Date().toISOString(),
              resource: entry ? resourceSnapshot(entry, basePerf()) : null,
              ...classification,
            };
            recorder?.recordStage?.(stage);

            const caption = textElement('p', timingCaption(stage), `stage-timing tone-${classification.network}`);
            caption.dataset.stageId = stage.id;
            graphic.replaceChildren(image, caption);
          });
          image.addEventListener('error', () => {
            const stage = {
              id: crypto.randomUUID(),
              section: section.name,
              stage: 'chart',
              label: '高程详图',
              requestedAt: offset(requestedPerf),
              responseAt: null,
              visibleAt: null,
              error: true,
              network: 'error',
              reused: false,
              transferBytes: 0,
              resource: null,
            };
            recorder?.recordStage?.(stage);
            graphic.replaceChildren(textElement('p', '高程详图暂时无法读取'));
          });
          image.src = chart;
        });
        const closeChart = action('收起高程详图', () => {
          graphic.replaceChildren();
          delete graphic.dataset.open;
        });
        detail.replaceChildren(heading, summary, showChart, closeChart, graphic);
      } catch {
        detail.replaceChildren(textElement('p', `${section.name}暂时无法读取`));
      }
    }));
    list.append(row);
  }
  container.replaceChildren(list, detail);
}
