# 截图目录

市场详情页会读取仓库根目录的 `screenshots.json` 来展示截图。
**目前还没有截图**，所以没有 `screenshots.json`——市场会自动回退到从 README 抽取图片，
不会因为声明了失效路径而报错。

补图后：

1. 把两张图放这里（建议 1600×1000 左右，png）
2. 在**仓库根目录**（不是本目录）新建 `screenshots.json`：

```json
[
  "assets/screenshot-dialog.png",
  "assets/screenshot-export.png"
]
```

建议内容：

| 文件 | 拍什么 |
|---|---|
| `screenshot-dialog.png` | 分享弹窗：左侧档位 + 逐项开关 + 脱敏，右侧 iframe 预览 |
| `screenshot-export.png` | 导出的 HTML 在浏览器里打开的样子（体现观感对齐原会话）|
