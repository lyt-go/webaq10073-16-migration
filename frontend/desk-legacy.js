import { createMeasurementPanel } from './desk-legacy-measurements.js';

// 旧版（格式 v1）页面：完整保留旧发布的记录格式与交互，
// 只读写 bundle-audit-desk:route-visits，不识别版本 2 的阶段时点。
const capture = createMeasurementPanel();
const profile = document.querySelector('#profile');
const status = document.querySelector('#profile-status');

document.querySelector('#open').addEventListener('click', async () => {
  status.textContent = '正在读取沿线剖面';
  try {
    const { renderProfile } = await import('./profile.js');
    renderProfile(profile, capture.recordView);
    capture.recordView({ section: '沿线剖面', view: '路线列表' });
    status.textContent = '已打开沿线剖面';
  } catch {
    status.textContent = '沿线剖面暂时无法读取';
  }
});
