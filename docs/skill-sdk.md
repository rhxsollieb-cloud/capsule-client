# 远程 Skill 开发 SDK

用 `capsule guide skill-sdk --raw` 或 `capsule --remote guide skill-sdk --raw` 查看本页。未安装短命令时，在客户端目录将 `capsule` 换成 `node src/cli.mjs`。本页随客户端分发，离线也能查询。

开发新的 JS Skill 时，使用 `const { createSkillClient } = await import(process.env.CAPSULE_SKILL_SDK)`，再创建 `const capsule = createSkillClient()`。同一窗口沿用一个实例。用 `capsule.list("/")` 查目录、`capsule.readText(name)` 读文字、`capsule.open(name)` 读字节。内外库协作使用 `openSkillWorkspace`，详见[共享工作区与原生操作](#共享工作区与原生操作)和[统一内容接口](#统一内容接口)，命令行可用 `capsule guide skill-sdk --limit 200 --raw`。

编辑已有内容时用 `createSkillClient({ scope }).work` 读取、提交并跟踪工作版本。完整调用、合并键、附件顺序和升级说明见[共享工作副本](working-copy.md)。固定引用仍用已确认的 commit。

## 查看远程工作区

先用 `capsule connection` 和 `capsule me` 核对服务端与账号。远程 Cap 保存团队的正式数据。客户端在本机运行 Skill、渲染界面并复用缓存。开发和测试请使用隔离的测试库。

```sh
capsule --remote --scope "Print Seed" extensions
capsule --scope "Print Seed" stat "Print Seed 共享工作区"
capsule run "Print Seed" --raw -- --help
capsule run "Print Seed" --raw -- --actor 排版 editors list
capsule stat "品牌图文采集与对比共享素材"
```

`--scope` 选择宿主的内部库。当前客户端也接受 `--remote --scope`，实际连接由客户端配置决定。Skill 自定命令通过 `run` 的分隔符 `--` 传入。用 `capsule guide skills` 查看代码包格式、脚本入口和生命周期。

## 在 Node.js Skill 中读取原件

宿主通过 `CAPSULE_CLIENT_CLI` 提供入口。CLI 和 UI 都能在进程内调用，沿用本机当前登录身份。不要把认证信息或原件版本令牌发送给浏览器。

```js
import { pathToFileURL } from "node:url";
const { readSkillContent } = await import(pathToFileURL(process.env.CAPSULE_CLIENT_CLI).href);
const gallery = await readSkillContent("品牌图文采集与对比共享素材", "assets/catalog.json");
const data = JSON.parse(gallery.bytes.toString("utf8"));
const project = await readSkillContent("Print Seed 共享工作区", "assets/catalog.json", {
  scope: "Print Seed",
});
```

`readSkillContent(name, entry, options)` 接受原生路径，默认入口传 `undefined`。返回 `bytes`（Buffer）、`name`、`entry`、`commit`、`token`、`etag`、`cacheHit` 和 `cached`。缺少响应头时对应值为 null。目录内容由所属 Skill 解码。

同一入口导出的 `statSkillCapsule(name, {scope, incarnation, signal})` 读取当前记录、版本和权限，不读取正文。指定内部库身份时直接在这次请求中双向核验。返回存储层 kind，若带 batchWriteBytes，可用 `atomicBatchFits(state, [{remote, size}])` 判断非媒体文件清单是否符合单次提交的数量和编码字节上限。

- 省略 `scope` 访问外层库。内部库首次用 `extensions` 核对宿主，后续将其 `incarnation` 传入 options，或设置 `CAPSULE_SCOPE_INCARNATION`。同名重建后必须重新核对身份。
- `expectedToken` 可固定本次读取的 Cap 版本。变化时返回 409，先刷新目录再选择要读的文件。可传 `signal` 独立取消读取。
- 单次缓冲上限 16 MiB。已知大文件直接用 `capsule get 名称 原生路径 新文件` 流式下载。仅遇到 `CONTENT_TOO_LARGE` 时可切换下载方式，消费前重新核对版本和摘要。旧客户端缺少导出时可走同一作用域的 `get`。鉴权失败、版本不符或网络异常时禁止回退到旧数据或其他库。

## 缓存、渲染与协同

1. 打开页面先读目录。只加载可见项目需要的预览，导出或处理时再读原件。图片 URL 绑定内容版本，版本变化时刷新。私有内容按权限要求重验。
2. `readSkillContent` 和 CLI 的 `get` 共用原件缓存。每次复用都向服务端重验权限和强 ETag，304 复用已验证字节。并发相同身份、作用域、版本和路径的普通 SDK 请求合并，独立取消的请求除外。交互浏览可用下文的 `createSkillClient` 在短时间内按页复用权限。
3. 按服务端、宿主、内部库身份、Cap 和原生路径隔离。原件缓存默认全局共用 100 GB，可通过外层 `capsule cache` 调节并迁移，按最近使用时间回收。内部库不借用外层 Git 副本。用 `capsule paths` 查看本机位置。
4. 拖动、缩放和选中在本机处理。持续编辑只为目标对象续锁。共享写入须提交读取时的版本，冲突后重新核对，结果未知时先查事件。不可用新令牌盲目覆盖。
5. 上传时复用摘要一致的原件，先写不可变内容，最后提交目录。发布前用 `put-batch --dry-run` 核对清单，使用返回的版本提交。跨多个文件的批量上传可能只完成一部分，应按回执逐项核对。

## 验收

用两个账号分别读取同一测试资源，检查首次下载、再次读取的 `cacheHit`、版本变化和撤权结果。用两个工程、不同 `--actor` 验证独立修改可并行，同一对象的旧版本被拒绝。本机缓存损坏应重新下载，不能改变远程原件。

## 共享工作区与原生操作

Skill 同时使用内部库与外层数据时，从 `CAPSULE_SKILL_SDK` 导入 `openSkillWorkspace`。每个运行会话创建一次并注入各业务服务。复用同一套公共接口，无需再导入客户端私有模块、派生新的 CLI 子进程或解析标准输出。

```js
const { openSkillWorkspace } = await import(process.env.CAPSULE_SKILL_SDK);
const { root, local, work } = await openSkillWorkspace();
const mounts = await local.where("工程", { limit: 30, offset: 0 });
const files = await local.entries("工程", { directory: "assets", limit: 30 });
const state = await work.readJSON({ name: "工程", entry: "assets/doc.json" });
state.value.title = "新标题";
const saved = await work.submitManifest({
  name: "工程", revision: state.revision,
  manifest: { entry: "assets/doc.json", text: JSON.stringify(state.value) },
});
const confirmed = await work.wait({ id: saved.id });
```

- `root` 访问外层库，`local` 固定宿主及内部库身份，`work` 等于 `local.work`。可给入口传入 `{scope, incarnation}`。账号、连接或内部库变化时重新打开工作区。可用同一工作区的 `createReader()` 隔离可选外层预览的失败与取消。内部启动的 Skill 不能通过在线命令切换库。
- 原有 `createSkillClient`、`openSkill` 和独立内容接口继续可用。下列能力在 `createSkillClient` 和工作区客户端上提供。`openSkill()` 会话共用同一套 `.work` 接口。旧版宿主缺少必要功能时，应提示升级并在操作前停止。
- `entries(name,{directory,limit,offset,signal})` 读取原生目录，空字符串表示根层，省略 directory 为平铺。逐页核对 commit。`where(name,{limit,offset,signal})` 读取挂载位置。位置变化与正文提交独立。
- `withContent(name,{entry,expectedToken,range,signal,cacheStream,onProgress,localFile},consume)` 对应原有流式读取。只在回调中消费 Response，完整下载可用第二参数的缓存统计和 copyTo。Range 只读单段。正式交付先核对在线版本、权限和同步状态。
- `activity.me()` 返回 principal。`activity.read({name,clientId})` 查询协作，心跳用 `activity.heartbeat({name,clientId,sessionId,scope:"content",entry,dirty})`，结束用 `activity.release({name,clientId,sessionId})`。两种 ID 使用不同的 UUID。心跳只表示活动。
- `withLease(name,async (lease,verify) => …)` 管理在线内容操作的取租、续租和释放。每次写前调用 verify，给同一目标提交独立的 `--lease` 参数及原版本 token。凭据留在进程内。
- `execute(argv,{input})` 用独立字符串数组调用固定库的原生内容、版本和位置操作。支持 read、details、entries、where、history、event、events、position、get、create、import、import-batch、mount、move、unmount、rename、update、write、write-details、put、put-batch、remove-entry、revert 和 copy。参数遵循 CLI，标准输入用 input 传入，返回完整对象，检查批量回执和 exitCode。不要接受浏览器提供的任意 argv。结果未知先查事件。写入后失效当前目录会话，并提示已打开的工作副本重验基线。其他会话需要立即看到最新结果时用 fresh。
- `work.readJSON` 每次先核对工作副本。用 since 省略未变化的正文，用 revision 拒绝基线变化。相同名称、工程、原生路径和工作版本的 JSON 在当前客户端内复用，每次返回独立对象。最多 32 份，按原始 JSON 字节和键计量，合计最多 8 MiB。业务结构校验由 Skill 负责。
- `work.submitManifest` 使用原有工作队列，支持 attachments 数组和最后提交的 manifest，单项沿用 work.submit 的变更格式。附件与清单按序确认，不能假设多文件是单个服务端事务。编辑态的 id 可能指向阻塞队首。交付应等待实际提交返回的 id 并核对确认版本，不能将某次队首回执套到后续内容。

### 受限数据与本机窗口

- `root.access(name)` 通过管理员接口只读核对外层 Cap 的权限，不能修改权限。权限修订和内容版本各自独立。受限数据每次访问都要同时检查当前策略和读取权限，内容提交未变也需要复核。
- `client.query(name, { sql, params, limit, offset, signal })` 通过只读接口执行参数化查询。params 为数组或对象。文本查询改传 `{ text, entry, limit, offset, signal }`。按页取 1–100 项，跨页核对同一提交。不得转发浏览器任意 SQL。
- 敏感原件使用 `client.withContent(name, { entry, expectedToken, cacheStream: false }, consume)`。显式关闭缓存时，整件和单段 Range 都直接向服务端核权读取，跳过原件缓存。单文件上传可用 `client.execute(["put", name, entry, file, "--token", token], { cache: false })`，不留上传候选或主动回填 Git 与原件缓存。工作副本仍会重新核验基线。上述选项不清除既有文件。私有临时文件由调用方限权创建，用后清理。
- `await workspace.startUI()` 由已登记的远程 Skill 命令连接自己的本机窗口，返回 `{ url, commit }`。宿主核对登录、当前名称、状态目录及运行提交，不接受其他 Skill 名称。若页面滞后，先保存草稿再更新。独立状态目录不能借用原窗口。

## 工作台请求与 Markdown

从 `CAPSULE_SKILL_SDK` 导入以下函数，无需构造工作区。请求必须先通过工作台的会话、同源及权限检查。

- `await readRequestBody(request, limit)` 读取 Node.js 的 IncomingMessage，返回 Buffer。按业务指定正整数字节上限，实际流量超限时排空请求并抛出带有 status 413 和 code BODY_TOO_LARGE 的错误。接入方仍需检查内容类型、表单和附件规则。
- `createMarkdownParser()` 每次返回独立的 markdown-it 解析器，关闭原始 HTML，最大嵌套深度为 32。按页面设置附件渲染规则并限制外部资源。不要用客户端 CLI 路径定位依赖包。
- `loadHostDependency(name)` 仅允许按固定包名加载客户端的 `xlsx`、`yauzl` 或 `playwright`。这些包由客户端声明为运行依赖，安装时可省略开发依赖。缺失时返回错误码 HOST_DEPENDENCY_UNAVAILABLE，不自动安装或启动浏览器。其他依赖仍按 Skill 声明独立管理。

## 统一内容接口

`CAPSULE_SKILL_SDK` 和 `CAPSULE_CLIENT_CLI` 均导出 `createSkillClient({scope, incarnation})`。省略参数时访问外层库。内部库按宿主及身份分别创建实例。已有 `openSkill` 的命令执行与协作接口保持不变。

```js
const { createSkillClient } = await import(process.env.CAPSULE_SKILL_SDK);
const capsule = createSkillClient();
const page = await capsule.list("/产品素材", { limit: 50 });
const text = await capsule.readText("产品说明.md");
const bytes = await capsule.open("产品说明.md", { entry: "assets/封面.jpg" });
```

- `list(path, options)` 也接受 `list({ name, limit, offset })`，自动定位该名称的挂载位置。查询下一页用返回的 `path` 和 `nextOffset`。按需调用 `search({path, kind, query, text, offset, limit})`。同页再次读取返回独立副本，`sessionHit` 为 true 表示直接复用当前会话。只在展开对应目录后请求下一层。
- `open` 返回 Buffer，`readText` 严格解码 UTF-8。单文件或默认正文省略 `entry`，附件指定原生相对路径。两者与下方派生接口支持 `signal`、`fresh`、`expectedToken` 和清单上的 `commit`。内容和单项派生结果的缓冲上限均为 16 MiB。大文件使用下文的流式接口。
- 已核对的清单页或直接读取的版本最多复用 60 秒，切换卡片不会延期。期间远端修改和撤权可能尚未反映。手动刷新或提交成功后调用 `capsule.invalidate()`。需即时核对时传 `fresh: true`，需固定操作版本时传 `expectedToken`。遇到 409 或 `PREVIEW_CHANGED` 时重读目录或原件再选择。不要用过期结果授权写入。

### 按清单复用不可变附件

适用于媒体和大段文字按摘要命名、多个工程共用同一 Cap 的场景。每次需要核对协作版本时调用 `stat`，与读取清单及附件共用一个客户端。下例中的 `manifest.images` 是示例 Skill 自己的清单格式。

```js
const workspace = createSkillClient({ scope, incarnation });
const head = await workspace.stat(name);
const manifest = JSON.parse(await workspace.readText(name, {
  entry: "assets/catalog.json", expectedToken: head.token,
}));
const { sha256 } = manifest.images[selectedId];
const source = { entry: `assets/blobs/${sha256}.bin`, sha256, commit: head.commit };
await workspace.withImmutable(name, source, response => saveStream(response.body));
const thumbnail = await workspace.cache.getOrCreate({
  source: name, ...source, operation: "thumbnail", version: 1, params: { width: 160 },
  createFromStream: response => resizeToWebp(response.body, 160),
});
```

- `stat(name, {signal})` 每次联网核对版本、作用域和读取权限，返回服务端记录并登记本次提交。已核验的 `list`、`search` 也可提供提交号。未经该会话核验的提交号不能授权缓存读取。有效期最多 60 秒。协作应用应保留自己的更短刷新周期、写前核对及冲突处理。
- Skill 须从该提交的清单选出具体对象和变体，校验引用，并在返回前检查是否被并发改名、删除或替换。文件名是 64 位小写十六进制 SHA-256，可带扩展名。传 `sha256` 和 `commit` 后，已核验的同库同路径同内容可跨提交复用，其他路径和可变文件沿用常规接口。禁止用浏览器传入的任意摘要或路径替代清单。版本变化后先重读清单再选择。
- `withImmutable(name, options, consume)` 完整校验后将 Response 交给回调，在回调内消费流并返回结果。单件上限 8 GiB。小件可用 `open(name, options)` 或 `readText`，缓冲上限仍为 16 MiB。不可变读取不组合 `fresh`、`expectedToken` 或 `range`，逐次核权、媒体片段用 `withSkillContentStream`。
- 可传 `local: async ({signal}) => bytes` 在未命中时提供已有 Buffer 或 Uint8Array。无副本时返回 undefined。摘要不符时按当前授权获取远端内容，读取错误直接报告。SDK 不会删除或改写原有工作文件。
- 派生接口使用相同的 `entry`、`commit` 和 `sha256`，命中时无需打开原件。缺失时选择 `create` 接受小件 Buffer，或 `createFromStream(response, {signal})` 流式处理。派生输出仍限 16 MiB。

### 接入现有 Skill 页面

在 Skill 后端选定素材后调用 `await capsule.previewUrl(row.name, {commit: row.commit})`，将返回的相对路径交给图片、音频或视频元素。附件支持 `entry`。从包内取缩略图时传 `thumbnail: {root, entry}`，由后端选定该路径。先用同一实例的 `list` 或 `search` 取得提交号可以省去单项查询。单独按名称生成地址时会核对该 Cap。

```js
// 放在已有回环服务核对 Host、GET 和本次会话随机路径前缀之后。
const key = req.url.slice(prefix.length);
if (key.startsWith("media/")) return await capsule.servePreview(req, res, key);
```

客户端只响应当前实例登记的媒体，最多保留 4096 个地址。切换账号、关闭进程或换版后重新取得地址。页面仅负责展示，浏览器无须保存索引或缓存副本。播放器请求片段时先尝试已缓存的完整原件，缺失时按实际 Range 传输。下载使用严格核权的原件接口。

### 派生缓存

```js
const headings = await capsule.cache.getOrCreate({
  source: "产品说明.md", operation: "headings", version: 1, params: { level: 2 },
  create: bytes => bytes.toString("utf8").split("\n").filter(s => s.startsWith("## ")).join("\n"),
});
```

返回 Buffer。仅在 Skill 运行环境中使用，调用时沿用创建客户端时的作用域。缓存键包含登录身份摘要、Skill、服务端、作用域、来源 Cap、原生路径、原件 ETag、操作名、处理版本和 JSON 参数。对象键排序，数组保留顺序。处理逻辑变动时递增版本。命中时跳过计算，缺失时调用 `create(bytes, {signal})`，可同步或异步返回字符串、Buffer 或 Uint8Array。

只传入可安全重复执行的本地纯函数。派生结果和原件共用 100 GB，可随时被回收。禁止在回调中提交收费请求或写入业务数据。草稿、唯一产出和回执需独立保存。

## 目录与预览会话

所有 Node.js Skill 均可从同一个宿主入口导入以下接口。启动时只读直属目录，在用户选到具体内容后才取预览。按浏览会话创建实例并复用，切换卡片时保留原列表。以下示例在用户选中单文件图片后读取预览。

```js
import { pathToFileURL } from "node:url";
const sdk = await import(pathToFileURL(process.env.CAPSULE_CLIENT_CLI).href);
const view = sdk.createSkillPreviewSession();
const page = await view.readSkillDirectory({ path: "/", limit: 50, offset: 0 });

async function previewImage(row, signal) {
  return view.withPreview(row.name, undefined, { commit: row.commit, signal },
    async response => Buffer.from(await response.arrayBuffer()));
}
```

- `readSkillDirectory({path, limit, offset, signal})` 返回 `items`、`total`、`nextOffset`、`path`、`cacheHit`。用 `name` 代替 `path` 时优先核对上次可见位置，失效后重新定位。翻页固定返回的 `path`，用 `nextOffset` 续查，直到它为 null。每次显式查询都会联系服务端，只有收到匹配的 304 才标记命中。
- `view.searchSkillCapsules({path, kind, query, text, limit, offset, signal})` 按页搜索。旧服务端的目录项缺少 `commit` 时，用同一会话在选中的末级分类搜索，取结果的名称与提交号。独立导出的 `readSkillDirectory`、`searchSkillCapsules` 和 `whereSkillCapsule(name, options)` 可用于普通查询，均可指定 `scope`、`incarnation`。独立查询不授予会话预览权限。
- `createSkillPreviewSession({scope, incarnation})` 固定作用域。只有本实例查到且含提交号的条目可传给 `withPreview(name, entry, {commit, range, signal, thumbnail}, consume)`。附件传原生路径，单文件传 undefined。播放时可传单段 `range` 如 `bytes=0-65535`，在回调内消费 `response.body`。避免把整段音视频读入内存。可用 `thumbnail: {root, entry}` 读取当前 Skill 包内缩略图，路径由 Skill 后端确定，云附件仍核对包版本和摘要。
- 每页权限和版本自查询起最多复用 60 秒，切换卡片不会延长。期内已缓存的预览可能暂时反映旧权限或旧内容。到期后下次读取合并同页核对。用户刷新、写入成功后调用 `view.invalidate()` 并重读列表。收到 `PREVIEW_CHANGED` 或 `CONTENT_VERSION_CHANGED` 时重新选择版本。鉴权失败或复核失败时停止展示，不能改用旧文件。
- 下载、导出、需即时核权的读取使用 `withSkillContentStream(name, entry, {expectedToken, range, signal, scope, incarnation}, consume)` 或 `readSkillContent`。流式接口每次联网核权，单段范围优先从已核验的本地完整文件读取。回调只转发必要的内容和范围响应头，不向浏览器转发版本令牌。旧版客户端缺少新导出时使用原有逐次核验方式。
- 完整原件默认复用客户端缓存，无须每个 Skill 再配置缓存目录。指定 `expectedToken` 可以固定版本。旧参数 `cacheStream:true` 仍可与 `expectedToken` 一起使用，不能和 `range` 组合。普通缓存单件上限 8 GiB，缓冲读取上限仍为 16 MiB。
- 回调 `consume(response, stats)` 可读取 `stats.cacheHit`、`stats.retained` 及来源 `stats.source`，依次表示本机复用、能够留存和实际来源。来源取值为 `cache`、`checkout`、`local` 或 `network`。缺少统计时不能据此推断下载量或留存情况。需要编辑时，在回调内 `await stats.copyTo(新文件绝对路径)` 即可创建独立副本。目标已存在会拒绝覆盖。旧客户端可在回调内将响应体流式写入新文件。
- 可选 `localFile` 用于从已知制作目录迁入历史原件，限宿主掌握的本机绝对路径。不要接受浏览器传入的任意路径。候选须与服务端确认的长度、Git ETag 一致。可选 `onProgress(event)` 报告 `authorize`、`waiting`、`download`、`verify` 或 `ready` 阶段，下载时可读取 `received` 和 `size`。阶段与字节数只反映本次读取。
