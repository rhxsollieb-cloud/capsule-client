# 远程 Skill 开发 SDK

用 `capsule guide skill-sdk --raw` 或 `capsule --remote guide skill-sdk --raw` 查看本页。未安装短命令时，在客户端目录将 `capsule` 换成 `node src/cli.mjs`。本页随客户端分发，离线也能查询。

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

1. 打开页面先读目录。只加载可见项目需要的预览，导出或处理时再读原件。图片 URL 绑定实际内容摘要，摘要变化时刷新。私有内容按权限要求重验。
2. SDK 和 CLI 的 `get` 共用原件缓存。每次复用都向服务端重验权限和强 ETag，304 复用已验证字节。并发相同身份、作用域、版本和路径的普通 SDK 请求合并，独立取消的请求除外。
3. 按服务端、宿主、内部库身份、Cap 和原生路径隔离。原件缓存默认全局共用 100 GB，可通过外层 `capsule cache` 调节并迁移，按最近使用时间回收。内部库不借用外层 Git 副本。用 `capsule paths` 查看本机位置。
4. 拖动、缩放和选中在本机处理。持续编辑只为目标对象续锁。共享写入须提交读取时的版本，冲突后重新核对，结果未知时先查事件。不可用新令牌盲目覆盖。
5. 上传时复用摘要一致的原件，先写不可变内容，最后提交目录。发布前用 `put-batch --dry-run` 核对清单，使用返回的版本提交。跨多个文件的批量上传可能只完成一部分，应按回执逐项核对。

## 验收

用两个账号分别读取同一测试资源，检查首次下载、再次读取的 `cacheHit`、版本变化和撤权结果。用两个工程、不同 `--actor` 验证独立修改可并行，同一对象的旧版本被拒绝。本机缓存损坏应重新下载，不能改变远程原件。
