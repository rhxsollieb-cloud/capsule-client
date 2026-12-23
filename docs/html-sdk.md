# 在 HTML 页面中使用知识库

[阅读打卡簿](../examples/html-database/index.html) 是一个单文件示例。读者输入数据库胶囊名称，先查看累计次数，再确认打卡。每次打卡新增一条带独立编号的记录，页面随后按编号查询，确认这次打卡确实入库。多人同时操作时，累计次数可能一次增加多条。

## 跑通示例

在已登录的客户端项目根目录执行。选一个允许测试写入的现有 `database` 胶囊。示例中的“读书会练习库”和“读书会打卡页”请换成实际库名和全库未占用的页面名称。

1. 读取数据库的类别和当前版本，再检查示例表是否存在。

   ```sh
   node src/cli.mjs stat "读书会练习库"
   node src/cli.mjs query "读书会练习库" --sql "SELECT sql FROM sqlite_schema WHERE name = 'html_reading_checks'"
   ```

2. 若查询的 `items` 为空，将下方的 `CURRENT_TOKEN` 替换为该次查询返回的 `token`，执行一次建表。若表已存在，核对用途和结构后再使用。建表需要数据库编辑权限，页面 SDK 不提供建表操作。

   ```sh
   node src/cli.mjs write "读书会练习库" --token CURRENT_TOKEN --sql "CREATE TABLE html_reading_checks(checkin_id TEXT PRIMARY KEY NOT NULL)"
   ```

3. 导入示例。打开工作台的“全部 cap”，选中刚创建的页面。

   ```sh
   node src/cli.mjs import ./examples/html-database "读书会打卡页" --kind html
   ```

4. 输入数据库名称，点击“读取记录”。核对工作台显示的来源、目标和权限后允许读取。新表的累计次数应为 0。点击“打卡一次”，核对目标库、`INSERT` 语句及打卡编号，确认提交。页面会重新查询，首次打卡成功后应显示 1。拒绝写入不会增加次数。

## 接入自己的页面

在入口 `index.html` 中先加载工作台提供的经典脚本，再运行自己的代码。工作台在预览中保留 `__capsule__/sdk.js` 这个路径，导入目录时无需附带 SDK。子页如 `pages/report.html` 使用 `../__capsule__/sdk.js`。直接双击本地文件无法使用这些能力。

```html
<button id="show">读取书单</button>
<pre id="books"></pre>
<script src="./__capsule__/sdk.js"></script>
<script>
  document.getElementById("show").onclick = async () => {
    const output = document.getElementById("books");
    try {
      const page = await window.capsule.read("读书会书单", { from: 1, limit: 20 });
      output.textContent = page.body;
    } catch (error) {
      output.textContent = error.message;
    }
  };
</script>
```

本页自带的 CSS、脚本、附件和数据照常用相对路径访问，见[HTML 页面](../README.md#html-页面)。跨胶囊调用使用 `window.capsule`。工作台代当前登录者执行请求，页面无需保存登录凭据。请用 `textContent` 显示查询结果，避免把数据当作 HTML 执行。

## 五个方法

方法都返回 Promise。`name` 是胶囊的确切名称，`entry` 和 `directory` 相对目标胶囊根目录。选项只传下表列出的字段。省略不用的字段，使用普通 JSON 值，选项序列化后最多 1 MiB。

| 调用 | 参数与返回值 |
| --- | --- |
| `capsule.read(name, options)` | 可传 `entry`、`limit`，用 `from`、`around`、`anchor` 之一定位。行号从 1 开始，锚点用于 Markdown。省略 `entry` 时读取默认正文，如 HTML 的 `index.html`。返回 `body`、`entry`、`lines`、`commit` 和 `token` 等，按 `lines.nextLine` 续读。 |
| `capsule.entries(name, options)` | 省略 `directory` 时平铺列文件，传 `directory: ""` 列根层，传目录路径列下一级。支持 `limit`、`offset`，返回 `items`、`total`、`nextOffset`，分层列举时带 `commit`。 |
| `capsule.query(name, options)` | 仅限数据库。传只读 `sql`，可传绑定参数 `parameters`、`limit`、`offset`。返回 `columns`、`items`、`nextOffset`、`commit` 和 `token` 等。行按列名取值，如 `items[0].total`。 |
| `capsule.media(name, entry)` | 单文件可省略 `entry`。仅接受工作台可预览且长度明确的图片、音频或视频，单个原件最多 32 MiB。返回临时 Blob URL，可赋给 `img.src` 等。移除或替换媒体后用 `URL.revokeObjectURL(url)` 释放。 |
| `capsule.write(name, { token, statements })` | 仅写入数据库。传入该库的版本和 1 至 100 个 `{ sql, parameters? }` 对象。每条语句以 `INSERT`、`UPDATE`、`DELETE` 或 `REPLACE` 开头。整批按一次事务提交，返回 `results`、`commit`、新 `token` 和可用的 `eventId` 等。 |

按 `nextOffset` 续查下一页，跨页核对版本。版本变化时重新读取。SQL 中用占位符绑定数据，避免拼接用户输入。示例的核心步骤如下，完整的操作锁定和异常处理见[打卡簿源码](../examples/html-database/index.html)。

```js
async function checkIn(name, checkinId) {
  const before = await capsule.query(name, {
    sql: "SELECT COUNT(*) AS total FROM html_reading_checks",
  });
  const receipt = await capsule.write(name, {
    token: before.token,
    statements: [{
      sql: "INSERT INTO html_reading_checks(checkin_id) VALUES (?)",
      parameters: [checkinId],
    }],
  });
  const after = await capsule.query(name, {
    sql: "SELECT checkin_id FROM html_reading_checks WHERE checkin_id = ?",
    parameters: [checkinId],
  });
  return { receipt, found: after.items.length === 1 };
}
```

## 授权和版本

- 首次读取某个目标胶囊时，工作台会显示来源页面、入口、版本或草稿标记和目标。允许后，本次预览可读取该目标整个版本的正文、附件和可查询数据。即使只请求一行，授权范围也覆盖整个目标胶囊。仅向可信页面授权。
- 拒绝读取后，本次预览不会再次询问该目标。如需重新选择，在工作台重新打开预览。目标版本由其他操作改变后，下一次读取需要再次授权。关闭预览或切换会话后，原授权失效。来源 HTML 已有新版本时请从工作台重新载入。
- 首次写入前，必须在本次预览对同一数据库调用 `query`，保留返回的 `token`。它标识整个数据库的版本。另一张表的变更也可能使它失效。成功写入后可使用回执的新版本，示例会重新查询再允许下一次打卡。
- **每次写入都要单独确认。** 工作台列出目标数据库、完整语句和参数。确认仅对本次提交有效，工作台还会检查编辑权限并申请编辑占用。拒绝某次写入不会撤销已有读取授权。

## 失败时怎么办

捕获错误后显示 `error.message`，按可用的 `code`、`status`、`uncertain` 和 `eventId` 决定下一步。一次只提交一个写入请求，等待结果期间禁用写入按钮。

| 情况 | 页面处理 |
| --- | --- |
| `HTML_ACCESS_DENIED` 或 403 | 停止本次操作。核对用户选择和目标访问权限，避免循环弹窗。 |
| `VERSION_CONFLICT`、`EDIT_BUSY` 或 409 | 保留用户输入并重新查询，核对变更或等待占用释放，由用户决定是否再次提交。 |
| 410 或来源已变化 | 从工作台重新打开预览，重新获取目标版本。 |
| 400、413、415 或 429 | 分别检查参数及 SQL、减小请求或媒体、换用支持的媒体格式、等待已排队的请求结束。 |
| `uncertain === true` | 写入结果未知，包括部分超时、无效回执和 `RESULT_UNKNOWN`。保留打卡编号及已有的事件 ID，禁止自动重试。 |

**收到写入成功回执后，重新查询失败也不能再次写入。** 示例会保留打卡编号，只允许“核对记录”。若未查到该编号，原事件仍可能在执行。关闭页面前记下编号，并查看工作台独立显示的写入结果。可用下列命令核对，将占位值替换为原操作的实际值。没有事件 ID 时跳过第一条。

```sh
node src/cli.mjs event EVENT_ID
node src/cli.mjs query "读书会练习库" --sql "SELECT checkin_id FROM html_reading_checks WHERE checkin_id = ?" --params '["打卡编号"]'
node src/cli.mjs history "读书会练习库" --limit 5
```
