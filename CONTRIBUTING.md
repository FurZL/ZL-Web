# 贡献指南（Contributing Guide）

欢迎为 **啫喱福瑞圈（ZL Furry / 啫喱小站）** 提交 Issue 或 Pull Request！在开始前请先阅读 [README.md](README.md) 与 [AGENTS.md](AGENTS.md)。

## 1. 分支与提交规范

- **分支策略**：请从 `main` 创建功能或修复分支（如 `feat/xxx`、`fix/xxx`、`docs/xxx`），不要直接向 `main` 提交未经验证的代码（`main` 会触发线上前端构建与 CodeQL 安全扫描）。
- **Commit 规范**：推荐使用 Conventional Commits 格式：
  - `feat(scope): 新功能`
  - `fix(scope): 问题修复`
  - `docs: 文档更新`
  - `chore: 构建、依赖或文案调整`

## 2. 本地开发与提交前验证

请在提交 PR 前完成对应模块的本地检查：

- **前端（`frontend/`）**
  - 开发启动：`npm install && npm run dev`
  - 类型检查与构建：`npm run build`（含 `vue-tsc --noEmit`、`vite build` 与 sitemap 生成）
- **后端（`backend/`，Python 3.11+）**
  - 运行全量单测：`MEAL_TEST_LOCAL_DB=1 pytest -q`
- **课表解析与浏览器扩展（仓库根目录）**
  - 运行单测：`node --test frontend/tests/*.test.mjs browser-extension/tests/*.test.cjs`

## 3. 工程与安全约定

- **安全底线**：严禁在代码、测试夹具或截图/PR 中包含真实密钥、`.env` 配置、个人凭据或校方真实课表导出文件（测试请使用合成数据）。
- **后端分层**：Router 仅处理 HTTP 请求与响应，业务逻辑放在 Service，外部服务封装在 Provider，敏感信息写入日志前需脱敏并清洗换行符。
- **前端规范**：新页面与组件需遵循 [AGENTS.md](AGENTS.md) 中的“纸感手账 × 薄荷暖橙”设计令牌与组件规范。
- **文档同步**：
  - 变更 `/api/v1` 接口或前端封装时，同步更新 [docs/API.md](docs/API.md)。
  - 新增、重命名或删除文件时，同步更新 [docs/WHATFILE.md](docs/WHATFILE.md)。
  - 完成阶段性功能或修复后，在 [docs/UPDATE.md](docs/UPDATE.md) 追加记录。

## 4. Pull Request 清单

1. 说明改动背景、涉及模块与测试验证结果。
2. 涉及前端界面调整时，建议附上桌面端与移动端（约 `390px` 宽）的实测截图。
3. 确保不引入未授权图片或示例假数据。
