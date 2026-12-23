import assert from "node:assert/strict";
import test from "node:test";
import { clearHtmlWriteReports, confirmHtmlAccess, reportHtmlWrite } from "../web/html-consent.mjs";

const page = { source: "月报", entry: "pages/1.html", commit: "1234567890abcdef", draft: false, target: "订单", operation: "read" };

function setup(t) {
  const previous = globalThis.document;
  class Element extends EventTarget {
    constructor(tag) { super(); this.tag = tag; this.children = []; }
    get childElementCount() { return this.children.length; }
    get text() { return [this.textContent, ...this.children.map(item => item.text)].join(" "); }
    set innerHTML(_value) { assert.fail("页面数据只能作为文本显示"); }
    setAttribute(name, value) { this[name] = value; }
    append(...items) { for (const item of items) item.parent = this; this.children.push(...items); }
    prepend(item) { item.parent = this; this.children.unshift(item); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this); }
    focus() { globalThis.document.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event("close")); }
    click() { this.dispatchEvent(new Event("click")); }
    all(tag) { return [...(this.tag === tag ? [this] : []), ...this.children.flatMap(item => item.all(tag))]; }
  }
  const body = new Element("body");
  globalThis.document = {
    body, createElement: tag => new Element(tag),
    getElementById: id => body.children.find(item => item.id === id),
    querySelector: selector => selector === "dialog[open]" && body.all("dialog").find(dialog => dialog.open),
  };
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  return body;
}

test("工作台读取授权说明整个目标、预览时限和草稿版本，默认聚焦拒绝", async t => {
  const body = setup(t);
  for (const operation of ["read", "query", "entries", "media"]) {
    const pending = confirmHtmlAccess({ ...page, operation, draft: true });
    const [dialog] = body.all("dialog");
    assert.ok(dialog.open);
    for (const label of [page.source, page.entry, page.commit, page.target, "未保存草稿", "整个目标胶囊", "本次预览", "带出知识库", "信任"])
      assert.ok(dialog.text.includes(label), label);
    assert.equal(globalThis.document.activeElement.textContent, "拒绝");
    globalThis.document.activeElement.click();
    assert.equal(await pending, false);
    assert.equal(body.childElementCount, 0);
  }
  const pending = confirmHtmlAccess(page);
  assert.match(body.text, /已保存版本/u);
  body.all("button").at(-1).click();
  assert.equal(await pending, true);
});

test("数据库写入每次单独确认，显示准确目标、完整 SQL 和参数，双向控制和样式作为可核对文本", async t => {
  const body = setup(t);
  const target = "订单\u202e</dd><style>body{display:none}</style>";
  const statements = [
    { sql: "UPDATE orders SET note = ? WHERE id = ?", parameters: ["批注".repeat(2000) + "\u2066\n末尾", 2] },
    { sql: "DELETE FROM orders WHERE id = :id", parameters: { id: 3 } },
  ];
  const request = { ...page, operation: "write", target, statements };
  for (const approve of [true, false]) {
    const pending = confirmHtmlAccess(request);
    assert.match(body.text, /提交后无法.*撤销/u);
    assert.ok(!/[\u202e\u2066]/u.test(body.text));
    assert.equal(JSON.parse(body.all("dd").at(-1).textContent), target);
    assert.deepEqual(JSON.parse(body.all("pre")[0].textContent), statements);
    body.all("button")[Number(approve)].click();
    assert.equal(await pending, approve);
    assert.equal(body.childElementCount, 0);
  }
});

test("Esc、关闭、撤销信号及无效请求均拒绝授权并移除弹窗", async t => {
  const body = setup(t);
  for (const operation of ["cancel", "close", "abort"]) {
    const controller = new AbortController();
    const pending = confirmHtmlAccess({ ...page, signal: controller.signal });
    const [dialog] = body.all("dialog");
    const accept = dialog.all("button").at(-1);
    if (operation === "abort") controller.abort();
    else if (operation === "cancel") dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    else dialog.close();
    accept.click();
    assert.equal(await pending, false);
    assert.equal(dialog.open, false);
    assert.equal(body.childElementCount, 0);
  }
  for (const extra of [{ signal: AbortSignal.abort() }, { operation: "write", statements: [] }, { operation: "other" }])
    assert.equal(await confirmHtmlAccess({ ...page, ...extra }), false);
  assert.equal(body.childElementCount, 0);
});

test("先退出全屏，退出期间撤销请求不会弹出迟到对话框", async t => {
  const body = setup(t);
  globalThis.document.fullscreenElement = {};
  let finish;
  globalThis.document.exitFullscreen = () => new Promise(resolve => { finish = resolve; });
  const controller = new AbortController();
  const pending = confirmHtmlAccess({ ...page, signal: controller.signal });
  assert.equal(body.childElementCount, 0);
  controller.abort();
  assert.equal(await pending, false);
  finish();
  await Promise.resolve();
  assert.equal(body.childElementCount, 0);
  globalThis.document.exitFullscreen = async () => { globalThis.document.fullscreenElement = null; };
  const next = confirmHtmlAccess(page);
  await Promise.resolve();
  assert.equal(body.all("dialog")[0].open, true);
  globalThis.document.activeElement.click();
  assert.equal(await next, false);
});

test("页面关闭后写入结果仍独立可见，未知或失败事件不会被覆盖，切换身份可清空", t => {
  const body = setup(t);
  reportHtmlWrite({ ...page, eventId: "event-1", uncertain: true, message: "连接中断" });
  reportHtmlWrite({ ...page, eventId: "event-2", ok: false, message: "版本冲突" });
  reportHtmlWrite({ ...page, eventId: "event-3", ok: true });
  assert.equal(body.all("dialog").length, 0);
  assert.equal(globalThis.document.activeElement, undefined);
  const [success, failed, pending] = body.all("article");
  assert.match(success.text, /写入成功.*event-3/u);
  assert.match(failed.text, /写入失败.*event-2.*版本冲突/u);
  assert.match(pending.text, /待核对.*event-1.*连接中断.*避免重复提交/u);
  success.all("button")[0].click();
  assert.equal(body.all("article").length, 2);
  clearHtmlWriteReports();
  assert.equal(body.childElementCount, 0);
});
