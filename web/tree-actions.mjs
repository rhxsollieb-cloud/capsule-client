import { button } from "./dom.mjs";
import { downloadItems } from "./downloads.mjs";
import { icon } from "./icons.mjs";
import { ActionMenu } from "./menu.mjs";
import { canCreate, canEdit, canManage } from "./permissions.mjs";

export class TreeActions {
  constructor(element, { onManage, onError, label = "知识节点操作", commands }) {
    Object.assign(this, { onManage, commands });
    this.menu = new ActionMenu(element, { manual: true, label, onError, getItems: () => this.currentCommands?.menu || this.items() });
  }
  items() {
    const item = this.current;
    return [
      { label: "属性", icon: "info", action: () => this.onManage("properties", item) },
      { label: "重命名…", disabled: !canEdit(item), action: () => this.onManage("rename", item) },
      ...(item.path ? [{ label: "复制路径", icon: "copy", action: () => this.onManage("copy-path", item) }] : []),
      { label: "复制为新 cap…", disabled: !canCreate(), action: () => this.onManage("copy", item) },
      ...downloadItems(item, undefined, () => this.onManage("merge-download", item)),
      { separator: true },
      { label: "新增挂载…", disabled: !canEdit(item), action: () => this.onManage("mount", item) },
      { label: "移动挂载…", disabled: !item.path || !canEdit(item), action: () => this.onManage("move", item) },
      { label: "断开挂载…", disabled: !item.path || !canEdit(item), action: () => this.onManage("unlink", item) },
      { separator: true },
      { label: "清除整个 cap…", danger: true, disabled: !canManage() || !canEdit(item), action: () => this.onManage("delete", item) },
    ];
  }
  bind(row, item, mounted) {
    const custom = this.commands?.(item, mounted);
    if (this.commands && !custom?.menu.length) return;
    const invoke = (operation, command) => (event) => {
      event.stopPropagation();
      Promise.resolve(custom ? command() : this.onManage(operation, { ...item })).catch(this.menu.onError);
    };
    if ((mounted || custom?.copyInList) && item.path && (!custom || custom.copyPath)) {
      const copy = button("", invoke("copy-path", custom?.copyPath), "icon-button tree-actions tree-copy-path");
      copy.append(icon("copy"));
      copy.title = "复制路径";
      copy.setAttribute("aria-label", copy.title);
      row.append(copy);
    }
    const more = button("", (event) => {
      event.stopPropagation();
      this.open(item, mounted, custom, more);
    }, "icon-button tree-actions");
    more.append(icon("more"));
    more.title = `${item.name} · 节点操作`;
    more.setAttribute("aria-label", more.title);
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-controls", this.menu.element.id);
    more.setAttribute("aria-expanded", "false");
    more.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      this.open(item, mounted, custom, more);
    });
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.open(item, mounted, custom, more, event.clientX, event.clientY);
    });
    if (!custom || custom.properties) {
      const properties = button("", invoke("properties", custom?.properties), "icon-button tree-actions tree-properties");
      properties.append(icon("info"));
      properties.title = `${item.name} · 属性`;
      properties.setAttribute("aria-label", properties.title);
      row.append(properties);
    }
    row.append(more);
  }
  open(item, mounted, custom, anchor, x, y) {
    this.current = { ...item, path: mounted ? item.path : undefined };
    this.currentCommands = custom;
    this.menu.open({ anchor, x, y });
  }
  close() { this.menu.close({ restoreFocus: false }); }
}
