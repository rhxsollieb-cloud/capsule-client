# 胶囊知识库客户端

人与Agent共用的胶囊客户端，提供命令行和本地图形工作台。两种入口通过统一API浏览和修改服务端知识，按Git提交号同步胶囊，并在本地运行工具。

- 协议：胶囊 API v3。
- 环境：Node.js 24或以上，Git。

Windows 使用 Node.js 24 与 Git for Windows，在 PowerShell 中运行同一客户端；安装、路径及启动方式见[Windows 使用说明](docs/windows.md)。无需 WSL 或本机 Docker，连接远程 ONLYOFFICE 后可在浏览器编辑 Office。

## 安装与连接

原件和可重新生成的 Skill 派生结果共用默认 100 GB 缓存。用知识库菜单「原件缓存管理」或 `capsule cache` 查看分类用量、调节和迁移。工程、草稿、Git 同步仓库和运行资料独立保存。详见[缓存容量与位置](docs/content-cache.md#容量与位置)。

用工作台顶部「本机同步」或 `capsule work` 与同机 Agent 协作，离线保存已授权的内容，再由客户端续传。接口、接入范围和回滚步骤见[共享工作副本](docs/working-copy.md)。

v0.4.0 起，在线工作台会提示官方主分支更新。知识库菜单可手动检查，CLI 使用 `capsule client-updates`。保存工作并重启工作台后，符合条件的 Git 安装可自动更新。详见[更新通知和安装方式](docs/team-onboarding.md#客户端自动更新)。

首次升级到 v0.3.0 时，旧版用户需先[手动更新一次](docs/team-onboarding.md#手动更新-github-cli-版)。以后官方 HTTPS 仓库的 main 分支在启动前自动检查，ZIP 安装请下载新版发行包。

推荐用 [GitHub CLI](https://cli.github.com/) 安装和更新。首次克隆公开仓库的默认 `main` 分支，启动 `npm run ui` 时自动检查并快进。可用 `capsule self-update --check` 查看已安装与远程提交。没有 GitHub CLI 时可下载[最新发行 ZIP](https://github.com/rhxsollieb-cloud/capsule-client/releases/latest)。完整步骤见[同事接入说明](docs/team-onboarding.md)。

```powershell
gh repo clone https://github.com/rhxsollieb-cloud/capsule-client
Set-Location -LiteralPath '.\capsule-client'
npm.cmd ci
npm.cmd run ui
```

macOS 和 Linux 用相同的克隆命令，然后进入 `capsule-client` 运行以下两条：

```sh
npm ci
npm run ui
```

打开终端输出的本机地址，在“连接与登录”中填写知识库服务器、Office 服务地址及管理员分配的用户名密码。员工不需要编辑环境文件；客户端保存连接和12小时有效的登录会话，不保存密码。人和Agent通过前端或CLI使用同一账户登录，默认共用本机配置和权限，先用`node src/cli.mjs me`核对身份。连接、登录与切换见[登录说明](docs/login.md)。

本地开发默认服务端为`http://127.0.0.1:5184`，此时才需要在服务端项目运行`npm start`。连接公司远程服务无需本机服务端。需要短命令时可在本项目执行`npm link`，随后使用`capsule`。

以下环境配置供旧脚本兼容、维护或隔离开发使用；人和Agent的日常连接均通过界面或CLI connection/login完成。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| CAPSULE_SERVER_URL | http://127.0.0.1:5184 | 服务端地址 |
| CAPSULE_TOKEN | 空 | 兼容旧脚本的长期凭据，显式设置时优先于CLI登录会话；图形登录不使用此值，部署管理员凭据仅维护者保管 |
| CAPSULE_LEASE_TOKEN | 空 | Agent当前任务的编辑租约凭证，仅随受保护写入发送，不传给Skill运行环境 |
| CAPSULE_CLIENT_HOME | Windows：%LOCALAPPDATA%\Capsule；其他系统：安装目录/.local | 本地缓存、工作目录和运行记录 |
| CAPSULE_CONFIG_HOME | 当前用户配置目录 | 保存connection.sqlite；未设置时显式CAPSULE_CLIENT_HOME也隔离连接资料，具体路径见登录说明 |
| CAPSULE_UI_PORT | 5183 | 本地图形服务监听端口，也是默认客户端通道的端口 |
| CAPSULE_CLIENT_URL | http://127.0.0.1:5183，跟随CAPSULE_UI_PORT | skill-*命令连接的本机HTTP根地址；不改变图形服务监听端口 |
| CAPSULE_ONLYOFFICE_URL | http://127.0.0.1:8081 | 浏览器可访问的ONLYOFFICE Docs根地址，与服务端配置保持一致 |

本机连接由ConnectionStore管理，前端和Agent CLI默认共用登录会话。CLI显式环境值为兼容旧脚本保留优先级，图形工作台忽略环境中的长期令牌。Windows 默认缓存位于当前用户本地应用目录，其他系统仍随客户端安装位置定位；显式相对CAPSULE_CLIENT_HOME按启动目录解析，跨入口使用同一工作区应配置绝对路径。上传限额等图形服务配置见[界面说明](docs/ui.md)。

管理员单独提供知识库和 Office 的完整连接地址及个人账户。地址填写与本机端口设置见[远程连接说明](docs/tencent-connection.md)。

## 图形工作台

在客户端项目启动界面，首次使用即显示连接与登录入口。

```sh
npm run ui
```

界面地址默认为`http://127.0.0.1:5183`，CAPSULE_UI_PORT可修改端口。界面通过本地回环服务调用现有客户端模块，服务端认证值保存在本地进程；浏览器使用本机会话校验和同源检查。

ONLYOFFICE浏览器地址可在连接页的Office连接设置中修改。服务端维护者首次部署按[服务端部署说明](../capsule-server/docs/onlyoffice-deployment.md)执行，不向员工分发部署环境文件或JWT密钥。旧环境文件仅保留旧脚本或维护用途，普通工作台与Agent使用用户名密码登录会话。

工作台沿用VideoSeed的硬塑料视觉风格，支持亮色和深色主题。知识库与目录内容使用双列导航，中央按类型阅读和编辑，属性按需弹出；内容标题承载保存、文件菜单及活动提示。布局、草稿、并发会话、断链和清除规则见[界面说明](docs/ui.md)。

Markdown 目录管理正文与自有附件。HTML 目录提供带 JavaScript 交互的页面预览。Office使用自托管ONLYOFFICE Docs网页编辑DOCX/XLSX/PPTX；SQLite业务表使用Tabulator网格。格式和保存边界分别见[数据规范](docs/data-format.md)、[Office网页编辑](docs/office.md)和[数据库表格](docs/database.md)。

`npm run ui`先构建本机浏览器依赖，也可单独执行`npm run build:web`。web/vendor/为忽略的生成物，应用依赖不请求CDN。演示数据由独立脚本显式种入，来源、生成方式及重复执行规则见[开发示例](docs/demo-data.md)。

## 员工与管理入口

在知识库cube菜单打开“连接与登录”或“账户与管理”。管理员可创建员工、修改登录名和显示名称、重设密码、管理会话及兼容凭据、统一设置cap的非管理员访问档位、查询审计，以及创建、校验、下载和隔离恢复整库备份。界面和CLI复用src/operations/admin.mjs及服务端统一API，管理资料放服务端顶层SQLite，不写入cap。

```sh
node src/cli.mjs me
node src/cli.mjs help admin --json
node src/cli.mjs users
node src/cli.mjs cap-access 公司手册.md
node src/cli.mjs audit --name 公司手册.md --limit 30
node src/cli.mjs backup-create --label 上线前备份
node src/cli.mjs backups
```

人和Agent使用同一套用户名密码登录，CLI与工作台默认共用本机保存的12小时会话和账户权限。账户分管理员和普通员工（editor）。管理员为每个cap设置读写、只读或无访问，新cap默认读写。只读档下，创建者仍可保存修改和替换原件，其他员工可读取、下载或复制为新cap后编辑。无访问档仅管理员可访问。权限设置携revision，正文仍使用原token，多处挂载不扩大权限。详见[登录与身份](docs/login.md)。

backup-restore必须先预演并核对确认字段，仅在服务端受控恢复区新建隔离库；结果未知用原restoreId查询。恢复库旧登录会话及兼容长期凭据会撤销，密码需要重新设置，旧Office会话过期，不自动切换活动服务。原目录库丢失时可用backup-register按外存SHA-256认领备份目录后恢复。

初始化、权限和兼容凭据用法见[员工身份与审计](../capsule-server/docs/access.md)，备份覆盖、维护窗口及灾难恢复见[整库备份恢复](../capsule-server/docs/backups.md)。企业SSO、MFA和邮件密码找回尚未实现。

此管理入口需要配套更新并重启服务端与本机客户端桥接进程；先保存正在编辑的内容。单独刷新网页不会加载Node进程的新接口，me不可用时界面禁用写入并提示核对版本，不退回匿名管理员。

## Agent入口

Agent通过CLI调用同一客户端，可直接使用node src/cli.mjs，安装短命令后可使用capsule。先执行login或使用同一配置已有会话，非交互用--password-file文件或-读取密码，不传明文密码argv。会话和前端一样12小时到期，先用me核对身份，再查范围、展开正文；内容修改携当前token，运行代码使用run，回撤使用revert及event查询。名称、虚拟路径和原生entry的区别见[数据规范](docs/data-format.md)。

`capsules`、`mounts` 等是帮助组，执行命令时省略组名。用 `help 组或命令 --json` 读取机器声明。查子文档先用 `ls /父路径`，只知道名称时先用 `where 名称` 找到可见路径。用 `list` 查全库概要，用 `entries 名称` 查胶囊自己的文件。更多示例见 [CLI 说明](docs/cli-parity.md)。

第一次接触胶囊时，用`guide`列出主题，`guide data`了解数据模型，`guide cli`查看单项与批量操作，`guide skills`了解胶囊 Skill 接口，`guide skill-sdk`查询[远程开发与缓存](docs/skill-sdk.md)。指南离线读取随包文档，按 lines.nextLine 续读，也可用 --raw 取得所选说明正文。

```sh
node src/cli.mjs ls /
node src/cli.mjs help mounts --json
node src/cli.mjs guide
node src/cli.mjs guide cli --from 1 --limit 40 --raw
node src/cli.mjs guide skills --from 1 --limit 40 --raw
node src/cli.mjs guide skill-sdk --raw
node src/cli.mjs overview
node src/cli.mjs where 产品说明.txt
node src/cli.mjs read 产品说明.txt --from 1 --limit 20
node src/cli.mjs read 完整书稿.md --around 2000000 --limit 240
node src/cli.mjs read 完整书稿.md --anchor chapter-100 --limit 240
node src/cli.mjs search / --text 目标文字 --json-errors
node src/cli.mjs activity 产品说明.txt
node src/cli.mjs paths
node src/cli.mjs run 求和工具 -- 2 3
```

guide读取随包说明；health、stat、search、activity等查询实际服务端。activity只读列出全部未过期编辑会话、事件与Office状态，不发送心跳；会话数不是人数，占用提示不替代版本校验。

实际编辑使用独立的cap租约，浏览不占用，保存、结束编辑或离开立即释放；失联后20秒到期。Agent跨多条命令修改时使用lease-acquire/renew/release，以--lease或CAPSULE_LEASE_TOKEN携证明，仍须保留原正文token。完整用法、Office共享模式及异常磁盘锁处理见[并发说明](../capsule-server/docs/concurrency.md)。

系统盘紧张时可在「原件缓存管理」将原件迁移到其他盘，在「运行空间管理」或用 `capsule run-space` 预览重复副本。新版只自动回收同一提交上一份没有修改和产出的新版成功副本。[查看范围与保留方法](docs/content-cache.md#运行空间管理)。

重复同步复用本地完整提交，跨进程等待同一缓存锁；新版本可通过增量bundle减少旧历史和媒体的重复传输。changed表示本地checkout是否切换，不等于是否下载。缓存、注册Skill和独立运行副本各有生命周期；失败、锁异常和SQLite发布边界见[缓存架构](docs/architecture.md#同步与运行)。

CLI get、Office预览和工作台小原件共用有界原件缓存，每次条件重验身份及ETag，未变字节不重复下载；大媒体继续流式Range读取。后台纯查询暂停、未变详述不重取，租约与保存确认继续运行。容量、回收和计数验证见[原件缓存与流量](docs/content-cache.md)。

所有胶囊的 `ls`、`where` 使用[目录分页缓存](docs/content-cache.md#分层目录与预览)。Node.js Skill 可用 [`createSkillClient`](docs/skill-sdk.md#统一内容接口) 查询目录，读取文字、图片和附件，提供本地预览地址，缓存可重复计算的派生结果。浏览时按页核对权限和版本，最多复用 60 秒。

CLI 确认写入后，会自动刷新此服务端、此胶囊已有的原件缓存和已同步的 Git 工作树。没有缓存时不会主动下载副本。遇到本地改动或网络故障，已成功的写入仍返回原回执，另附 `cacheWarnings`。保留本地改动后按需执行 `sync` 或重新读取，避免重复提交。需要离线文件时用 `get` 导出，后续提交不会改动导出的文件。详见[写入后刷新](docs/content-cache.md#cli-写入后刷新)。

代码Skill使用SKILL.md和独立CLI，协作页面可选且纯本机运行。skill-register/status/start/reload/stop 经本机客户端管理，Agent CLI 与页面共享本机状态。发现新版本后，保存修改并在工作台点「更新并重载」，也可执行 `capsule skill-reload 名称`。无需协作时直接 run，不启动页面。格式、就绪协议、升级及示例见[Skill说明](docs/skills.md)。

## 渐进读取

list查询cap概要，ls展开虚拟位置，entries列举原生内容；read/details分页展开正文与详述。query用于实际文本或SQLite，preview只读提取docx/xlsx并保留提交和截断信息。按响应中的lines.nextLine或nextOffset续读，不把虚拟路径当原件路径。

大书可用read的--around行号或--anchor精确的`<a id="...">`锚点ID由服务端定位，与--from互斥。Markdown返回范围从目标所在受支持结构的起点开始，limit仍限制单次返回行数；按nextLine续读至目标及结构结束，或交给工作台分段阅读器完成续读。CLI支持安全整数范围内的行号，找不到锚点或结构过大时明确返回诊断，具体结构与复杂度边界见[API契约](../capsule-server/docs/api.md)。需要配套更新并重启服务端与本机桥接进程。

输出默认预算12000字符，可用--fields、--max-chars或--out控制；read/details及guide主题正文支持--raw。run 加 --raw 可分别读取 Skill 的标准输出与诊断。需要完整原件时使用 get。正文与JSON文件参数接受`-`作为标准输入。truncated/dataOmitted代表省略，超长单行和搜索候选页的续读限制见[CLI说明](docs/cli-parity.md)。宿主异常可用--json-errors取得机器诊断；Skill非零退出仍返回run回执，不能视为未执行。

## 创建与写入

在已有父路径下新建 Markdown 文档，用 `--into` 指定父路径。名称只写一次，需保留的 `.md` 写在名称中，类型用 `--kind markdown` 指定。

```sh
node src/cli.mjs ls /课程
node src/cli.mjs create 课程笔记.md --kind markdown --into /课程
node src/cli.mjs where 课程笔记.md
```

省略 `--into` 只创建胶囊，`--into /` 挂到顶层。创建和挂载分两次提交。若已创建但挂载未确认，先用 `where` 核对，确认缺失后只补 `mount`。详见[常用流程](docs/cli-parity.md#常用流程)。

复制到指定位置可用 `copy 源名称 副本名称 --token 源token --into /父路径`。批量导入新胶囊用 `import-batch`，默认类型为 markdown，普通文本请显式指定 text。批量改正文和整理位置分别用 `edit --prepare` 和 `organize --prepare`，对应的命令帮助中有 JSON 清单示例。

同一目录型 cap 的多文件更新用 `put-batch 名称 --file 清单.json --dry-run --out 预演.json` 预演，小型非媒体附件需要同一次提交时追加 `--atomic`。再用 `put-batch 名称 --file 清单.json --plan 预演.json` 沿用原版本和提交方式。清单格式、占用和部分成功回执见[CLI 工作流程](docs/cli-parity.md#复刻与发布)。

```sh
node src/cli.mjs create 工具 --description 工具入口 --into /
node src/cli.mjs create 求和工具 --kind code
node src/cli.mjs stat 求和工具
```

创建code会生成标准Skill骨架。准备一个本地`cli.mjs`替换其独立CLI。

```js
console.log(process.argv.slice(2).map(Number).reduce((sum, value) => sum + value, 0));
```

复制stat响应的token作为下条命令的TOKEN参数。

```sh
node src/cli.mjs put 求和工具 scripts/cli.mjs ./cli.mjs --token TOKEN
node src/cli.mjs mount 求和工具 /工具/求和工具
node src/cli.mjs history 求和工具
node src/cli.mjs sync 求和工具
node src/cli.mjs run 求和工具 -- 2 3
```

每次内容修改在原胶囊内形成新Git提交。再次运行时，客户端取得服务端当前提交，同步并核验后执行。run输出实际提交、退出码、stdout和stderr，工具失败时CLI返回非零。

Git对象和缓存原件位于cache/，版本元数据、缓存头、Skill登记和运行记录由顶层client.sqlite维护。run从所选提交的独立work副本启动固定CLI，使用持久state；它不复用注册work中的依赖。工作目录、环境和直接CLI调用的区别见[Skill说明](docs/skills.md)。

## HTML 页面

只有一份 HTML 时，使用 `create --kind html --body`。页面引用其他文件时，使用 `import --kind html` 一次导入整个静态站点目录。以下示例分别创建两个胶囊。

```sh
node src/cli.mjs create 季度简报 --kind html --body ./report.html
node src/cli.mjs import ./dist 商品图册 --kind html
node src/cli.mjs read 商品图册
node src/cli.mjs entries 商品图册 --directory=
```

导入目录根部必须有 UTF-8 编码的 `index.html`。将脚本、样式、图片、数据和子页面放在同一目录树内，并用相对路径引用，例如 `./assets/app.js`。前端工程应先构建，再导入构建产物。导入不会安装依赖或运行页面脚本。预览方式和限制见[工作台说明](docs/ui.md#html-交互页面)。

[阅读计划示例](examples/reading-plan/index.html)包含模块脚本、JSON 书单、样式和子页面。用 `node src/cli.mjs import ./examples/reading-plan 阅读计划演示 --kind html` 导入到当前连接的库后，在工作台“全部 cap”打开。每天阅读页数从 20 调到 25 时，预计天数应从 15 变为 12。点击“估算方式”查看子页面。示例不需要额外依赖，导入前请确认目标库和名称。

页面可通过[HTML SDK](docs/html-sdk.md)按授权读取其他胶囊、查询数据库，并在用户逐次确认后写入业务数据。可直接试用[阅读打卡簿示例](examples/html-database/index.html)。

发布前请核对整个目录，确保文件和构建产物均可共享。HTML 目录导入拒绝 `.env` 和除 `.env.example` 以外的 `.env.*` 文件，也不接收 `node_modules` 等本机运行目录。

`html` 需要配套更新服务端和客户端。既有的 text 或 files 胶囊保持原类别，其中的 HTML 仍按源码打开。需要本机 Node.js 后端时请用 [code Skill](docs/skills.md)。

## 目录导入与大书阅读

```sh
node src/cli.mjs import /本地/书稿目录 完整书稿.md --kind markdown --description 书稿与配图
node src/cli.mjs import /本地/Skill目录 书籍处理 --kind code
```

Markdown目录必须包含README.md，配图等自有原件位于assets/；files目录使用说明.md与assets/；code目录包含有效SKILL.md和scripts/cli.mjs。导入前准备干净目录，不包含.git、.env、依赖或本机运行材料。客户端检查来源、创建本机临时未压缩PAX归档、流式上传，服务端一次创建独立cap及初始提交；不覆盖已有名称、不自动挂载或运行。需要系统tar（Windows可使用系统或Git附带版本）；最多2GiB、10000文件，单文件512MiB。具体布局与失败恢复见[导入契约](../capsule-server/docs/import.md)，未知结果先查询目标与原事件，不重放导入。

多份 Markdown、HTML、普通文件、Office、媒体、SQLite 或原生目录可用 `import-batch 清单.json --dry-run` 预演，正式提交可用 `--verify --out 回执.json` 保留核对结果。清单可同时指定虚拟挂载。格式与失败恢复见[CLI 工作流程](docs/cli-parity.md#常用流程)。

工作台对长文字分页呈现，只渲染当前段及其图片，并支持行号跳转；只在完整载入且满足编辑预算时进入编辑，截断段不能直接保存。Markdown支持经过消毒的原书表格和锚点；附件始终限定当前cap。正文read/details按服务端nextLine续读，大文件本身不限1MiB，单次JSON仍有1MiB预算。全局搜索与query维持原有扫描边界，不能据此宣称已检索全书。

## 单文件与元数据

单文件可直接按名称get/put；目录型内容使用原生entry。CLI create默认text，图形新建默认Markdown，两者均可显式选kind。Markdown、HTML、SQLite媒体区、统一详述来源和Skill形态见[数据规范](docs/data-format.md)，不在cap内建立第二份登记。

## 版本、位置与清除

```sh
node src/cli.mjs history 产品说明.txt
node src/cli.mjs revert 产品说明.txt TARGET_COMMIT --token CURRENT_TOKEN
node src/cli.mjs event EVENT_ID
node src/cli.mjs events --status conflict
node src/cli.mjs stat 产品说明.txt --commit OLD_COMMIT
```

revert入队后等待终态，返回事件及结果。回撤恢复目标内容与对应元数据，并生成新提交。历史stat没有可写token，新的写入应使用当前stat结果。等待超时保留事件ID，先查询状态再决定后续操作。

**同一胶囊的全部入口共享下级。** 例如 `/甲/工具` 和 `/乙/工具` 都指向“工具”，在任一处挂载“求和工具”后，两处都会显示它。如果断开“工具 → 求和工具”，两处都将不再显示“求和工具”。如果只断开“甲 → 工具”，乙仍可展开工具及其下级。

在知识树菜单、文件菜单或属性中选“重命名”，先预览再确认。管理员及具备全部受影响位置编辑权的同事也可以用 `rename 旧名称或虚拟路径 新名称 --dry-run --out 改名计划.json` 预演原地改名，再用 `rename --plan 改名计划.json` 提交。管理员指定精确挂载和 `--into` 可同时变更直接父级，影响源和目标父胶囊的所有入口。其他挂载随 cap 更新名称。用 `edit --prepare` 与 `edit --plan` 按清单更新标题或路径引用。

`mount`、`move`、`unmount` 都支持 `--dry-run`。正式移动或断开时携预演的原位置 token。允许断开带下级的挂载，胶囊内容和内部父子关系保留，重新挂载可再次展开。批量组织从 `organize --prepare 操作数组.json --out 计划.json` 开始，审阅后用 `organize --plan 计划.json` 提交。完整示例见[CLI 工作流程](docs/cli-parity.md#常用流程)。整 cap 清除先用 `removal` 核对范围与阻止原因，再携实体 token 和 mountsToken 提交 `delete`，详见[数据规范](docs/data-format.md#写入组织与回撤)。

```sh
node src/cli.mjs unmount /工具/求和工具 --dry-run
node src/cli.mjs unmount /工具/求和工具 --token POSITION_TOKEN
```

## 数据库、媒体与日志

数据库仅支持SQLite，业务行、日志与自有media/通过统一接口管理，_cap_files由媒体服务维护。SQL、表格草稿与媒体外键规则见[数据库说明](docs/database.md)，具体参数以help为准。

`run 名称 --log-cap 数据库名称 -- 参数`显式将结果写入cap_run_logs。客户端也尝试保存本机运行记录；本机或远端日志失败均有logError并非零退出。保留实际运行回执、ID与目录核对结果，不能为了补日志重新执行工具。

## 开发

```sh
npm run check
npm test
```

check执行ESLint检查。单元测试使用隔离缓存，跨项目集成测试启动真实服务端，验证HTTP、CLI、Git同步和工具升级运行。成功默认静默，失败、跳过和警告可见。

集成测试默认查找同级`capsule-server/`，也可通过`CAPSULE_SERVER_ROOT`指定。部署及服务器内部实现的相对链接指向同级服务端项目。普通安装只需客户端源码和本机依赖。缺少服务端源码时跨项目集成测试明确跳过，其余客户端测试仍可执行。

前端交互使用独立的 Playwright Chromium 测试集：首次执行 `npm run test:e2e:install` 安装浏览器，再执行 `npm run test:e2e`；`npm run test:e2e:editing` 单独运行正文、数据库、属性和Office编辑场景。它启动隔离的真实服务端和本机工作台，缺少服务端源码时明确失败；失败截图与 trace 留在忽略的本机目录。运行、Office 服务替身及 CI 范围见[前端测试说明](docs/ui-testing.md)。

开发依赖中的minimatch通过overrides固定为11.0.1，修复说明见[服务端开发入口](../capsule-server/README.md)。升级工具链时重新核对该覆盖。

接口维护于[服务端API契约](../capsule-server/docs/api.md)，客户端运行经HTTP连接服务端。[架构说明](docs/architecture.md)维护客户端职责，[AGENTS.md](AGENTS.md)维护协作与开发约定。

## 当前边界

运行入口固定Node.js，可使用已准备的依赖并调用本机工具；客户端不自动安装依赖、不提供独立Python运行器或安全沙箱。Office服务、旧格式与数据库可编辑范围见对应说明。整库备份恢复已有管理员接口，恢复仅生成隔离库；通用跨cap引用、自动部署切换和周期备份仍未提供，见[覆盖与边界](docs/cli-parity.md)。

缓存锁异常、未知本地HEAD或脏内容需要先保留并核对；原PID退出不证明孤儿Git已经停止，客户端不自动删锁抢占。处理入口见[同步与运行](docs/architecture.md#同步与运行)。
