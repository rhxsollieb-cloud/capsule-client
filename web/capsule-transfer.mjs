import { runTransfer, transferHooks } from "./transfer-hooks.mjs";
import { action, contentUrl } from "./api.mjs";
import { currentIdentity, canCreate, canEdit } from "./permissions.mjs";
import { defaultOriginals, directoryKinds, documentEntry, kindLabels } from "./capsule-kinds.mjs";

const externalType = "application/x-capsule-external";
const internalType = "application/x-capsule-internal";
const internalNodeType = "application/x-capsule-internal-node";
const hasType = (event, type) => Array.from(event.dataTransfer?.types || []).includes(type);

function validMove(item, target) {
  const path = item?.path, parent = target?.path;
  if (typeof path !== "string" || typeof parent !== "string") return true;
  return parent !== path && !parent.startsWith(path + "/") && parent !== (path.slice(0, path.lastIndexOf("/")) || "/");
}

async function originalResponse(url, commit, method) {
  const response = await fetch(url, { cache: "no-store", ...(method ? { method } : {}) });
  if (!response.ok || response.headers.get("x-capsule-commit") !== commit) {
    await response.body?.cancel();
    throw new Error("读取来源原件失败或版本已变化，请重新拖拽");
  }
  return response;
}

export class CapsuleTransfers {
  constructor({ hooks = [] } = {}) { this.dragListeners = new Set(); this.hooks = hooks; }

  watchDrag(listener) {
    this.dragListeners.add(listener);
    return () => this.dragListeners.delete(listener);
  }

  activeDrag() { return this.drag && !this.drag.ended && this.drag.until >= Date.now() ? this.drag : null; }

  dragChanged() {
    if (!this.activeDrag()) this.highlightOuter(null);
    for (const listener of this.dragListeners) listener();
  }

  clearDrag() {
    clearTimeout(this.dragTimer);
    this.drag = null;
    this.dragChanged();
  }

  begin(event, type, descriptor) {
    const data = event.dataTransfer;
    if (!data) return;
    this.highlightOuter(null);
    const ticket = crypto.randomUUID();
    this.drag = { ...descriptor, ticket, type, identity: currentIdentity(), until: Date.now() + 120000 };
    clearTimeout(this.dragTimer);
    this.dragTimer = setTimeout(() => this.clearDrag(), 120000);
    this.dragTimer.unref?.();
    data.effectAllowed = type === internalType ? "copyMove" : "copy";
    data.setData(type, ticket);
    if (type === internalType) {
      const { id, name, path, kind } = descriptor.item;
      data.setData(internalNodeType, JSON.stringify({ id, name, path, kind }));
    }
    this.dragChanged();
    // A frame reports its drop as a message that can arrive after dragend.
    event.currentTarget?.addEventListener("dragend", () => {
      if (this.drag?.ticket === ticket) {
        this.drag.ended = true;
        this.dragChanged();
      }
      setTimeout(() => { if (this.drag?.ticket === ticket) this.clearDrag(); }, 2000);
    }, { once: true });
  }

  beginInternal(event, bridge, item) { this.begin(event, internalType, { bridge, item }); }

  bindExternalRow(row, select, item) {
    select.draggable = true;
    select.addEventListener("dragstart", (event) => this.begin(event, externalType, { item }));
    this.bindOuterTarget(row, item.path || null, item);
  }

  bindOuter(element, { onExport, onError }) {
    this.onExport = onExport;
    this.onError = onError;
    this.bindOuterTarget(element, "/");
  }

  canDropInside(event, { allowImport = true, allowMove = true, bridge, target } = {}) {
    const drag = this.activeDrag();
    if (!drag || !hasType(event, drag.type)) return false;
    return drag.type === externalType ? allowImport : allowMove && (!bridge || drag.bridge === bridge) && validMove(drag.item, target);
  }

  canDropOnFrame(bridge, { allowImport, allowPlace }, event) {
    const drag = this.activeDrag();
    if (!drag || event && !hasType(event, drag.type)) return false;
    return drag.type === externalType ? allowImport : allowPlace && drag.bridge === bridge;
  }

  async dropOnFrame(event, bridge, point, options) {
    event.preventDefault();
    event.stopPropagation();
    const ticket = event.dataTransfer.getData(externalType);
    if (ticket) {
      const drag = this.consume(ticket, externalType);
      const target = await bridge.request("drop-target", { point });
      if (!target) return;
      return this.deliver(drag, bridge, target, options);
    }
    const drag = this.consume(event.dataTransfer.getData(internalType), internalType);
    if (drag.bridge !== bridge) throw new Error("请将胶囊拖入同一个 Skill 的页面");
    return bridge.request("place", { item: drag.item, point });
  }

  highlightOuter(element) {
    if (this.outerDropElement === element) return;
    this.outerDropElement?.classList?.remove("skill-capsule-drop-target");
    this.outerDropElement = element;
    this.outerDropElement?.classList?.add("skill-capsule-drop-target");
  }

  bindOuterTarget(element, parentPath, item) {
    const recognized = (event) => this.activeDrag()?.type === internalType && hasType(event, internalType);
    const allowed = () => canCreate() && this.drag.item.exportable !== false && (!parentPath || !item || canEdit(item));
    element.addEventListener("dragover", (event) => {
      if (!recognized(event)) return;
      event.stopPropagation();
      if (!allowed()) {
        event.dataTransfer.dropEffect = "none";
        this.highlightOuter(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      this.highlightOuter(element);
    });
    element.addEventListener("dragleave", (event) => {
      if (this.outerDropElement === element && !element.contains?.(event.relatedTarget)) this.highlightOuter(null);
    });
    element.addEventListener("drop", (event) => {
      if (!recognized(event)) return;
      event.preventDefault();
      event.stopPropagation();
      this.highlightOuter(null);
      if (!allowed()) return;
      const ticket = event.dataTransfer.getData(internalType);
      void this.prepareExport(ticket, parentPath).catch(this.onError);
    });
  }

  consume(ticket, type) {
    const drag = this.drag;
    if (!ticket || drag?.ticket !== ticket || drag.type !== type || drag.until < Date.now())
      throw new Error("拖拽已失效，请重新拖入胶囊");
    this.clearDrag();
    this.checkIdentity(drag);
    return drag;
  }

  checkIdentity(drag) {
    const before = drag.identity;
    const now = currentIdentity();
    if (now === null || before?.principal?.id !== now?.principal?.id)
      throw new Error("知识库会话已变化，请重新拖入胶囊");
  }

  async dropInside(event, bridge, target, options) {
    if (!this.canDropInside(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const external = event.dataTransfer.getData(externalType);
    if (external) return this.dropFromFrame(external, bridge, target, options);
    const drag = this.consume(event.dataTransfer.getData(internalType), internalType);
    if (drag.bridge !== bridge) throw new Error("请将胶囊拖入同一个 Skill 的内部位置");
    if (!validMove(drag.item, target)) throw new Error("请选择另一个有效的父位置");
    return bridge.request("move", { item: drag.item, target });
  }

  async dropFromFrame(ticket, bridge, target, options) {
    return this.deliver(this.consume(ticket, externalType), bridge, target, options);
  }

  async deliver(drag, bridge, target, { allowAccept = false } = {}) {
    this.checkIdentity(drag);
    const record = await action("stat", { name: drag.item.name });
    this.checkIdentity(drag);
    if (record.name !== drag.item.name || record.kind !== drag.item.kind || record.permissions?.read === false
        || typeof drag.item.commit === "string" && drag.item.commit !== record.commit)
      throw new Error("来源胶囊已变化，请重新选择");
    const { name, kind, description, commit, token } = record;
    const source = { name, kind, description, commit };
    const entry = Object.hasOwn(defaultOriginals, kind) ? defaultOriginals[kind] : undefined;
    const filename = !directoryKinds.has(kind) || entry ? entry || name : undefined;
    const url = filename ? contentUrl(name, entry, false, { token }) : undefined;
    if (allowAccept) {
      const metadata = { ...source };
      if (filename) {
        const head = await originalResponse(url, commit, "HEAD");
        const type = head.headers.get("content-type"), length = head.headers.get("content-length");
        metadata.filename = filename;
        if (type) metadata.mime = type;
        if (length !== null && /^\d+$/u.test(length) && Number.isSafeInteger(Number(length))) metadata.size = Number(length);
        await head.body?.cancel();
      }
      this.checkIdentity(drag);
      const acceptance = await bridge.request("accept", { source: metadata, target });
      if (acceptance !== true && acceptance?.accepted !== true)
        throw new Error(typeof acceptance?.reason === "string" && acceptance.reason ? acceptance.reason : "当前 Skill 无法接收此来源");
      this.checkIdentity(drag);
    }
    let file = null;
    if (filename) {
      const response = await originalResponse(url, commit);
      const blob = await response.blob();
      file = new File([blob], filename, { type: blob.type });
    }
    this.checkIdentity(drag);
    const hooks = [...transferHooks(bridge.channels?.import), ...this.hooks];
    return runTransfer({ direction: "import", source, file, target, description: description ?? "", bytes: file?.size }, hooks, value => {
      this.checkIdentity(drag);
      return bridge.request("import", { source: { ...source, description: value.description }, file: value.file, target });
    });
  }

  async prepareExport(ticket, parentPath) {
    const drag = this.consume(ticket, internalType);
    if (!canCreate() || drag.item.exportable === false) throw new Error("当前胶囊无法发布到知识库");
    const output = await drag.bridge.request("export", { item: drag.item });
    this.checkIdentity(drag);
    if (!canCreate()) throw new Error("当前身份没有创建权限");
    const { name, kind, description = "", file } = output || {};
    if (typeof name !== "string" || !name || !Object.hasOwn(kindLabels, kind) ||
        directoryKinds.has(kind) && !documentEntry(kind) || !(file instanceof File) || typeof description !== "string")
      throw new Error("Skill 需返回可发布的胶囊名称、类别和原件");
    return runTransfer({ direction: "export", source: { name, kind }, target: name, file, description, bytes: file.size },
      [...transferHooks(drag.bridge.channels?.export), ...this.hooks], value => {
        this.checkIdentity(drag);
        if (!canCreate()) throw new Error("当前身份没有创建权限");
        return this.onExport?.({ parentPath, name, kind, description: value.description, file: value.file });
      });
  }
}

export const transfers = new CapsuleTransfers();
