# 同事接入胶囊知识库

推荐用 GitHub CLI 安装和更新[胶囊客户端](https://github.com/rhxsollieb-cloud/capsule-client)。首次克隆公开仓库的默认 `main` 分支，以后在同一目录更新。知识库连接地址与个人账户由管理员单独发放。

## 推荐安装 GitHub CLI 版

先安装 [Node.js 24 LTS](https://nodejs.org/en/download/)、[GitHub CLI](https://cli.github.com/) 和 Git。Windows 选 [Git for Windows](https://gitforwindows.org/)，安装后重新打开 PowerShell。本机工作台和 CLI 使用原生 Node.js，无需 WSL、Docker 或服务端源码。使用远程 ONLYOFFICE 时，也无需安装 Microsoft Office。

在本人可写的本机目录打开 PowerShell，确认工具可用并安装客户端：

```powershell
node --version
git --version
gh --version
gh repo clone https://github.com/rhxsollieb-cloud/capsule-client
Set-Location -LiteralPath '.\capsule-client'
npm.cmd ci
npm.cmd run ui
```

若 `gh` 提示登录，用自己的 GitHub 账号执行 `gh auth login` 再克隆。仓库公开，无需申请读取权限。GitHub 账号用于获取客户端，工作台登录使用管理员发放的账户。`npm.cmd` 使用 Node 附带的 Windows 入口，保持现有 PowerShell 执行策略。首次安装依赖需要能访问 npm registry。

macOS 和 Linux 使用相同的克隆命令，然后执行 `cd capsule-client`、`npm ci` 和 `npm run ui`。

## 客户端自动更新

从 v0.4.0 起，登录工作台后可以接收官方主分支更新通知。在线工作台由知识库服务统一检查，通常两分钟内提示。断线重连后补收最新版本。侧栏「客户端有更新」可查看本机和主分支提交号。知识库菜单中的「检查客户端更新」也能手动查看。自动通知不刷新页面、不安装代码、不关闭编辑器。服务端暂不可用时会退避重连。Git 安装会检查本机是否已经包含通知中的旧提交，已包含时返回 ahead 并略过提醒。分支分叉时请用 `capsule self-update --check` 确认能否快进。

- 使用官方 Git 安装的用户先保存工作，在原终端按 Ctrl+C 停止工作台，再运行 `npm run ui`。启动时独立核实官方主分支并按原有规则更新。
- ZIP 安装会显示版本差异，请核对官方发行包的提交号和校验值，解压到新目录。主分支可能比已发布的 ZIP 更新。
- 设置 `CAPSULE_AUTO_UPDATE=0` 同时停用自动通知和启动更新，仍可手动检查。选「此版本不再提醒」只对本页面中的该版本生效。
- CLI 使用 `capsule client-updates` 查询同一版本。用 `capsule client-updates --after 上次返回的latest` 等待下一次变化，约 20 秒无变化会返回相同标识。客户端不会执行通知携带的命令或采用通知提供的下载源。
- 旧客户端需要先更新一次才能接收通知。v0.3.0 官方 Git 安装重启工作台时会尝试升级，ZIP 和更早版本按下文手动升级。

从 v0.2.0 或更早的安装升级时，先按下文步骤手动更新一次。没有 GitHub CLI 时也可使用 `git clone https://github.com/rhxsollieb-cloud/capsule-client.git` 安装。执行 `git remote get-url origin` 可核对当前来源，SSH 地址和第三方镜像均不会自动更新。

从官方 HTTPS 仓库安装的 main 分支在每次 `npm run ui` 启动前检查 Git 提交。已打开工作台时不会打断编辑，关闭后下次启动再检查。普通胶囊命令不会自动升级客户端。Git 版按提交判断版本，即使 package.json 的版本号相同也能识别新提交。

```sh
capsule self-update --check
capsule self-update
```

未链接短命令时使用 `node src/cli.mjs self-update --check` 或 `npm run client:update`。检查只刷新 Git 远程引用，current 和 latest 分别给出本机和主分支提交。state 为 current 表示已是最新，available 表示有更新，updated 表示已完成快进。deferred 会说明暂缓原因，unsupported 表示安装渠道不匹配。ZIP 安装沿用下文发行包步骤。

只允许从官方仓库快进。更新前先在临时目录构建页面并检查 CLI，依赖变化时根据锁文件准备新依赖。准备失败或离线时沿用原版本。主分支有本机修改、存在暂存内容、分支分叉或工作台正在运行时暂缓更新。不会自动提交、推送、暂存或丢弃自己的修改。更新保留登录、缓存、Skill 状态和本机草稿。设置 `CAPSULE_AUTO_UPDATE=0` 可停用启动检查。

开发分支默认不更新。维护者可在当前仓库用 `git config --local capsule.autoUpdateBranch 分支名` 指定一条允许跟随官方 main 的开发分支。仅允许不与更新文件重叠的未暂存改动，依赖清单有差异也会暂停。删除该配置即可恢复默认规则。

## 手动更新 GitHub CLI 版

先保存并停止旧工作台，在原来的克隆目录确认当前分支为 `main`。

```powershell
git status --short --branch
gh repo sync --source rhxsollieb-cloud/capsule-client --branch main
npm.cmd ci
npm.cmd run ui
```

更新后可在克隆目录执行 `node src/cli.mjs --version` 核对本机客户端版本。此命令也适用于解压安装。

macOS 和 Linux 将 `npm.cmd` 换成 `npm`。更新只做快进，先保留自己的源码修改，遇到分支分叉时按提示核对。在追踪 `origin/main` 的本地 `main` 上，`git pull --ff-only` 也是更新方式。以前克隆了开发分支的同事先运行 `git fetch origin`，再用 `git switch main` 切换。若尚无本地 `main`，用 `git switch --track origin/main` 创建追踪分支。

## 备选安装 ZIP

没有安装 GitHub CLI 或需要离线传递源码包时，可从[最新发行版](https://github.com/rhxsollieb-cloud/capsule-client/releases/latest)的 Assets 下载 `capsule-client-提交号.zip` 和同页的 `SHA256SUMS`。浏览器下载无需 GitHub 账号。ZIP 仍需要 Node.js、Git 及 npm 依赖安装。

在下载目录打开 PowerShell，把以下「提交号」换成文件名里的实际值，核对 ZIP 的 SHA-256：

```powershell
Get-FileHash -LiteralPath '.\capsule-client-提交号.zip' -Algorithm SHA256
Get-Content -LiteralPath '.\SHA256SUMS'
```

校验一致后解压并启动：

```powershell
Expand-Archive -LiteralPath '.\capsule-client-提交号.zip' -DestinationPath '.\Capsule-提交号'
Set-Location -LiteralPath '.\Capsule-提交号\capsule-client'
npm.cmd ci
npm.cmd run ui
```

macOS 和 Linux 核对 SHA-256 后解压，进入 `capsule-client` 执行 `npm ci` 和 `npm run ui`。ZIP 不含 Git 历史，升级时先停止旧工作台，再把新包解压到新目录并重新安装依赖。

## 登录

打开启动终端显示的本机地址，默认为 `http://127.0.0.1:5183`。在「连接与登录」中填入管理员提供的知识库服务器地址、用户名及密码，再展开「Office 连接设置」填入管理员提供的 Office 服务地址。首次连接时请核对两个地址，保留 HTTPS、主机名及端口。

首次登录后可在「连接与登录」中修改本人密码，再重新登录。客户端保存连接和有期限的会话。界面与 CLI 可在同一系统用户下使用同一个本机配置。登录和会话变更见[连接与登录说明](login.md)。

## 使用与保留本机配置

- **访问权限** 按管理员为 cap 设置的档位生效。读写档可编辑和保存。只读档下，创建者仍可保存修改和替换原件，其他员工可阅读、下载或复制为新的可编辑 cap。无访问档的 cap 仅对管理员可见。
- **编辑**：进入编辑前先取得占用。遇到占用或版本冲突先核对现有内容。保存 Office 文件后，等知识库确认提交。关闭前保存，在启动终端按 Ctrl+C 停止客户端。
- **Windows 配置**：两种安装方式默认继续使用当前用户在 `%LOCALAPPDATA%\Capsule` 中的配置和缓存。已有自定义路径时沿用原配置，见[Windows 使用说明](windows.md#本机路径与配置)。
- **CLI**：在客户端目录运行 `node src/cli.mjs me` 核对身份，再用 `node src/cli.mjs guide cli` 查看日常和批量用法。切换安装目录后可从新目录重新链接 `capsule.cmd`。

macOS 和 Linux 的缓存默认位于安装目录的 `.local`。在原克隆目录更新可沿用该目录。通过 ZIP 换目录前，用 `node src/cli.mjs paths` 和 `node src/cli.mjs connection` 核对本机路径。需要沿用原运行目录时，可用 `CAPSULE_CLIENT_HOME` 和 `CAPSULE_CONFIG_HOME` 分别指定原来的绝对路径。见[本机保存与隔离](login.md#本机保存与隔离)。

## 常见问题

- **Node、Git 或 gh 未找到**：核对安装和 PATH，重新打开 PowerShell，再运行版本检查。也可按上面的备选步骤使用 ZIP。
- **端口已占用**：先确认旧客户端已停止。需要同时使用另一个本机端口时，按[远程连接说明](tencent-connection.md)指定独立端口。
- **HTTPS 或权限报错**：核对管理员提供的完整地址和本机系统时间，保留错误信息交给管理员。保留证书验证。
- **无法保存**：先查看占用、权限与版本提示。以知识库保存回执判断是否已提交。
