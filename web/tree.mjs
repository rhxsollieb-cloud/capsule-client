import { action } from "./api.mjs";
import { button, node, replace } from "./dom.mjs";
import { icon } from "./icons.mjs";
import { TreeActions } from "./tree-actions.mjs";
import { redrawTree, refreshTreeBackground, syncMountContext } from "./tree-refresh.mjs";
import { branchUpdate } from "./mount-paths.mjs";

const sameItem = (item, selected) => item === selected || Boolean(item && selected?.name === item.name && (!item.path || selected.path === item.path));

export class KnowledgeTree {
  constructor(element, { onSelect, onRequestSelect, onError, onEmpty, onViewChanged, onManage, onMountContext, nodeActions, onBindRow, iconForItem, request = action }) {
    this.element = element;
    this.onSelect = onSelect;
    this.onRequestSelect = onRequestSelect;
    this.onError = onError;
    this.onEmpty = onEmpty;
    this.onViewChanged = onViewChanged;
    this.onMountContext = onMountContext;
    this.onBindRow = onBindRow;
    this.iconForItem = iconForItem;
    this.requestData = request;
    this.mode = "tree";
    this.query = "";
    this.kind = "";
    this.expanded = new Map();
    this.selected = null;
    this.items = [];
    this.nextOffset = null;
    this.request = 0;
    if (onManage || nodeActions) this.actions = new TreeActions(element, { onManage, onError, ...nodeActions });
    this.handleKeydown = (event) => this.keyboard(event);
    this.element.addEventListener("keydown", this.handleKeydown);
  }
  destroy() {
    this.request++;
    clearTimeout(this.filterTimer);
    this.element.removeEventListener("keydown", this.handleKeydown);
    this.actions?.menu.destroy();
  }
  async setMode(mode) {
    this.mode = mode;
    if (mode === "tree") this.kind = "";
    await this.refresh();
  }
  async setKind(kind) {
    this.kind = kind;
    this.mode = "all";
    await this.refresh();
  }
  async renamed(paths, update) {
    // Search retains its own expansion and selection snapshot for when the filter is cleared.
    for (const state of [this, this.filterSnapshot]) {
      if (!state) continue;
      state.selected = update(state.selected);
      const retained = item => paths.get(item.path) !== null;
      state.items = state.items.filter(retained).map(update);
      state.expanded = new Map([...state.expanded].filter(([path]) => paths.get(path) !== null).map(([path, page]) => [
        paths.get(path) || path, { ...page, items: page.items?.filter(retained).map(update) },
      ]));
    }
    await this.refreshPositions();
  }
  async refreshPositions(from, to) {
    // The same direct relation may appear in many branches, including
    // collapsed paths and a saved tree behind search. Drop every old copy
    // before reloading. Keep the selected content even if it has no path.
    const previous = this.selected;
    if (from) {
      const detach = branchUpdate(from);
      const update = to ? branchUpdate(from, to) : detach;
      const retained = item => detach(item) === item;
      for (const state of [this, this.filterSnapshot]) {
        if (!state) continue;
        state.selected = update(state.selected);
        state.items = state.items.filter(retained);
        for (const [path, page] of state.expanded) {
          if (!retained({ path })) state.expanded.delete(path);
          else if (page.items) state.expanded.set(path, { ...page, items: page.items.filter(retained) });
        }
      }
    }
    const movedSelection = to && from && this.selected !== previous ? this.selected?.path : undefined;
    this.restorePages = { root: this.items.length, children: new Map([...this.expanded].map(([path, page]) => [path, page.items?.length || 0])) };
    this.restoreScroll = this.element?.scrollTop;
    await this.refresh();
    if (movedSelection && this.selected?.path === movedSelection) await this.revealSelected();
  }
  isTreeView() { return this.mode === "tree" && !this.query && !this.kind; }
  async setFilter(value, { delay = 0 } = {}) {
    const query = value.trim();
    if (query === this.query) return;
    if (query && !this.query) {
      this.filterSnapshot = { expanded: new Map(this.expanded), items: this.items, nextOffset: this.nextOffset, selected: this.selected, scrollTop: this.element.scrollTop, selectionChanged: false };
    }
    if (!query && this.filterSnapshot) {
      this.expanded = this.filterSnapshot.expanded;
      this.items = this.filterSnapshot.items;
      this.nextOffset = this.filterSnapshot.nextOffset;
      if (!this.filterSnapshot.selectionChanged) this.selected = this.filterSnapshot.selected;
      this.restoreScroll = this.filterSnapshot.scrollTop;
      this.restorePages = { root: this.items.length, children: new Map([...this.expanded].map(([path, page]) => [path, page.items?.length || 0])) };
      this.filterSnapshot = null;
    } else { this.restoreScroll = undefined; this.restorePages = undefined; }
    this.query = query;
    this.request++;
    this.nextOffset = null;
    clearTimeout(this.filterTimer);
    this.renderLoading();
    if (delay) this.filterTimer = setTimeout(() => this.refresh(), delay);
    else await this.refresh();
  }
  async refresh() {
    clearTimeout(this.filterTimer);
    const request = ++this.request;
    this.loadingRequest = request;
    const restorePages = this.restorePages;
    this.renderLoading();
    try {
      const result = await this.fetchRange((offset) => this.fetchPage(offset), restorePages?.root || 0, request);
      if (request !== this.request) return;
      this.items = result.items;
      this.nextOffset = result.nextOffset;
      this.total = result.total;
      const expandedPaths = this.isTreeView() ? [...this.expanded.keys()] : [];
      const children = await Promise.allSettled(expandedPaths.map((path) => this.fetchRange((offset) => this.fetchChildren(path, offset), restorePages?.children.get(path) || 0, request)));
      if (request !== this.request) return;
      children.forEach((child, index) => {
        const path = expandedPaths[index];
        if (!this.expanded.has(path)) return;
        if (child.status === "fulfilled") this.expanded.set(path, child.value);
        else this.expanded.delete(path);
      });
      const inaccessible = expandedPaths.filter((path, index) => [403, 404].includes(children[index].reason?.status));
      syncMountContext(this, expandedPaths, inaccessible);
      redrawTree(this);
      if (this.restoreScroll !== undefined) { this.element.scrollTop = this.restoreScroll; this.restoreScroll = undefined; }
      if (this.restorePages === restorePages) this.restorePages = undefined;
      this.onEmpty?.(result.total === 0);
    } catch (error) {
      if (request !== this.request) return;
      replace(this.element, node("p", "tree-message error-message", error.message), button("重试", () => this.refresh(), "button ghost"));
      this.onError(error);
    } finally {
      if (this.loadingRequest === request) this.loadingRequest = undefined;
    }
  }
  refreshBackground(options) { return refreshTreeBackground(this, options); }
  fetchChildren(path, offset) { return this.requestData("ls", { path, limit: 50, offset }); }
  fetchPage(offset) {
    return this.isTreeView()
      ? this.fetchChildren("/", offset)
      : this.requestData("list", { query: this.query || undefined, kind: this.kind || undefined, limit: 50, offset });
  }
  async fetchRange(fetchPage, count, request) {
    let result = await fetchPage(0);
    const items = [...result.items], offsets = new Set([0]);
    while (items.length < count && result.nextOffset !== null && result.nextOffset !== undefined && !offsets.has(result.nextOffset)) {
      if (request !== this.request) return result;
      offsets.add(result.nextOffset);
      result = await fetchPage(result.nextOffset);
      items.push(...result.items);
    }
    return { ...result, items };
  }
  async more() {
    const request = this.request;
    if (this.moreLoading === request || this.nextOffset === null || this.nextOffset === undefined) return;
    this.moreLoading = request;
    try {
      const result = await this.fetchPage(this.nextOffset);
      if (request !== this.request) return;
      this.items.push(...result.items);
      this.nextOffset = result.nextOffset;
      this.total = result.total;
      redrawTree(this);
    } catch (error) { if (request === this.request) this.onError(error); }
    finally { if (this.moreLoading === request) this.moreLoading = undefined; }
  }
  async toggle(item) {
    if (!this.isTreeView()) return;
    if (this.expanded.has(item.path)) {
      this.expanded.delete(item.path);
      redrawTree(this);
      return;
    }
    const request = this.request;
    const loading = { loading: true };
    this.expanded.set(item.path, loading);
    redrawTree(this);
    try {
      const result = await this.fetchChildren(item.path);
      if (request !== this.request || this.expanded.get(item.path) !== loading) return;
      this.expanded.set(item.path, result);
      redrawTree(this);
    } catch (error) {
      if (request !== this.request || this.expanded.get(item.path) !== loading) return;
      this.expanded.delete(item.path);
      redrawTree(this);
      this.onError(error);
    }
  }
  async moreChildren(item) {
    const previous = this.expanded.get(item.path);
    this.pendingChildren ||= new Set();
    if (!previous || this.pendingChildren.has(item.path)) return;
    this.pendingChildren.add(item.path);
    const request = this.request;
    try {
      const result = await this.fetchChildren(item.path, previous.nextOffset);
      if (request !== this.request || this.expanded.get(item.path) !== previous) return;
      this.expanded.set(item.path, { ...result, items: [...previous.items, ...result.items] });
      redrawTree(this);
    } catch (error) { if (request === this.request) this.onError(error); }
    finally { this.pendingChildren.delete(item.path); }
  }
  setSelected(item, { render = true } = {}) {
    if (this.filterSnapshot && !sameItem(item, this.filterSnapshot.selected)) this.filterSnapshot.selectionChanged = true;
    this.selected = item;
    if (render) redrawTree(this);
  }
  paintSelection({ retainUntilVisible = false } = {}) {
    const path = this.selected?.path || this.selected?.name;
    const row = path && [...this.element.querySelectorAll(".tree-row")].find((candidate) =>
      candidate.dataset.path === path);
    if (retainUntilVisible && path && !row) return false;
    for (const current of this.element.querySelectorAll(".tree-row.selected")) {
      if (current !== row) current.classList.remove("selected");
    }
    if (row) row.classList.add("selected");
    return Boolean(row);
  }
  choose(item) {
    if (this.onRequestSelect) return this.onRequestSelect(item);
    this.setSelected(item, { render: false });
    if (item.selectable === false && item.hasChildren && this.isTreeView()) return this.toggle(item);
    redrawTree(this);
    if (item.selectable !== false) return this.onSelect(item);
  }
  async revealSelected({ render = true } = {}) {
    const selected = this.selected, request = this.request, root = this.items;
    if (!selected?.path || !this.isTreeView()) return false;
    const visited = new Map(), revealed = new Map();
    const current = () => request === this.request && root === this.items
      && sameItem(selected, this.selected) && this.isTreeView()
      && [...visited].every(([path, page]) => this.expanded.get(path) === page);
    let items = root;
    while (!items.some((item) => item.path === selected.path)) {
      const parent = items.find(({ path, hasChildren }) => hasChildren && path
        && (path === "/" || selected.path.startsWith(`${path}/`)));
      if (!parent || visited.has(parent.path)) break;
      let page = this.expanded.get(parent.path);
      visited.set(parent.path, page);
      if (page?.loading) break;
      if (!page) {
        try { page = await this.fetchChildren(parent.path); }
        catch (error) { if (current()) this.onError(error); break; }
        if (!current()) return false;
        revealed.set(parent.path, page);
      }
      items = page.items || [];
    }
    if (!revealed.size || !current()) return false;
    for (const [path, page] of revealed) this.expanded.set(path, page);
    if (render) redrawTree(this);
    return true;
  }
  async chooseFromOverview(item) {
    const visible = [...this.items, ...[...this.expanded.values()].flatMap((page) => page.items || [])]
      .find(candidate => candidate.name === item.name && (!item.path || candidate.path === item.path));
    if (visible) return this.choose(visible);
    else {
      await this.setMode("all");
      return this.choose(item);
    }
  }
  row(item, depth) {
    const treeView = this.isTreeView();
    const container = node("div", "tree-node");
    const selected = sameItem(item, this.selected);
    const row = node("div", `tree-row${selected ? " selected" : ""}`);
    row.dataset.depth = String(Math.min(depth, 12));
    row.dataset.path = item.path || item.name;
    row.title = [item.name, item.path, item.description].filter(Boolean).join("\n");
    const toggle = button("", (event) => {
      event.stopPropagation();
      this.toggle(item);
    }, `tree-toggle${this.expanded.has(item.path) ? " expanded" : ""}`);
    toggle.append(icon("chevron"));
    toggle.disabled = !item.hasChildren || !treeView;
    toggle.setAttribute("aria-label", this.expanded.has(item.path) ? "折叠" : "展开");
    toggle.setAttribute("aria-expanded", String(this.expanded.has(item.path)));
    const select = button("", () => this.choose(item), "tree-select");
    select.addEventListener("keydown", (event) => {
      if (!treeView) return;
      if (event.key === "ArrowRight" && item.hasChildren && !this.expanded.has(item.path)) { event.preventDefault(); this.toggle(item); }
      if (event.key === "ArrowLeft" && this.expanded.has(item.path)) { event.preventDefault(); this.toggle(item); }
    });
    if (!treeView && item.path) select.setAttribute("aria-description", item.path);
    const preset = this.iconForItem?.(item);
    const glyph = icon(preset ?? item.kind, `node-icon kind-${item.kind}`);
    if (preset) glyph.setAttribute("data-icon-preset", preset);
    select.append(glyph, node("span", "node-label", item.name));
    row.append(toggle, select);
    this.actions?.bind(row, item, treeView);
    this.onBindRow?.(row, select, item);
    container.append(row);
    const children = treeView && this.expanded.get(item.path);
    if (children?.loading) container.append(node("div", "tree-message muted", "正在加载…"));
    if (children?.items) {
      for (const child of children.items) container.append(this.row(child, depth + 1));
      if (children.nextOffset !== null && children.nextOffset !== undefined)
        container.append(button("加载更多", () => this.moreChildren(item), "button ghost tree-more"));
    }
    return container;
  }
  renderLoading() {
    this.actions?.close();
    replace(this.element, node("p", "tree-message muted", this.query ? "正在过滤…" : "正在读取目录…"));
    this.renderModes();
  }
  renderModes() {
    this.onViewChanged?.({ mode: this.mode, kind: this.kind, query: this.query });
  }
  keyboard(event) {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    const rows = [...this.element.querySelectorAll(".tree-select")];
    const index = rows.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  }
  render() {
    this.actions?.close();
    this.renderModes();
    const list = node("div", "tree-list");
    if (!this.items.length) {
      list.append(node("p", "tree-message muted", this.query ? "没有找到匹配的 cap" : "当前视图没有内容"));
      if (this.isTreeView()) list.append(button("查看全部 cap", () => this.setMode("all"), "button ghost tree-more"));
    }
    for (const item of this.items) list.append(this.row(item, 0));
    if (this.nextOffset !== null && this.nextOffset !== undefined)
      list.append(button("加载更多", () => this.more(), "button ghost tree-more"));
    replace(this.element, list);
  }
}
