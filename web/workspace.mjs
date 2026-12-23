import { action } from "./api.mjs";
import { downloadItems, originalName } from "./downloads.mjs";
import { directoryKinds, documentEntry, entryIcon, fileKind, node, replace } from "./dom.mjs";
import { HtmlPreview, sourceControls } from "./html-preview.mjs";
import { isHtmlPage } from "./capsule-kinds.mjs";
import { TextEditor } from "./editor.mjs";
import { emptyView, filesView, fileView, historyView, mediaView } from "./views.mjs";
import { OfficeView } from "./office.mjs";
import { isOfficeFile } from "./office-state.mjs";
import { overviewView } from "./overview.mjs";
import { loadWorkspaceText } from "./workspace-text.mjs";
import { NativeNavigator } from "./native-navigation.mjs";
import { DocumentHeader } from "./document-header.mjs";
import { SkillView } from "./skill.mjs";
import { ActivitySession } from "./activity.mjs";
import { canCreate, canEdit, currentIdentity } from "./permissions.mjs";
import { branchUpdate } from "./mount-paths.mjs";

export class Workspace {
  constructor({ inspector, onError, onChanged, onCreate, onCopy, onRename, onCopyPath, onMergeDownload, onRun, onUpload, onRevert }) {
    Object.assign(this, { inspector, onError, onChanged, onCreate, onCopy, onRename, onCopyPath, onMergeDownload, onRun, onUpload, onRevert });
    this.content = document.getElementById("content");
    this.header = new DocumentHeader(document.getElementById("document-header"), { onError });
    this.activity = new ActivitySession({ onChange: (state) => this.header.activity.update(state) });
    this.selection = 0;
    this.navigationRequest = 0;
    this.viewRequest = 0;
    this.textReading = null;
    this.databaseDrafts = new Map();
    this.navigation = new NativeNavigator({
      onOpenEntry: (entry) => this.openFile(entry),
      onOpenTable: (table) => this.showDatabase(table),
      onError,
    });
    this.editor = new TextEditor({
      onSaved: (cap, options) => {
        this.saved(cap, options);
        if (this.cap?.name === cap.name && this.mode === "content" && options.currentEntry === this.entry &&
            isHtmlPage(cap.kind, this.entry) && !this.hasDirty()) void this.openFile(this.entry);
      },
      onError,
      onDirty: () => this.chrome(),
      onOpenEntry: (entry) => this.openFile(entry),
    });
    emptyView(this.content, onCreate);
  }
  async home(onOpen) {
    if (this.cap) return;
    const selected = this.selection;
    await overviewView(this.content, onOpen, this.onCreate, () => selected === this.selection && !this.cap);
  }
  hasDirty() { return Boolean(this.cap && (this.editor.hasDirty(this.cap.name, this.entry) || this.database?.hasDirty() || this.office?.hasDirty() || this.skillView?.hasDirty())); }
  cancelTextRead() {
    this.textReading?.controller.abort();
    this.textReading = null;
  }
  draftState(name) {
    const drafts = [...this.editor.drafts, ...this.databaseDrafts].filter(([key]) => key.startsWith(`${name}\0`)).map(([, draft]) => draft);
    const description = this.inspector.drafts.get(name);
    if (description) drafts.push(description);
    const office = this.cap?.name === name ? this.office : null;
    return {
      ...(office?.editingRequested && !office.readOnly ? { officeEditing: true } : {}),
      dirty: drafts.some((draft) => draft.dirty) || Boolean(office?.hasDirty() || this.cap?.name === name && this.skillView?.hasDirty()),
      saving: drafts.some((draft) => draft.saving) || Boolean(office?.state.saving || office?.collecting),
    };
  }
  async finishOfficeForRename(name) {
    const state = this.draftState(name);
    if (!state.officeEditing) return;
    if (state.dirty || state.saving || this.office.entering || !this.office.ready)
      throw new Error("请等待 Office 打开并保存完成后，再重命名。");
    if (!await this.reopenOffice()) throw new Error("结束 Office 编辑未完成，请核对编辑状态后重试。");
  }
  async renamed(previousName, update) {
    const state = this.draftState(previousName);
    if (state.dirty || state.saving) throw new Error("改名期间检测到本地修改，已保留原草稿，请先另存。");
    const selected = this.item;
    const next = update(selected);
    this.removed(previousName);
    if (selected?.name === previousName) await this.select(next);
    else if (next !== selected) {
      this.item = next;
      if (this.cap) this.chrome();
    }
  }
  unlinked(item, to) {
    const selected = branchUpdate(item.path, to)(this.item);
    this.mountContext(this.item, selected);
  }
  mountContext(previous, selected) {
    if (!this.item || previous.name !== this.item.name || previous.path !== this.item.path || selected === this.item) return;
    selected = { ...this.item, path: selected.path, hasChildren: selected.hasChildren };
    this.item = selected;
    if (this.cap) this.chrome();
    else this.header.update({ name: selected.name, kind: selected.kind, path: selected.path || selected.name, controls: { state: "loading", statusText: "读取中" }, contextKey: `loading-${this.selection}` });
  }
  removed(name) {
    if (this.cap?.name === name) this.editor?.close?.();
    for (const drafts of [this.editor.drafts, this.databaseDrafts])
      for (const key of drafts.keys()) if (key.startsWith(`${name}\0`)) drafts.delete(key);
    this.inspector.drafts.delete(name);
    if (this.inspector.selected?.name === name) this.inspector.selected = null;
    if (this.editor.current?.cap?.name === name) this.editor.current = null;
    if (this.inspector.current?.name === name) {
      this.inspector.current = null;
      this.inspector.draft = null;
      this.inspector.hide();
    }
    if (this.cap?.name !== name && this.item?.name !== name) return;
    this.selection++;
    this.viewRequest++;
    this.cancelTextRead();
    this.office?.destroy();
    this.office = null;
    this.reader?.destroy(); this.reader = null;
    this.htmlView?.destroy(); this.htmlView = null;
    this.database?.destroy?.();
    this.database = null;
    this.skillView?.destroy();
    this.skillView = null;
    this.cap = null;
    this.item = null;
    this.entry = undefined;
    this.detailsMode = false;
    this.displayedCommit = undefined;
    this.navigation.hide();
    this.activity?.clear();
    this.header.update(null);
    emptyView(this.content, this.onCreate);
  }
  async leaveOffice(isCurrent = () => true) {
    const office = this.office;
    if (office && !await office.prepareLeave()) return false;
    if (!isCurrent()) return false;
    if (this.office === office) { office?.destroy(); this.office = null; }
    return true;
  }
  async prepareNavigation(reason) {
    const request = this.navigationRequest = (this.navigationRequest ?? 0) + 1;
    const selection = this.selection;
    const name = this.cap?.name;
    const isCurrent = () => request === this.navigationRequest && selection === this.selection && name === this.cap?.name;
    try {
      if (this.skillView && !await this.skillView.prepareLeave(reason)) return null;
      if (!isCurrent()) return null;
      if (!await this.leaveOffice(isCurrent) || !isCurrent()) return null;
      return { request, isCurrent };
    } catch (error) {
      if (isCurrent()) this.onError?.(error);
      return null;
    }
  }
  async changeView(operation) {
    if (!this.cap) return false;
    const navigation = await this.prepareNavigation("source");
    if (!navigation) return false;
    try {
      await operation(navigation.isCurrent);
      return navigation.isCurrent();
    } catch (error) {
      if (navigation.isCurrent()) this.onError?.(error);
      return false;
    }
  }
  async select(item) {
    const navigation = await this.prepareNavigation("switch");
    if (!navigation) return false;
    this.editor?.close?.();
    const selected = ++this.selection;
    this.cancelTextRead();
    this.reader?.destroy(); this.reader = null;
    this.htmlView?.destroy(); this.htmlView = null;
    this.skillView?.destroy(); this.skillView = null;
    this.item = item;
    this.database?.destroy?.();
    this.database = null;
    this.cap = null;
    this.entry = undefined;
    this.detailsMode = false;
    this.activity?.clear();
    this.editingContent = false;
    this.header.update({ name: item.name, kind: item.kind, path: item.path, controls: { state: "loading", statusText: "读取中" }, contextKey: `loading-${selected}` });
    this.navigation.hide();
    replace(this.content, node("p", "loading", "正在读取 cap…"));
    try {
      const cap = await action("stat", { name: item.name });
      if (selected !== this.selection || navigation.request !== this.navigationRequest) return;
      this.cap = cap;
      this.databaseTable = undefined;
      this.inspector.show(cap);
      this.inspector.context({ label: "当前 cap", values: [cap.name] });
      this.entry = documentEntry(cap.kind);
      this.mode = ({ code: "skill", database: "database", html: "html", markdown: "content" })[cap.kind]
        || (directoryKinds.has(cap.kind) ? "files" : "content");
      if (this.mode !== "skill") this.navigation.show(cap);
      this.chrome();
      await this.load();
    } catch (error) {
      if (selected === this.selection && navigation.request === this.navigationRequest) {
        replace(this.content, node("p", "error-message file-empty", error.message));
        this.header.update({ name: item.name, kind: item.kind, path: this.item?.path || item.name, controls: { state: "error", statusText: "读取失败", detail: error.message }, contextKey: `failed-${selected}` });
        this.onError(error);
      }
    }
  }
  chrome() {
    if (!this.cap) return;
    const cap = this.cap;
    const entry = this.entry;
    const selection = this.selection;
    const mode = this.mode;
    const current = () => selection === this.selection && this.cap?.name === cap.name && this.entry === entry && this.mode === mode;
    const inContext = (callback) => () => { if (current()) return callback(); };
    let controls = null;
    if (this.mode === "skill") controls = this.skillView?.controlsInfo() || { state: "loading", statusText: "读取本机状态" };
    else if (this.mode === "html") controls = this.htmlView?.controlsInfo();
    else if (this.mode === "content") {
      controls = this.office?.controlsInfo() || this.reader?.controlsInfo() || this.editor.controls(cap.name, entry);
      if (isHtmlPage(cap.kind, entry)) controls = sourceControls(controls, inContext(() => this.openFile(entry)));
    }
    if (!controls && this.database?.hasDirty()) controls = { state: "dirty", statusText: "表格有未保存修改" };
    this.updateActivity();
    const items = [];
    if (directoryKinds.has(cap.kind)) items.push({ label: "文件概览", icon: "files", action: inContext(() => this.showFiles()) });
    const main = documentEntry(cap.kind);
    if (main) items.push({ label: cap.kind === "html" ? "打开首页" : "打开正文", icon: cap.kind === "html" ? "html" : "text", action: inContext(() => this.openFile(main)) });
    if (cap.kind === "database") items.push({ label: "浏览数据表", icon: "database", action: inContext(() => this.showDatabase()) });
    if (cap.kind === "code" && this.mode !== "skill") items.push(
      { label: "Skill 交互入口", icon: "code", action: inContext(() => this.showSkill()) },
      { label: "运行 Skill CLI", icon: "play", action: inContext(() => this.onRun(cap, this.hasDirty())) },
    );
    items.push(
      { label: "重命名 cap…", disabled: !canEdit(cap), action: inContext(() => this.onRename?.({ ...cap, path: this.item?.path })) },
      { label: "复制为新 cap…", disabled: !canCreate(), action: inContext(() => this.onCopy?.({ ...cap, path: this.item?.path })) },
      { label: main ? "上传附件" : "上传原件", icon: "upload", disabled: !canEdit(cap) || Boolean(this.office?.hasDirty()), action: inContext(() => this.onUpload(cap, entry)) },
      { label: "版本历史与回撤", icon: "history", disabled: Boolean(this.office?.state.saving), action: inContext(() => this.showHistory()) },
      { label: mode === "html" ? "重新载入页面" : "检查更新", icon: "refresh", action: inContext(() => this.refresh(true)) },
    );
    const item = { ...cap, path: this.item?.path, hasChildren: this.item?.hasChildren };
    items.push(...downloadItems(item, entry, inContext(() => this.onMergeDownload(item))));
    this.header.update({
      cap, controls, items, activity: this.activity?.state,
      name: cap.kind === "html" && (!entry || entry === main) ? cap.name : originalName(cap, entry),
      kind: entry ? entryIcon(cap.kind, entry) : cap.kind,
      path: [this.item?.path || cap.name, entry].filter(Boolean).join(" / "),
      contextKey: `${cap.name}\0${entry || ""}\0${this.mode}\0${this.detailsMode ? "details" : ""}`,
    });
  }
  updateActivity() {
    if (!this.activity || !this.cap) return;
    if (!canEdit(this.cap)) { this.activity.setTarget({ name: this.cap.name }); return; }
    let scope;
    let entry;
    let dirty = false;
    if (this.mode === "content" && this.office?.lease?.proof) { scope = "office"; entry = this.entry; dirty = this.office.hasDirty(); }
    else if (this.mode === "content" && this.editor?.lease?.proof && this.editingContent?.name === this.cap.name &&
        this.editingContent.entry === this.entry && this.editingContent.details === this.detailsMode) {
      scope = this.detailsMode ? "details" : "content";
      entry = scope === "content" ? this.entry : undefined;
      dirty = this.editor.hasDirty(this.cap.name, this.entry);
    } else if (this.mode === "database" && this.database?.lease?.proof) { scope = "database"; dirty = this.database.hasDirty(); }
    this.activity.setTarget({ name: this.cap.name, scope, entry, dirty });
  }
  permissionsChanged() {
    if (!this.cap) return;
    this.editor?.updatePermissions?.(this.cap);
    this.reader?.updatePermissions(this.cap);
    if (currentIdentity() === null) this.htmlView?.deny();
    else this.htmlView?.refresh(this.cap);
    this.database?.controls();
    this.office?.controls();
    this.skillView?.notifyControls();
    this.chrome();
  }
  syncNativeNavigation(cap) {
    if (cap.kind === "code" && this.mode !== "files" && this.mode !== "content") this.navigation?.hide?.();
    else this.navigation?.update?.(cap);
  }
  async load({ background = false } = {}) {
    if (!this.cap) return;
    const pending = this.textReading;
    if (background && pending && pending.selection === this.selection && pending.request === this.viewRequest
      && pending.commit === this.cap.commit && pending.entry === this.entry && pending.details === this.detailsMode && this.mode === "content") return;
    if (background && this.reader?.cap.commit === this.cap.commit) { this.reader.updatePermissions(this.cap); this.chrome(); return; }
    if (this.mode === "skill" && this.skillView && background) { this.skillView.refresh(this.cap); return; }
    if (!background) this.editor?.close?.();
    const selected = this.selection;
    const request = ++this.viewRequest;
    const cap = this.cap;
    const entry = this.entry;
    const isCurrent = () => selected === this.selection && request === this.viewRequest;
    if (this.office) {
      if (background) { this.office.refresh(cap); return; }
      if (!await this.leaveOffice() || !isCurrent()) return;
    }
    if (cap.kind === "code") {
      this.syncNativeNavigation(cap);
      if (!background && entry && this.mode === "content") this.navigation?.selectEntry(entry);
    }
    this.cancelTextRead();
    this.htmlView?.destroy(); this.htmlView = null;
    this.skillView?.destroy();
    this.skillView = null;
    this.database?.destroy?.();
    this.database = null;
    this.reader?.destroy(); this.reader = null;
    if (!background) this.editingContent = false;
    this.updateActivity();
    if (this.mode === "html") {
      const draft = this.editor.drafts.get(this.editor.key(cap.name, entry));
      this.htmlView = new HtmlPreview(this.content, cap, entry, {
        draft, onError: this.onError,
        onChange: () => { if (isCurrent()) this.chrome(); },
        onSource: edit => { if (isCurrent()) return this.openFile(entry, { source: true, edit }); },
        onReload: () => { if (isCurrent()) return this.refresh(true); },
      });
      this.displayedCommit = draft?.dirty ? draft.baseCommit : cap.commit;
      const opening = this.htmlView.open();
      this.chrome();
      await opening;
      return;
    }
    if (this.mode === "skill") {
      this.skillView = new SkillView(this.content, cap, {
        isCurrent, onError: this.onError,
        onRun: (current) => this.onRun(current, this.hasDirty()),
        onOpenEntry: (value) => this.openFile(value), onSaved: (saved) => this.saved(saved),
        onControlsChanged: () => { if (isCurrent()) this.chrome(); },
        onSidebarChanged: (sidebar, toolbar) => this.header.place(sidebar, this.content, toolbar),
        onCopyPath: this.onCopyPath,
        onInspect: (item) => this.header.showInformation(item.name, [item.path, item.description].filter(Boolean)),
      });
      this.displayedCommit = cap.commit;
      this.chrome();
      return;
    }
    if (this.mode === "history") {
      await historyView(this.content, cap, isCurrent, (target) => this.onRevert(this.cap, target, this.hasDirty()), this.onError);
      return;
    }
    if (this.mode === "database") {
      const { DatabaseView } = await import("./database.mjs");
      if (!isCurrent()) return;
      this.database = new DatabaseView(this.content, cap, {
        isCurrent,
        onError: this.onError,
        table: this.databaseTable,
        drafts: this.databaseDrafts,
        onDirty: () => this.chrome(),
        onTableSelected: (table) => { this.databaseTable = table; this.navigation?.selectTable(table); },
        onSaved: (saved) => this.saved(saved),
      });
      if (isCurrent()) this.displayedCommit = cap.commit;
      return;
    }
    if (this.mode === "files") {
      if (!background) replace(this.content, node("p", "loading", "正在读取文件…"));
      try {
        const page = await action("entries", { name: cap.name, limit: 100 });
        if (!isCurrent()) return;
        this.filePage = page;
        this.renderFiles(isCurrent);
        this.displayedCommit = cap.commit;
      } catch (error) { if (isCurrent()) this.showError(error); }
      return;
    }
    const kind = fileKind(entry || cap.name, entry ? "file" : cap.kind);
    if (["image", "audio", "video"].includes(kind)) {
      mediaView(this.content, cap, entry, (context) => { if (isCurrent()) this.inspector.context(context); });
      this.displayedCommit = cap.commit;
      return;
    }
    if (isOfficeFile(entry || cap.name)) {
      this.office = new OfficeView(this.content, cap, entry, {
        isCurrent,
        onError: this.onError,
        onSaved: (saved) => this.saved(saved),
        onDirty: () => this.chrome(),
        onReload: () => this.reopenOffice(),
      });
      if (isCurrent()) { this.displayedCommit = cap.commit; this.chrome(); }
      return;
    }
    if (["file", "word", "excel"].includes(kind)) {
      fileView(this.content, cap, entry);
      this.displayedCommit = cap.commit;
      return;
    }
    if (!background) replace(this.content, node("p", "loading", "正在读取正文…"));
    const reading = { controller: new AbortController(), selection: selected, request,
      commit: cap.commit, entry, details: this.detailsMode };
    this.textReading = reading;
    try {
      await loadWorkspaceText(this, { cap, entry, isCurrent, background, signal: reading.controller.signal });
    } catch (error) {
      if (!isCurrent()) return;
      if (error.status === 400 || error.status === 413) fileView(this.content, cap, entry, error.message);
      else this.showError(error);
    } finally { if (this.textReading === reading) this.textReading = null; }
  }
  renderFiles(isCurrent) {
    filesView(this.content, this.cap, this.filePage, (entry) => this.openFile(entry), async (offset) => {
      try {
        const more = await action("entries", { name: this.cap.name, limit: 100, offset });
        if (!isCurrent()) return;
        this.filePage = { ...more, items: [...this.filePage.items, ...more.items] };
        this.renderFiles(isCurrent);
      } catch (error) { this.onError(error); }
    });
  }
  async openDetails(record) {
    if (this.cap?.name !== record.name || !canEdit(this.cap) || record.source.type !== "content") return false;
    if (isHtmlPage(record.kind, record.source.entry)) return this.openFile(record.source.entry, { source: true, edit: true });
    return this.changeView(async () => {
      this.entry = record.kind === "text" ? undefined : record.source.entry;
      this.detailsMode = true;
      this.mode = "content";
      if (this.entry && this.cap.kind !== "code") this.navigation?.selectEntry(this.entry);
      this.chrome();
      await this.load();
    });
  }
  async showSkill() {
    return this.changeView(async () => {
      this.detailsMode = false; this.entry = undefined; this.mode = "skill";
      this.chrome();
      await this.load();
    });
  }
  async openFile(entry, { source = false, edit = false } = {}) {
    return this.changeView(async (isCurrent) => {
      this.detailsMode = entry === "说明.md" && ["files", "code", "database"].includes(this.cap.kind);
      this.entry = entry;
      this.mode = !source && isHtmlPage(this.cap.kind, entry) ? "html" : "content";
      if (this.cap.kind !== "code") this.navigation?.selectEntry(entry);
      this.inspector.context({ label: "当前文件", values: [entry] });
      this.chrome();
      await this.load();
      if (edit && isCurrent() && canEdit(this.cap)) {
        if (this.reader) await this.reader.editEntire();
        else await this.editor.current?.switchMode("edit");
      }
    });
  }
  async showFiles() {
    return this.changeView(async () => {
      this.detailsMode = false; this.entry = undefined; this.mode = "files";
      this.navigation?.setMode("files");
      this.inspector.context({ label: "文件集合", values: ["从第二列目录进入文件。"] });
      this.chrome();
      await this.load();
    });
  }
  async showDatabase(table) {
    return this.changeView(async () => {
      this.detailsMode = false; this.entry = undefined; this.databaseTable = table; this.mode = "database";
      this.navigation?.setMode("tables"); this.navigation?.selectTable(table);
      this.inspector.context({ label: table ? "当前数据表" : "数据浏览", values: [table || "选择数据表浏览，或展开 SQL 自定义查询。"] });
      this.chrome();
      await this.load();
    });
  }
  async showHistory() {
    return this.changeView(async () => {
      this.mode = "history";
      this.inspector.context({ label: "版本历史", values: ["此 cap 的内容与元数据提交。回撤会通过队列生成新版本。"] });
      this.chrome();
      await this.load();
    });
  }
  async reopenOffice() {
    return this.changeView(async (isCurrent) => {
      const cap = await action("stat", { name: this.cap.name });
      if (!isCurrent()) return;
      this.cap = cap;
      this.inspector.show(cap);
      this.chrome();
      await this.load();
    });
  }
  showError(error) {
    replace(this.content, node("p", "error-message file-empty", error.message));
    this.onError(error);
  }
  saved(cap, { reload = false } = {}) {
    this.onChanged();
    if (this.cap?.name !== cap.name) return;
    const draft = this.editor.drafts.get(this.editor.key(cap.name, this.entry));
    if (draft?.dirty && draft.baseToken !== cap.token) this.editor.markRemote(cap.name, this.entry);
    this.cap = cap;
    this.editor?.updatePermissions?.(cap);
    this.inspector.show(cap);
    this.syncNativeNavigation(cap);
    this.office?.refresh(cap);
    this.htmlView?.refresh(cap);
    this.skillView?.refresh(cap);
    if (this.mode === "database") this.database?.refresh(cap);
    this.chrome();
    if (reload) this.refresh(true);
  }
  async refresh(force = false) {
    if (!this.cap || this.refreshing) return;
    const selected = this.selection;
    const name = this.cap.name;
    this.refreshing = true;
    try {
      const cap = await action("stat", { name });
      if (selected !== this.selection) return;
      const changed = cap.commit !== this.cap.commit;
      this.cap = cap;
      this.editor?.updatePermissions?.(cap);
      this.reader?.updatePermissions?.(cap);
      this.inspector.show(cap);
      this.syncNativeNavigation(cap);
      this.htmlView?.refresh(cap);
      this.chrome();
      if (this.office) { this.office.refresh(cap); return; }
      if (this.mode === "html" && this.htmlView) {
        if (currentIdentity() !== null && cap.permissions?.read !== false && (force || this.htmlView.destroyed))
          await this.load({ background: true });
        return;
      }
      if (this.mode === "skill" && this.skillView) { this.skillView.refresh(cap); return; }
      if (this.mode === "content" && this.hasDirty()) {
        if (changed) this.editor.markRemote(name, this.entry);
        return;
      }
      if (this.mode === "database" && this.database) {
        if (changed || force) this.database.refresh(cap);
        return;
      }
      if (changed || force || this.displayedCommit !== cap.commit) await this.load({ background: true });
    } catch (error) {
      if ([401, 403, 404].includes(error.status) && selected === this.selection && this.cap?.name === name) {
        this.cap = { ...this.cap, permissions: { read: false, edit: false, manage: false } };
        this.permissionsChanged();
      }
      if (force) this.onError(error);
    }
    finally { this.refreshing = false; }
  }
}
