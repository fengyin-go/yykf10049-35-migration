# 野外采样本

野外采样员离线记录采样点位和样品编号，封袋后拍照留证，回网后核对本机留存记录并同步提交。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 存储与迁移

- 现场拍照 `photo`、地质素描 `geo_desc` 两个模块的存量记录已从 localStorage
  （`field-sampler:entries`）迁移到 IndexedDB（库名 `field-sampler`），是唯一现行版本；
  其余模块仍保存在 localStorage。
- 迁移按条目推进，每条记录与断点、日志在同一个 IndexedDB 事务里提交；中断后重开从断点续迁，
  已迁编号不会重复登记，未迁记录不会丢。既有编号、业务字段、确认状态原样保留。
- 切换期旧 localStorage 原库保留不删。仍开着的旧标签若有迟到写入，应用通过 `storage` 事件与
  启动核对把每笔差异记入「旧标签写入核对」凭证：缺号可按旧版补登，版本冲突可「采用旧标签版本」
  （升版本号）或「保留现行版本」（旧版留证不生效），旧写入不会悄悄消失，新旧入口只有一个最终版本。
- 「影像存量交接」页（路由 `/handover`）集中展示迁移断点、核对凭证、迁移日志，支持按旧编号
  （照片编号 / 素描编号 / id）恢复核对；地质素描可在该页读取已迁照片办理确认，确认结果回写照片
  状态与交接链路，现场拍照、地质素描、影像存量交接三个入口读同一份 IndexedDB 数据。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/views/HandoverView.vue       影像存量交接（迁移断点/核对/旧编号/素描确认）
│   ├── src/domain/           每个模块独立数据计算与状态逻辑；handover.ts 管交接链路
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出（异步）
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 门面 / IndexedDB 与迁移引擎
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

## 验证

```bash
cd frontend
npm run test:migration   # Node + fake-indexeddb：迁移幂等、中断恢复、迟到写入裁定、素描交接（45 项）
npm run build            # 类型检查 + 生产构建
npm run test:smoke       # jsdom 加载生产 bundle：启动引导、页面交互、localStorage 旧库隔离
npm test                 # 依次执行以上三步
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 采样点位 | `location` | 采样点位 | 点位编号、经纬度值、海拔高度 |
| 样品登记 | `specimen` | 样品 | 样品编号、样品类型、采集深度 |
| 封袋记录 | `bag` | 封袋 | 封袋编号、含样品数、封袋时间 |
| 现场拍照 | `photo` | 照片 | 照片编号、拍摄时间、拍摄对象 |
| 路线记录 | `route` | 路线 | 路线编号、起点坐标、终点坐标 |
| 环境条件 | `env_cond` | 环境条件 | 记录时间、温度读数、湿度读数 |
| 地层描述 | `stratum` | 地层 | 描述编号、地层深度、岩性类型 |
| 工具管理 | `tool` | 工具 | 工具名称、规格型号、领用状态 |
| 污染防控 | `contamination` | 污染防控 | 防控编号、风险类型、防控措施 |
| 流转链条 | `chain` | 流转 | 流转编号、样品编号、交接人员 |
| 标签打印 | `label` | 标签 | 标签编号、标签格式、打印数量 |
| 保存条件 | `preserve` | 保存条件 | 条件编号、温度范围、湿度范围 |
| 出发清单 | `checklist` | 出发清单 | 清单编号、任务区域、装备项目 |
| 回网同步 | `sync` | 回网同步 | 同步批次、同步时间、同步条数 |
| 平行样品 | `duplicate` | 平行样 | 平行编号、原始样品、采样比例 |
| 盲样插入 | `blind` | 盲样 | 盲样编号、插入批次、插入位置 |
| 钻孔记录 | `borehole` | 钻孔 | 钻孔编号、开孔直径、终孔深度 |
| 水样采集 | `water_sample` | 水样 | 水样编号、采样深度、浊度值NTU |
| 气体检测 | `gas` | 气体检测 | 检测位置、气体类型、浓度读数 |
| 地质素描 | `geo_desc` | 地质素描 | 素描编号、素描对象、岩石类型 |

## 约定

- 所有业务模块共享 `frontend/src/views/WorkbenchView.vue`，读写统一走
  `frontend/src/api/local-service.ts`（已全部异步化，以支持 IndexedDB）；影像存量交接使用
  独立的 `HandoverView.vue` 与 `domain/handover.ts`，但落盘仍走同一套数据层。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：非迁移模块清掉浏览器里 `field-sampler:entries` 这一项；迁移模块在 IndexedDB
  里删除 `field-sampler` 库，或调用 `resetModule(模块)`。
