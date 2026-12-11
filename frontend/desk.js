import { createMeasurementPanel } from './desk-measurements.js';
import { renderProfile } from './profile-v2.js';
import { createStageReview } from './desk-stage-review.js';
import * as store from './desk-store.js';
import * as review from './desk-stage-review.js';

// 版本 2 工作台：现用访问记录已迁移到版本 2；原 v1 记录与原序列仍可复核。
const panel = createMeasurementPanel({
  onClaim: record => reviewController.claimFromRow(record),
});
const reviewController = createStageReview();

const profile = document.querySelector('#profile');
const status = document.querySelector('#profile-status');

document.querySelector('#open').addEventListener('click', async () => {
  status.textContent = '正在读取沿线剖面';
  try {
    renderProfile(profile, panel);
    panel.recordView({ section: '沿线剖面', view: '路线列表' });
    status.textContent = '已打开沿线剖面';
  } catch {
    status.textContent = '沿线剖面暂时无法读取';
  }
});

// 稳定的数据层 / 流程 API，供跨标签复核与自动化核验使用（不依赖具体 DOM）。
window.__routeDesk = Object.freeze({
  version: 2,
  keys: store,
  store,
  review,
  panel,
  listRecords: store.listRouteRecords,
  migrate: store.migrateLegacyRecords,
  evaluate: store.evaluateStageEvidence,
  reviewState: review.readReviewState,
  createComparison: review.createComparison,
  applyClaim: review.applyClaim,
  advanceClaim: review.advanceClaim,
  terminateClaim: review.terminateClaim,
  switchClaim: review.switchClaim,
  runReview: review.runReview,
  refresh: () => {
    panel.showRecords();
    reviewController.refresh();
  },
});
