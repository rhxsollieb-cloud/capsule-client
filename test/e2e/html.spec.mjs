import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { importDirectory } from "../../src/operations/import.mjs";
import { test, expect, login, selectCap } from "./helpers.mjs";

test("HTML 示例在隔离页加载模块与数据，切换子页、预览草稿并保存", async ({ page, app }) => {
  const name = "阅读计划-" + randomUUID();
  const directory = fileURLToPath(new URL("../../examples/reading-plan/", import.meta.url));
  const cap = await importDirectory(app.api, { directory, name, kind: "html" });
  await app.api.json("/api/mounts", "POST", { name, path: "/" + name });
  await login(page, app);
  await selectCap(page, name);
  const frame = page.frameLocator("iframe.html-frame");
  await expect(frame.locator("#days")).toHaveText("15");
  await frame.locator("#pace").press("ArrowRight");
  await expect(frame.locator("#days")).toHaveText("12");
  await frame.getByRole("link", { name: /估算方式/ }).click();
  await expect(frame.getByRole("heading")).toHaveText("估算方式");
  await frame.getByRole("link", { name: /返回书单/ }).click();
  await expect(frame.locator("#days")).toHaveText("15");
  const edit = page.getByRole("button", { name: "占用并编辑 HTML 源码", exact: true });
  await edit.click();
  const editor = page.locator("textarea.text-editor");
  await expect(editor).toBeEditable();
  const source = '<h1>草稿</h1><button onclick="this.textContent=42">计算</button>';
  await editor.fill(source);
  await page.getByRole("button", { name: "预览 HTML", exact: true }).click();
  await frame.getByRole("button", { name: "计算" }).click();
  await expect(frame.getByRole("button")).toHaveText("42");
  expect((await app.api.json(app.api.path(name))).commit).toBe(cap.commit);
  await edit.click();
  await expect(editor).toHaveValue(source);
  await expect(editor).toBeEditable();
  await editor.press("ControlOrMeta+S");
  await expect(frame.getByRole("heading")).toHaveText("草稿");
  expect((await app.api.json(app.api.path(name, "read"))).body).toBe(source);
});

test("HTML 打卡簿通过 SDK 申请整库读取，每次写入单独确认，只有同意的打卡落库", async ({ page, app }) => {
  const name = "打卡页面-" + randomUUID();
  const target = "打卡记录-" + randomUUID();
  const database = await app.api.json("/api/capsules", "POST", { name: target, kind: "database" });
  const before = await app.api.json(app.api.path(target, "write"), "POST", {
    token: database.token, statements: [{ sql: "CREATE TABLE html_reading_checks(checkin_id TEXT PRIMARY KEY NOT NULL)" }],
  });
  const records = () => app.api.json(app.api.path(target, "query"), "POST", { sql: "SELECT checkin_id FROM html_reading_checks" });
  const directory = fileURLToPath(new URL("../../examples/html-database/", import.meta.url));
  const cap = await importDirectory(app.api, { directory, name, kind: "html" });
  await app.api.json("/api/mounts", "POST", { name, path: "/" + name });
  await login(page, app, app.editor);
  await selectCap(page, name);

  const frame = page.frameLocator("iframe.html-frame");
  const read = frame.getByRole("button", { name: "读取记录" });
  const add = frame.getByRole("button", { name: "打卡一次" });
  await frame.getByLabel("数据库胶囊名称").fill(target);
  await read.click();
  const access = page.getByRole("dialog", { name: "工作台 · 确认读取权限" });
  for (const text of [name, cap.commit, target, "整个目标胶囊"]) await expect(access).toContainText(text);
  await expect(access.getByRole("button", { name: "拒绝" })).toBeFocused();
  await access.getByRole("button", { name: "允许本次预览读取" }).click();
  await expect(frame.locator("#total")).toHaveText("0");

  const write = page.getByRole("dialog", { name: "工作台 · 确认数据库写入" });
  await add.click();
  await expect(write).toContainText(target);
  await write.getByRole("button", { name: "拒绝" }).click();
  await expect(frame.locator("#status")).toContainText("未获授权");
  expect(await records()).toMatchObject({ commit: before.commit, items: [] });

  await read.click();
  await expect(add).toBeEnabled();
  await add.click();
  await expect(write).toContainText(target);
  const statements = JSON.parse(await write.locator("pre").textContent());
  expect(statements).toEqual([{
    sql: "INSERT INTO html_reading_checks(checkin_id) VALUES (?)", parameters: [expect.stringMatching(/^[0-9a-f]{32}$/u)],
  }]);
  const id = statements[0].parameters[0];
  await expect(frame.locator("#receipt")).toContainText(id);
  await write.getByRole("button", { name: "提交本次写入" }).click();
  await expect(page.locator("#html-write-reports")).toContainText("写入成功");
  await expect(frame.locator("#total")).toHaveText("1");
  const after = await records();
  expect(after.items).toEqual([{ checkin_id: id }]);
  expect(after.commit).not.toBe(before.commit);
});
