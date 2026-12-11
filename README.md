# 打包审计台

登记打包审计剖面，记录构建前后各模块的引入链与最终体积分布。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

生产预览运行 `npm run preview`。首页可前往路线图册、产物取证与预算复核或分包方案实测。

- 路线图册（[`frontend/desk.html`](frontend/desk.html)，版本 2）可分别打开三段剖面并核对浏览器加载记录；北坡高程图的每个阶段分别记录“实际接收到响应”和“画面可见”两个时点，并标明本次是实际传输还是缓存 / 同页复用。
- 旧版发布保留在 [`frontend/desk-legacy.html`](frontend/desk-legacy.html)（格式 v1，仅保存查看顺序与请求读数），与新版从同一条旧北坡测量分别复跑，形成两份互不覆盖的独立依据。
- 产物取证与预算复核可读取当前构建资源和页面请求记录。
- 分包方案实测可运行依赖路径、产物差异、双语交接、分段报告和制品摘要五种场景。运行记录包含实际浏览器传输字节和业务结果，可选择一笔记录按预算签发并下载回执。

## 路线图册版本迁移（v1 → v2）

- 旧版记录键 `bundle-audit-desk:route-visits` 仍是 v1 数组，只由旧版兼容页
  [`desk-legacy.js`](frontend/desk-legacy.js) / [`desk-legacy-measurements.js`](frontend/desk-legacy-measurements.js)
  读写；迁移过程不修改、不删除原记录。
- 版本 2 台账键 `bundle-audit-desk:route-visits-v2` 为
  `{ schemaVersion:2, migratedAt, legacy:[v1 原记录的只读快照], records:[v2 记录] }`。
  打开新版页面时幂等迁移：旧记录以 `format:1` + `migratedFrom` 快照保留原查看顺序，
  绝不补造新版时点；旧标签之后新保存的 v1 记录也会在读取 / `storage` 事件时补迁。
- v2 记录（`format:2`）在原 `views` / `resources` 之外增加：
  - `stages[]`：每个路段阶段的 `requestedAt / responseAt / visibleAt`（相对采集开始的毫秒）
    与对应 `ResourceTiming` 快照；高程图阶段另有
    `network: 'transfer' | 'cache' | 'memory-cache' | 'revalidated'`、
    `reused`、`transferBytes`，可区分真实传输与缓存复用、同页二次打开无新增网络。
  - `previousId`（直接复跑来源）与 `rootId`（沿谱系上溯到的原始北坡访问）。
  - `evidence` 汇总：是否取得北坡高程图两项时点、是否有本次实际传输、是否缓存复用。
- 查看已保存记录的“查看请求明细”只渲染存储数据，不创建 `Image`、不重新访问旧图片；
  旧版明细保持原渲染。
- 阶段对照与领用台账键 `bundle-audit-desk:stage-reviews-v2`：
  对照按原始 `rootRecordId` 发起，门槛分“阶段时点可见”和“要求本次实际传输”两档；
  领用按 `evidenceId` 钉住具体补件（`applied → claimed → confirmed / terminated`），
  一次对照同时只有一笔在办领用；改用晚到补件必须先终止原领用，
  原领用的 `snapshot` / `retainedReadings`（含两项时点）永久保留，
  并记录 `switchFromClaimId` / `supersededByClaimId`。
  旧版 v1 记录不能被领用为新版阶段证据；缓存复用证据可通过时点复核，
  但不能通过要求实际传输的复核。
- 页面暴露 `window.__routeDesk`（`listRecords / migrate / evaluate /
  createComparison / applyClaim / advanceClaim / terminateClaim / switchClaim / runReview`）
  供跨标签与自动化核验；记录行带 `data-record-id`，对照卡片带 `data-comparison-id`。
- 自测：`cd frontend && npm run build`；起服务后用 Playwright 多标签复跑北坡流程，
  断言三个 localStorage 键、网络请求计数与跨重开后的领用钉住关系。

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 扫描记录 | `scan` | 扫描记录 | 扫描范围、入口文件、依赖深度 |
| 依赖图谱 | `graph` | 依赖图谱 | 根模块、直接依赖、传递依赖 |
| 补丁模块 | `polyfill` | 补丁模块 | 补丁名称、目标API、体积开销 |
| 转译记录 | `transpite` | 转译记录 | 源语法、目标语法、转换次数 |
| 压缩记录 | `minify` | 压缩记录 | 源文件、压缩算法、压缩比例 |
| 资源目录 | `assetdir` | 资源目录 | 目录路径、文件数量、总体积 |
| 类型文件 | `type_only` | 类型文件 | 声明路径、依赖声明、是否剥离 |
| 桶文件 | `barrel` | 桶文件 | 桶路径、重导出数、是否保留 |
| 外部依赖 | `external` | 外部依赖 | 包名、引入方式、打包结果 |
| 副作用模块 | `sidefx` | 副作用模块 | 模块路径、副作用类型、是否保留 |
| 二进制资源 | `binary` | 二进制资源 | 资源路径、原始体积、编码方式 |
| 环境变量 | `environment` | 环境变量 | 变量名、替换值、注入位置 |
| 产物体积 | `assetdir2` | 产物体积 | 产物路径、目标体积、是否通过 |
| 体积预算 | `size2` | 体积预算 | 预算项、设定上限、当前实际 |
| 审计报告 | `report3` | 审计报告 | 报告标题、审计范围、生成时刻 |
| 趋势分析 | `trend` | 趋势分析 | 分析对象、起始版本、终止版本 |
| 优化建议 | `advise` | 优化建议 | 建议对象、优化方向、预估收益 |
| 体积告警 | `alarm` | 体积告警 | 告警项、告警阈值、当前数值 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `bundle-audit-desk:entries` 这一项，或调用 `resetModule(模块)`。
