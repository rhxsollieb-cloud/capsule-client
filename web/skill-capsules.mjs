import { copiedPath, parseSkillLocation } from "./skill-location.mjs";
import { transfers } from "./capsule-transfer.mjs";
import { button, node } from "./dom.mjs";
import { icon, isIconPreset } from "./icons.mjs";
import { ActionMenu } from "./menu.mjs";
import { isInternalItem } from "./skill-capsule-channel.mjs";
import { SkillSidebarResize } from "./skill-sidebar-resize.mjs";
import { KnowledgeTree } from "./tree.mjs";
import { redrawTree } from "./tree-refresh.mjs";
import { bindTreeRefresh, TreeFilter, treeViewItems } from "./tree-toolbar.mjs";

const sameActive = (item, previous) => item === previous || Boolean(item && previous && item.id === previous.id && item.path === previous.path && item.name === previous.name);

export class SkillCapsules {
  constructor(stage, frame, bridge, { skillName, onError, onCopyPath, onInspect, methods, views = [], notice }) {
    Object.assign(this, { stage, bridge, skillName, onError, onCopyPath, onInspect, methods });
    this.selectionRevision = 0;
    this.deliveryOptions = { allowAccept: Boolean(methods?.includes("accept")) };
    this.element = node("aside", "skill-capsules");
    this.element.id = "skill-capsules";
    this.element.setAttribute("aria-label", "Skill 内部胶囊");

    this.toolbar = node("div", "library-header skill-capsules-toolbar");
    const mark = button("", undefined, "library-mark library-menu-button");
    mark.append(icon("capsule"));
    mark.title = "内部胶囊视图";
    mark.setAttribute("aria-label", mark.title);
    const filterInput = node("input", "library-filter");
    filterInput.type = "search";
    filterInput.autocomplete = "off";
    filterInput.setAttribute("aria-controls", "skill-capsules-tree");
    const filterControl = node("div", "skill-capsules-filter");
    filterControl.append(filterInput, icon("search"));
    const create = button("", () => void this.receive(() => {
      const path = list.querySelector(".tree-row.selected")?.dataset.path || "/";
      return bridge.request("create", { target: { path } });
    }), "icon-button");
    create.append(icon("plus"));
    create.title = "新建内部胶囊";
    create.setAttribute("aria-label", create.title);
    create.disabled = !this.supports("create");
    this.toolbar.append(mark, filterControl, create);

    const list = node("div", "tree-scroll");
    list.id = "skill-capsules-tree";
    list.setAttribute("aria-label", "内部胶囊节点");
    this.tree = new KnowledgeTree(list, {
      request: (method, params) => bridge.request(method, { ...params, offset: params.offset ?? 0 }),
      onRequestSelect: (item) => this.choose(item),
      onError: (error) => this.report(error),
      onViewChanged: ({ kind, mode }) => filter.update(views.find((view) => view.kind === kind)?.label
        || (mode === "all" ? "全部内部胶囊" : "内部胶囊")),
      iconForItem: ({ kind, icon: preset }) => isIconPreset(preset)
        ? preset : views.find((view) => view.kind === kind)?.icon,
      nodeActions: { label: "内部胶囊操作", commands: (item) => this.commands(item) },
      onBindRow: (row, select, item) => this.bindRow(row, select, item),
    });
    const filter = new TreeFilter(filterInput, this.tree, async (text) => {
      const { name, key } = parseSkillLocation(text);
      if (name !== skillName) throw new Error("跨 Skill 定位请使用外层知识库搜索框");
      await this.locate(key);
    });
    const focusFilter = () => filter.focus();
    this.menu = new ActionMenu(mark, { label: "内部胶囊视图", onError: (error) => this.report(error), getItems: () => [
      ...treeViewItems(this.tree, "全部内部胶囊", views),
      { separator: true },
      { label: "过滤当前列表", icon: "search", shortcut: "⌘ / Ctrl K", action: focusFilter },
    ] });
    this.element.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      focusFilter();
    });
    const refresh = button("", null, "icon-button library-refresh");
    refresh.append(icon("refresh"));
    refresh.title = "刷新内部胶囊";
    refresh.setAttribute("aria-label", refresh.title);
    refresh.setAttribute("aria-controls", list.id);
    bindTreeRefresh(refresh, this.tree, (error) => this.report(error));

    this.element.append(this.toolbar);
    if (notice) this.element.append(notice);
    this.element.append(list, refresh);
    this.bindDrop(this.element, { path: "/" });
    frame.before(this.element);
    stage.classList.add("has-skill-capsules");
    this.resizer = node("div", "skill-sidebar-resizer");
    this.resizer.setAttribute("aria-label", "调整内部胶囊宽度");
    this.resizer.title = "拖动或按左右方向键调整内部胶囊宽度";
    frame.before(this.resizer);
    this.resize = new SkillSidebarResize({ stage, sidebar: this.element, handle: this.resizer });
    this.bindFrameDrop(frame);
    void this.tree.refresh().then(() => { if (!this.closed) return this.tree.revealSelected(); });
  }

  async locate(key) {
    if (!this.methods?.includes("locate")) throw new Error("请更新并重开 Skill 后定位");
    if (this.opening || this.locating) throw new Error("正在打开内部资源，请稍候");
    this.locating = true;
    const revision = ++this.selectionRevision;
    try {
      const { item } = await this.bridge.request("locate", { key });
      if (this.closed || this.selectionRevision !== revision) return;
      if (!isInternalItem(item)) throw new Error("无法确认内部位置");
      await this.tree.setFilter("");
      if (!this.tree.isTreeView()) await this.tree.setMode("tree");
      if (this.closed || this.selectionRevision !== revision) return;
      this.folderSelected = item.selectable === false;
      this.selectItem(item);
      await this.tree.revealSelected();
      this.tree.element.querySelector(".tree-row.selected")?.scrollIntoView({ block: "nearest" });
    } finally { this.locating = false; }
  }

  async choose(item) {
    this.selectionRevision++;
    this.pendingOpen = null;
    this.folderSelected = item.selectable === false;
    if (this.folderSelected) {
      const expand = item.hasChildren && this.tree.isTreeView();
      this.selectItem(item);
      if (expand) await this.tree.toggle(item);
      return;
    }

    this.pendingOpen = item;
    if (this.opening) return;
    this.opening = true;
    try {
      while (!this.closed && this.pendingOpen) {
        const next = this.pendingOpen;
        this.pendingOpen = null;
        try {
          const opened = await this.bridge.request("open", next);
          if (!this.closed && !this.folderSelected) {
            this.selectionRevision++;
            this.selectItem(isInternalItem(opened?.item) ? opened.item : next);
          }
        } catch (error) { if (!this.pendingOpen && !this.folderSelected) this.report(error); }
      }
    } finally { this.opening = false; }
  }

  setActive(item) {
    const previous = this.activeItem;
    if (sameActive(item, previous)) return;
    this.activeItem = item;
    if (this.opening || this.locating || (!item && this.tree.selected?.id !== previous?.id)) return;
    this.selectionRevision++;
    this.folderSelected = false;
    const visible = this.selectItem(item, true);
    if (item && !visible) this.refresh();
  }

  selectItem(item, retainUntilVisible = false) {
    this.tree.setSelected(item, { render: false });
    return this.tree.paintSelection({ retainUntilVisible });
  }

  supports(method) { return !this.methods || this.methods.includes(method); }

  report(error) { if (!this.closed) this.onError(error); }

  refresh() {
    if (this.closed) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refreshView(), 80);
  }

  async refreshView() {
    if (this.closed) return;
    if (this.refreshing) {
      this.refreshAgain = true;
      return;
    }
    this.refreshing = true;
    const request = this.tree.request;
    try {
      const changed = await this.tree.refreshBackground({ render: false });
      if (this.closed || this.tree.request !== request) return;
      const expanded = await this.tree.revealSelected({ render: false });
      if (this.closed || this.tree.request !== request) return;
      if (changed || expanded) redrawTree(this.tree);
      else this.tree.paintSelection();
    } finally {
      this.refreshing = false;
      if (this.refreshAgain) {
        this.refreshAgain = false;
        this.refresh();
      }
    }
  }

  bindRow(row, select, item) {
    const exportable = this.supports("export") && item.exportable !== false;
    if (item.draggable !== false && (this.supports("move") || this.supports("place") || exportable)) {
      select.draggable = true;
      const source = exportable ? item : { ...item, exportable: false };
      select.addEventListener("dragstart", (event) => transfers.beginInternal(event, this.bridge, source));
      select.addEventListener("dragend", () => this.highlight(null));
    }
    if (item.path) this.bindDrop(row, { path: item.path, name: item.name });
  }

  commands(item) {
    const properties = this.onInspect && (() => this.onInspect(item));
    const copyPath = item.path && this.onCopyPath && (() => {
      try { return this.onCopyPath(copiedPath(this.skillName, item)); }
      catch (error) { this.report(error); }
    });
    const actions = this.methods?.includes("action") && Array.isArray(item.actions)
      ? item.actions.filter((entry) => typeof entry?.id === "string" && entry.id && typeof entry.label === "string" && entry.label)
      : [];
    return { properties, copyPath, copyInList: Boolean(item.locationKey), menu: [
      properties && { label: "属性", icon: "info", action: properties },
      copyPath && { label: "复制路径", icon: "copy", action: copyPath },
      ...actions.map(({ id, label }) => ({ label, action: () => this.receive(() => this.bridge.request("action", { item, actionId: id })) })),
    ].filter(Boolean) };
  }

  highlight(element) {
    if (this.dropElement === element) return;
    this.dropElement?.classList.remove("skill-capsule-drop-target");
    this.dropElement = element;
    this.dropElement?.classList.add("skill-capsule-drop-target");
  }

  bindDrop(element, target) {
    const allowImport = this.supports("import"), allowMove = this.supports("move");
    if (!allowImport && !allowMove) return;
    const recognized = (event) => transfers.canDropInside(event, { allowImport, allowMove, bridge: this.bridge });
    const allowed = (event, imports = allowImport) => transfers.canDropInside(event, { allowImport: imports, allowMove, bridge: this.bridge, target });
    element.addEventListener("dragover", (event) => {
      if (!recognized(event)) return;
      event.stopPropagation();
      if (!allowed(event)) {
        event.dataTransfer.dropEffect = "none";
        this.highlight(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = allowed(event, false) ? "move" : "copy";
      this.highlight(element);
    });
    element.addEventListener("dragleave", (event) => {
      if (this.dropElement === element && !element.contains(event.relatedTarget)) this.highlight(null);
    });
    element.addEventListener("drop", (event) => {
      if (!recognized(event)) return;
      event.stopPropagation();
      this.highlight(null);
      if (!allowed(event)) { event.preventDefault(); return; }
      void this.receive(() => transfers.dropInside(event, this.bridge, target, this.deliveryOptions));
    });
  }

  bindFrameDrop(frame) {
    const allowImport = Boolean(this.methods?.includes("drop-target") && this.methods.includes("import"));
    const allowPlace = Boolean(this.methods?.includes("place"));
    if (!allowImport && !allowPlace) return;

    const overlay = node("div", "skill-frame-drop");
    overlay.setAttribute("aria-hidden", "true");
    const allowed = (event) => !this.closed && transfers.canDropOnFrame(this.bridge, { allowImport, allowPlace }, event);
    const syncVisibility = () => { overlay.hidden = !allowed(); };
    overlay.addEventListener("dragover", (event) => {
      if (!allowed(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
    });
    overlay.addEventListener("drop", (event) => {
      if (!allowed(event)) return;
      overlay.hidden = true;
      const { left, top } = frame.getBoundingClientRect();
      const point = { x: event.clientX - left, y: event.clientY - top };
      void this.receive(() => transfers.dropOnFrame(event, this.bridge, point, this.deliveryOptions));
    });
    this.frameDrop = overlay;
    this.releaseFrameDrag = transfers.watchDrag(syncVisibility);
    syncVisibility();
    this.stage.append(overlay);
  }

  dropFromFrame(ticket, target) {
    if (this.supports("import")) return this.receive(() => transfers.dropFromFrame(ticket, this.bridge, target, this.deliveryOptions));
  }

  async receive(drop) {
    const revision = this.selectionRevision;
    try {
      const result = await drop();
      if (this.closed) return;
      if (revision === this.selectionRevision) {
        const selected = this.tree.selected;
        let item;
        if (isInternalItem(result?.item)) item = result.item;
        else if (selected?.id && selected.id === result?.id && typeof result.path === "string" && result.path.startsWith("/"))
          item = { ...selected, path: result.path };
        if (item) {
          this.selectionRevision++;
          this.selectItem(item, true);
        }
      }
      this.refresh();
    }
    catch (error) { this.report(error); }
  }

  destroy() {
    this.closed = true;
    clearTimeout(this.refreshTimer);
    this.highlight(null);
    this.releaseFrameDrag?.();
    this.frameDrop?.remove();
    this.menu.destroy();
    this.tree.destroy();
    this.resize.destroy();
    this.resizer.remove();
    this.element.remove();
    this.stage.classList.remove("has-skill-capsules");
  }
}
