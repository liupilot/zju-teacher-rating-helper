# 浙江大学选课老师评价助手

ZJU Teacher Rating Helper 是一个 Chrome/Edge Manifest V3 浏览器扩展，帮助浙江大学学生在选课页面直接查看查老师网站的教师评价，无需复制姓名、打开网站、粘贴搜索。

当前版本 0.3.0（Manifest V3），需要 Chrome 96+ 或 Edge 96+（Chromium 96 及以上内核）；不支持 Firefox。作者：liupilot，项目主页：https://github.com/liupilot/zju-teacher-rating-helper

## 功能

- 自动识别课程教学班表格中的教师姓名
- 每位教师旁边显示评分与评价人数，或“同名 N 位”/“未找到”状态
- 点击评分标签打开插件自己的评价弹窗，显示：
  - 教师姓名、学院
  - 综合评分、评价人数
  - 开设课程与绩点
  - 最新 5 条评价
  - “评价中常提到”关键词（纯本地规则，不包装成客观事实）
- “查看完整评价”跳转到查老师网站对应的教师页面
- 同名教师不自动选择，弹窗内提供候选列表
- 查询结果使用 `chrome.storage.local` 缓存 24 小时

## 效果预览

选课页教学班表格中，每位教师旁直接显示评分与评价人数（图中教师姓名已打码）：

![选课页教师评分标签](images/效果图1.png)

点击评分标签打开的评价弹窗：综合评分、评价人数、开设课程与绩点、最新评价（图中教师姓名已打码）：

![教师评价弹窗](images/效果图2.png)

## 项目结构

```text
zju-teacher-rating-helper/
├── manifest.json
├── README.md
├── LICENSE
├── .gitignore
├── background/
│   ├── service-worker.js
│   ├── teacher-service.js
│   └── cache-service.js
├── content/
│   ├── content.js
│   ├── teacher-detector.js
│   ├── query-button.js
│   ├── teacher-service-client.js
│   ├── rating-display.js
│   ├── keyword-analyzer.js
│   ├── review-modal.js
│   ├── chalaoshi-search.js
│   └── teacher-helper.css
└── docs/
    ├── 整体技术报告-选课老师评价助手2.0.md
    ├── MODIFICATION_REPORT.md
    └── REVIEW_AND_SUGGESTIONS.md
```

## 项目文档

- [整体技术报告](docs/整体技术报告-选课老师评价助手2.0.md)：架构与数据流、模块实现、关键设计决策、迭代复盘
- [修改报告](docs/MODIFICATION_REPORT.md)：代码审查提出的六个问题的修复记录
- [代码审查与修改建议](docs/REVIEW_AND_SUGGESTIONS.md)：外部审查意见原文（问题均已修复）

## 数据来源

插件读取查老师站点的公开页面（旧站 `chalaoshi.netlify.app` 已停服）：

- `https://chalaoshi.de/search?q=<姓名>`：搜索结果片段，用于匹配教师与教师 id
- `https://chalaoshi.de/t/<id>/`：教师详情页，包含评分、评价人数、学院、开设课程与绩点
- `https://api.chalaoshi.de/comments/<id>?sort=time`：教师评论

同时配置了非官方镜像 `https://dahua309.uk`（接口结构完全相同）作为备用数据源：主源 `chalaoshi.de` 在国内直连会超时，需要代理；镜像免代理但每天有转发额度（北京时间 08:00 恢复）。插件按顺序尝试两个源，记住上次成功的源；遇到网络错误、超时（10 秒）、429/503 或镜像的“今日访问额度已用完”提示页时自动切换到另一个源。

查老师站点没有公开的 CSV 静态文件，插件在 background service worker 中直接请求上述页面并用正则解析 HTML。评论接口位于 `api.chalaoshi.de` / `api.dahua309.uk`，受 Cloudflare 保护，直接请求会被拦截，因此插件通过 `declarativeNetRequest` 动态规则为这两个接口的请求补上对应的 `Referer`。以上数据的版权归查老师网站及评论发布者所有，本扩展只做本地读取与展示。

## 安装方法

### Chrome 安装

1. 打开 `chrome://extensions`
2. 开启右上角“开发者模式”
3. 点击“加载已解压的扩展程序”
4. 选择本项目 `zju-teacher-rating-helper` 文件夹

### Edge 安装

1. 打开 `edge://extensions`
2. 开启左侧“开发人员模式”
3. 点击“加载解压缩的扩展”
4. 选择本项目 `zju-teacher-rating-helper` 文件夹

## 测试方法

1. 安装扩展后打开 `https://zdbk.zju.edu.cn/`
2. 展开任意课程，等待教学班表格出现
3. 教师姓名旁应出现“⭐ 查询评价”按钮，随后自动显示评分标签
4. 点击评分标签打开评价弹窗
5. 同名教师会在弹窗中列出候选，选择后查看对应教师详情
6. 点击“查看完整评价”验证新标签页跳转与自动搜索
7. 在扩展详情页打开 Service Worker 控制台，可执行 `ZJUTeacherCache.clearCache()` 清空缓存

## 常见问题

- 看不到按钮：确认扩展已加载，当前页面为 `https://zdbk.zju.edu.cn/`，并等待课程展开后的扫描
- 显示“查询失败”：查老师站点（chalaoshi.de 需代理；镜像 dahua309.uk 每日额度用完时不可用）都无法访问，稍后会自动重试
- 显示“同名 N 位”：查老师数据中存在多位同名教师，需要在弹窗中选择
- 显示“未找到”：查老师数据中暂无该教师
- 页面结构变化：控制台会提示“选课页面结构可能已变化”，需要更新识别规则
- 弹窗里没有评论：确认扩展拥有 `api.chalaoshi.de` / `api.dahua309.uk` 的主机权限（重新加载扩展即可），评论接口被拦截时评分与课程仍会显示

## 已知限制

- 识别依赖当前选课页真实 DOM 结构：`table.table.table-hover`、`tbody tr.body_tr`、`td.jsxm` 和表头“教师”
- 数据通过解析查老师新站页面得到，网站改版时需要同步更新解析规则
- 查老师新站有请求频率限制，插件把所有请求串行排队并对 429/503 自动重试；一页教师较多时评分标签会依次出现，首次加载约每位 2–4 秒
- 评论接口只返回一个净赞数，弹窗按净赞显示 👍/👎
- 同名且同学院的教师仍无法区分时，候选列表需要人工确认
- 查询结果缓存 24 小时，缓存期内不重新拉取数据

## 免责声明

- 本项目为个人学习作品，与浙江大学、浙江大学选课系统（`zdbk.zju.edu.cn`）以及“查老师”网站均无任何隶属或合作关系，不代表任何官方立场。
- 所有教师评价数据均来自“查老师”网站（主站 `chalaoshi.de`，镜像 `dahua309.uk`）的公开页面与接口。数据的版权与内容归原站及评论发布者所有，本扩展仅作读取与展示，不修改、不保存副本、不再对外分发。
- 评价内容属于发布者的主观意见，不代表本项目作者的立场；评分与评论仅供参考，不构成选课建议，请以学校官方信息为准。
- 扩展完全在浏览器本地运行，不收集、不上传任何用户数据，不读取账号信息。
- 第三方页面结构或数据格式发生变化时，功能可能失效或显示异常，作者不对此承担责任。
- 请合理、低频使用，避免给第三方站点造成额外负担；如原站或权利人对此有异议，作者会立即移除相关功能。
- 本项目以 MIT 协议按“现状”提供，不附带任何明示或暗示的担保。

