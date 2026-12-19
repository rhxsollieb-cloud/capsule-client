import assert from "node:assert/strict";
import test from "node:test";
import { KnowledgeTree } from "../web/tree.mjs";
import { renameProjection } from "../web/rename-dialog.mjs";

const page = (items, { total = items.length, nextOffset = null } = {}) => ({ items, total, nextOffset });
const branch = { name: "目录.md", path: "/目录.md", kind: "markdown", hasChildren: true };
const child = { name: "正文.md", path: "/目录.md/正文.md", kind: "markdown", hasChildren: false };

test("改名后搜索前保存的展开位置和当前子节点一起更新，路径相似的同级不受影响", async () => {
  const { paths, update } = renameProjection({
    previousName: branch.name, name: "新目录.md", commit: "new", movedPositions: [
      { from: branch.path, path: "/新目录.md" }, { from: child.path, path: "/新目录.md/正文.md" },
    ],
  });
  const other = { name: "旧目录.md", path: "/旧目录.md" };
  const snapshot = { items: [branch, other], selected: child, expanded: new Map([[branch.path, page([child])]]) };
  const tree = Object.assign(Object.create(KnowledgeTree.prototype), {
    filterSnapshot: snapshot, items: [branch], selected: branch, expanded: new Map(), refresh() {},
  });
  await tree.renamed(paths, update);
  assert.equal(tree.selected.name, "新目录.md");
  assert.equal(snapshot.selected.name, child.name);
  assert.equal(snapshot.selected.path, "/新目录.md/正文.md");
  assert.equal(snapshot.items[1], other);
  assert.equal(snapshot.expanded.get("/新目录.md").items[0].path, snapshot.selected.path);
});
function fixture(t, respond) {
  const calls = [], errors = [], selections = [];
  const element = { scrollTop: 80, addEventListener() {} };
  const tree = new KnowledgeTree(element, { onSelect: (item) => selections.push(item), onError: (error) => errors.push(error) });
  let renders = 0, loadingRenders = 0;
  tree.render = () => { renders++; element.scrollTop = 0; };
  tree.renderLoading = () => { loadingRenders++; };
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const input = JSON.parse(init.body); calls.push(input);
    const result = await respond(input);
    return result instanceof Response ? result : Response.json(result);
  });
  tree.items = [branch]; tree.total = 1; tree.nextOffset = null;
  return { tree, calls, errors, selections, element, renders: () => renders, loadingRenders: () => loadingRenders };
}

test("未变的已展开目录不重绘或触发选择，只查询当前可见层", { timeout: 5000 }, async (t) => {
  const state = fixture(t, ({ path }) => path === "/" ? page([branch]) : page([child]));
  state.tree.expanded.set(branch.path, page([child]));
  state.tree.expanded.set("/不可见旧目录", page([]));
  state.tree.selected = child;
  assert.equal(await state.tree.refreshBackground(), false);
  assert.equal(state.renders(), 0);
  assert.equal(state.loadingRenders(), 0);
  assert.equal(state.tree.selected, child);
  assert.equal(state.element.scrollTop, 80);
  assert.deepEqual(state.selections, []);
  assert.deepEqual(state.calls.map(({ path }) => path), ["/", branch.path]);
});

test("外部挂载更新已展开层，保留根和子层更多页、选择与滚动", { timeout: 5000 }, async (t) => {
  const roots = [branch, ...Array.from({ length: 99 }, (_, index) => ({ name: `根${index}`, path: `/根${index}` }))];
  const children = Array.from({ length: 100 }, (_, index) => ({ name: `子${index}`, path: `/目录.md/子${index}` }));
  const incoming = [{ name: "新Skill", path: "/目录.md/新Skill", kind: "code" }, ...children];
  const state = fixture(t, ({ path, offset = 0 }) => {
    const items = path === "/" ? roots : incoming;
    return page(items.slice(offset, offset + 50), { total: items.length, nextOffset: offset + 50 < items.length ? offset + 50 : null });
  });
  state.tree.items = roots; state.tree.total = 100;
  state.tree.expanded.set(branch.path, page(children));
  state.tree.selected = children[80];
  assert.equal(await state.tree.refreshBackground(), true);
  assert.equal(state.tree.items.length, 100);
  assert.equal(state.tree.expanded.get(branch.path).items.length, 100);
  assert.equal(state.tree.expanded.get(branch.path).nextOffset, 100);
  assert.equal(state.tree.selected, children[80]);
  assert.equal(state.element.scrollTop, 80);
  assert.equal(state.renders(), 1);
  assert.deepEqual(state.selections, []);
  assert.deepEqual(state.calls.map(({ path, offset }) => [path, offset]), [["/", 0], [branch.path, 0], ["/", 50], [branch.path, 50]]);
});

test("子层暂时读取失败保留展开缓存，重复相同错误只提示一次", { timeout: 5000 }, async (t) => {
  const state = fixture(t, ({ path }) => path === "/" ? page([branch]) : Response.json({ error: "暂时不可用" }, { status: 503 }));
  const previous = page([child]);
  state.tree.expanded.set(branch.path, previous);
  await state.tree.refreshBackground();
  await state.tree.refreshBackground();
  assert.equal(state.tree.expanded.get(branch.path), previous);
  assert.equal(state.renders(), 0);
  assert.equal(state.errors.length, 1);
});

test("后台迟到结果不覆盖过滤或刚展开的子树", { timeout: 5000 }, async (t) => {
  let finish;
  const state = fixture(t, ({ path }) => path === "/" ? new Promise((resolve) => { finish = resolve; }) : page([child]));
  const old = state.tree.refreshBackground();
  await state.tree.toggle(branch);
  finish(page([{ ...branch, description: "过期根" }]));
  await old;
  assert.equal(state.tree.items[0].description, undefined);
  assert.deepEqual(state.tree.expanded.get(branch.path).items, [child]);
  const stale = state.tree.refreshBackground();
  state.tree.request++; state.tree.query = "新过滤";
  finish(page([{ name: "旧根" }]));
  await stale;
  assert.equal(state.tree.query, "新过滤");
  assert.equal(state.tree.items[0].name, branch.name);
});

test("折叠重开共享未完成读，旧toggle不能清掉当前展开状态", { timeout: 5000 }, async (t) => {
  let finish, reads = 0;
  const state = fixture(t, () => ++reads === 1 ? new Promise((resolve) => { finish = resolve; }) : page([child]));
  const old = state.tree.toggle(branch);
  await state.tree.toggle(branch);
  const reopened = state.tree.toggle(branch);
  finish(page([{ name: "过期子层" }]));
  await Promise.all([old, reopened]);
  // api.mjs deliberately coalesces identical concurrent reads. The current
  // toggle owns that response; the older toggle must not mutate its state.
  assert.equal(reads, 1);
  assert.deepEqual(state.tree.expanded.get(branch.path).items, [{ name: "过期子层" }]);
  assert.equal(state.renders(), 4);
  assert.deepEqual(state.errors, []);
});

test("完整父列表确认已卸载时清掉隐藏展开缓存，保留当前内容选择", { timeout: 5000 }, async (t) => {
  const state = fixture(t, ({ path }) => path === "/" ? page([]) : Response.json({ error: "位置不存在" }, { status: 404 }));
  state.tree.expanded.set(branch.path, page([child]));
  state.tree.expanded.set(child.path, page([]));
  state.tree.selected = child;
  await state.tree.refreshBackground();
  assert.equal(state.tree.expanded.size, 0);
  assert.equal(state.tree.selected, child);
  assert.deepEqual(state.errors, []);
});

test("实际过滤完成后迟到后台结果不能覆盖过滤页或重新选择正文", { timeout: 5000 }, async (t) => {
  let finish;
  const filtered = { name: "过滤结果.md", kind: "markdown", permissions: { read: true, edit: true } };
  const state = fixture(t, (input) => input.action === "list" ? page([filtered])
    : new Promise((resolve) => { finish = resolve; }));
  state.tree.selected = child;
  const previous = state.tree.refreshBackground();
  await state.tree.setFilter("  过滤结果  ");
  assert.equal(state.tree.query, "过滤结果");
  assert.deepEqual(state.tree.items, [filtered]);
  const renders = state.renders();
  finish(page([{ ...branch, description: "迟到旧页" }]));
  assert.equal(await previous, false);
  assert.deepEqual(state.tree.items, [filtered]);
  assert.equal(state.renders(), renders);
  assert.equal(state.tree.selected, child);
  assert.deepEqual(state.selections, []);
  assert.deepEqual(state.errors, []);
  assert.equal(state.calls.filter((input) => input.action === "list").length, 1);
});

test("根加载更多先完成时，迟到后台第一页不能收回已加载页面", { timeout: 5000 }, async (t) => {
  const roots = Array.from({ length: 100 }, (_, index) => ({ name: `根${index}`, path: `/根${index}` }));
  let finish;
  const state = fixture(t, ({ offset = 0 }) => offset === 0 ? new Promise((resolve) => { finish = resolve; }) : page(roots.slice(50)));
  state.tree.items = roots.slice(0, 50); state.tree.nextOffset = 50; state.tree.total = 100;
  state.tree.selected = roots[15];
  const pending = state.tree.refreshBackground();
  await state.tree.more();
  finish(page(roots.slice(0, 50), { total: 100, nextOffset: 50 }));
  assert.equal(await pending, false);
  assert.deepEqual(state.tree.items, roots);
  assert.equal(state.tree.nextOffset, null);
  assert.equal(state.tree.selected, roots[15]);
  assert.deepEqual(state.selections, []);
  assert.equal(state.renders(), 1);
});

test("子层加载更多先完成时，后台旧子页不能覆盖新页数量", { timeout: 5000 }, async (t) => {
  const children = Array.from({ length: 100 }, (_, index) => ({ name: `子${index}`, path: `/目录.md/子${index}` }));
  let finish;
  const state = fixture(t, ({ path, offset = 0 }) => path === "/" ? page([branch])
    : offset === 0 ? new Promise((resolve) => { finish = resolve; }) : page(children.slice(50)));
  state.tree.expanded.set(branch.path, page(children.slice(0, 50), { total: 100, nextOffset: 50 }));
  const pending = state.tree.refreshBackground();
  await state.tree.moreChildren(branch);
  finish(page(children.slice(0, 50), { total: 100, nextOffset: 50 }));
  assert.equal(await pending, false);
  assert.deepEqual(state.tree.expanded.get(branch.path).items, children);
  assert.equal(state.tree.expanded.get(branch.path).nextOffset, null);
  assert.equal(state.renders(), 1);
  assert.deepEqual(state.selections, []);
});

test("前台读取期间不发后台请求，相同后台刷新不会叠加", { timeout: 5000 }, async (t) => {
  let finish;
  const state = fixture(t, () => new Promise((resolve) => { finish = resolve; }));
  for (const prepare of [
    () => { state.tree.loadingRequest = state.tree.request; },
    () => { state.tree.moreLoading = state.tree.request; },
    () => { state.tree.pendingChildren = new Set([branch.path]); },
    () => { state.tree.expanded.set(branch.path, { loading: true }); },
  ]) {
    prepare();
    assert.equal(await state.tree.refreshBackground(), false);
    state.tree.loadingRequest = undefined; state.tree.moreLoading = undefined; state.tree.pendingChildren = new Set(); state.tree.expanded.clear();
  }
  assert.equal(state.calls.length, 0);
  const first = state.tree.refreshBackground();
  assert.equal(await state.tree.refreshBackground(), false);
  assert.equal(state.calls.length, 1);
  finish(page([branch]));
  await first;
  assert.equal(state.tree.backgroundRefreshing, false);
  assert.equal(state.loadingRenders(), 0);
});

test("根读取失败保留全部缓存且后续恢复仍能显示新挂载", { timeout: 5000 }, async (t) => {
  let unavailable = true;
  const incoming = { name: "新增.md", path: "/新增.md", kind: "markdown" };
  const state = fixture(t, ({ path }) => path === "/" ? unavailable
    ? Response.json({ error: "根暂不可用" }, { status: 503 }) : page([branch, incoming]) : page([child]));
  const previous = page([child]); state.tree.expanded.set(branch.path, previous); state.tree.selected = child;
  const items = state.tree.items;
  await state.tree.refreshBackground();
  assert.equal(state.tree.items, items);
  assert.equal(state.tree.expanded.get(branch.path), previous);
  assert.equal(state.renders(), 0);
  assert.equal(state.errors.length, 1);
  unavailable = false;
  assert.equal(await state.tree.refreshBackground(), true);
  assert.deepEqual(state.tree.items, [branch, incoming]);
  assert.equal(state.tree.backgroundError, null);
  assert.equal(state.tree.selected, child);
  assert.deepEqual(state.selections, []);
});

test("父列表仍有未加载页时不能误删暂未出现的展开缓存", { timeout: 5000 }, async (t) => {
  const state = fixture(t, ({ path }) => path === "/" ? page([{ name: "新增根", path: "/新增根" }], { total: 51, nextOffset: 50 }) : page([child]));
  const previous = page([child]); state.tree.expanded.set(branch.path, previous);
  await state.tree.refreshBackground();
  assert.equal(state.tree.expanded.has(branch.path), true);
  assert.deepEqual(state.tree.expanded.get(branch.path).items, [child]);
  assert.deepEqual(state.errors, []);
  assert.deepEqual(state.selections, []);
});

test("共享父子关系断开后，清除两个入口及搜索快照的下级缓存，保留其他父节点和近名分支", async () => {
  const selected = { name: "图", path: "/乙/作品/包/图" };
  const entries = ["/甲/作品/包", "/乙/作品/包", "/丙/精选/包", "/丁/作品/包旧"];
  function state() {
    const expanded = new Map();
    for (const path of entries) {
      expanded.set(path.slice(0, path.lastIndexOf("/")), page([{ name: path.split("/").at(-1), path }]));
      expanded.set(path, page([{ name: "图", path: path + "/图" }]));
    }
    return { items: [{ name: "图" }], expanded, selected };
  }
  const tree = Object.assign(Object.create(KnowledgeTree.prototype), state(), { filterSnapshot: state(), refresh() {} });
  await tree.refreshPositions(entries[0]);
  for (const snapshot of [tree, tree.filterSnapshot]) {
    assert.equal(snapshot.selected.name, "图");
    assert.equal(snapshot.selected.path, undefined);
    assert.deepEqual(snapshot.expanded.get("/甲/作品").items, []);
    assert.deepEqual(snapshot.expanded.get("/乙/作品").items, []);
    assert.equal(snapshot.expanded.has(entries[0]), false);
    assert.equal(snapshot.expanded.has(entries[1]), false);
    assert.equal(snapshot.expanded.has(entries[2]), true);
    assert.equal(snapshot.expanded.has(entries[3]), true);
  }
});

test("移动入口更新被选中的另一入口下级，移动根挂载不影响其他父 cap 的同名子树", async () => {
  const tree = Object.assign(Object.create(KnowledgeTree.prototype), {
    selected: { name: "图", path: "/乙/作品/包/图" }, items: [], expanded: new Map(), refresh() {}, revealSelected() {},
  });
  await tree.refreshPositions("/甲/作品/包", "/新位置/包");
  assert.equal(tree.selected.path, "/新位置/包/图");
  await tree.refreshPositions("/包");
  assert.equal(tree.selected.path, "/新位置/包/图");
  await tree.refreshPositions("/新位置");
  assert.equal(tree.selected.path, undefined);
});

test("完整共享父级刷新后，折叠入口也不能保留已失效的下级或失效路径", async t => {
  const left = { name: "甲", path: "/甲" }, right = { name: "乙", path: "/乙" };
  const parent = { name: "父", path: "/甲/父" };
  const stale = { name: "子", path: "/乙/父/子" };
  const state = fixture(t, ({ path }) => path === "/" ? page([left, right]) : path === "/甲" ? page([parent]) : page([]));
  const { tree } = state;
  const changes = [];
  tree.onMountContext = (...args) => changes.push(args);
  tree.items = [left, right];
  tree.expanded.set("/甲", page([parent]));
  tree.expanded.set(parent.path, page([{ name: "子", path: "/甲/父/子" }]));
  tree.expanded.set("/乙/父", page([stale]));
  tree.expanded.set(stale.path, page([]));
  tree.selected = stale;
  await tree.refreshBackground();
  assert.deepEqual(state.calls.map(call => call.path), ["/", "/甲", "/甲/父"]);
  assert.equal(tree.expanded.has(stale.path), false);
  assert.deepEqual(tree.expanded.get("/乙/父").items, []);
  assert.equal(tree.selected.path, undefined);
  assert.equal(tree.selected.name, "子");
  assert.deepEqual(changes, [[stale, tree.selected]]);
});

test("重命名结果含新增入口和移除入口时，不把空值当成有效路径", async () => {
  const { paths, update } = renameProjection({
    previousName: "父", name: "新父", movedPositions: [
      { from: "/甲/父", path: "/甲/新父" }, { from: "/乙/父", path: null }, { from: null, path: "/丙/新父" },
      { from: "/乙/父/子", path: null },
    ],
  });
  const selected = { name: "子", path: "/乙/父/子" };
  const old = { name: "父", path: "/乙/父" };
  assert.equal(paths.has(null), false);
  assert.equal(update(old).path, undefined);
  assert.equal(update({ name: "父" }).path, undefined);
  const tree = Object.assign(Object.create(KnowledgeTree.prototype), {
    selected, items: [], expanded: new Map([["/乙", page([old])], [old.path, page([selected])]]), refresh() {},
  });
  await tree.renamed(paths, update);
  assert.equal(tree.selected.path, undefined);
  assert.equal(tree.expanded.has(old.path), false);
  assert.deepEqual(tree.expanded.get("/乙").items, []);
});

test("外部变更使入口无权读取时清掉旧下级，正文选择仍保留，其他入口独立刷新", async t => {
  const second = { ...branch, name: "另一个", path: "/另一个" };
  const state = fixture(t, ({ path }) => {
    if (path === "/") return page([branch, second]);
    if (path === branch.path) return Response.json({ error: "无权访问" }, { status: 403 });
    return page([{ ...child, path: second.path + "/" + child.name }]);
  });
  const { tree } = state;
  tree.onMountContext = () => {};
  tree.items = [branch, second];
  tree.expanded.set(branch.path, page([child]));
  tree.expanded.set(second.path, page([]));
  tree.selected = child;
  await tree.refreshBackground();
  assert.equal(tree.expanded.has(branch.path), false);
  assert.equal(tree.expanded.get(second.path).items[0].name, child.name);
  assert.equal(tree.selected.name, child.name);
  assert.equal(tree.selected.path, undefined);
  assert.equal(state.errors[0].status, 403);
});
