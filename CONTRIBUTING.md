# 贡献与维护指南

本仓库的提交与发布约定见 [CONVENTIONS.md](CONVENTIONS.md)，本地开发与热更新见 [DEV.md](DEV.md)，发布细节见 [PUBLISHING.md](PUBLISHING.md)。

## 开发环境

- Node.js 24（CI 使用）；devDependencies：`esbuild`、`katex`（固定 0.18.7）

```bash
npm ci
npm run build
npm test
```

## 提交前检查

- [ ] `npm test` 通过（当前 275 条）
- [ ] `npm run build` 后生成文件没有遗漏
- [ ] 涉及导出 HTML、脱敏或界面行为时，已在 DSH 中人工验证
- [ ] 不提交 `.npmrc`、token、私钥或未脱敏的真实会话内容
- [ ] 文档与 [docs/MARKET.md](docs/MARKET.md) 的市场条目描述保持真实、一致

## CI 与 GitHub 规范

- `.github/workflows/ci.yml` 会执行 `npm ci`、构建、生成文件一致性和测试。
- 建议在 `main` 开启分支保护，要求 CI 通过后再合并。
- Issue 与 PR 使用仓库模板，附上插件版本、DSH 版本和复现步骤。

## 发布与市场条目

发布流程以 PUBLISHING.md 为准。发布/更新后同步 npm 描述与插件市场条目；市场条目通过 awesome-dsh-plugin 的 PR 更新。
