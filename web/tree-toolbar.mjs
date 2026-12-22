export class TreeFilter {
  constructor(input, tree, onLocate) {
    this.isLocation = () => Boolean(onLocate && input.value.includes("::/"));
    const filter = () => {
      if (!this.isLocation()) void tree.setFilter(input.value, { delay: 180 });
    };
    this.input = input;
    this.tree = tree;
    input.addEventListener("compositionstart", () => { this.composing = true; });
    input.addEventListener("compositionend", () => {
      this.composing = false;
      filter();
    });
    input.addEventListener("input", (event) => {
      if (!event.isComposing && !this.composing) filter();
    });
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || this.composing) return;
      if (event.key === "Enter" && this.isLocation()) {
        event.preventDefault();
        if (event.repeat || this.locating) return;
        this.locating = true;
        const text = input.value;
        Promise.resolve().then(() => onLocate(text)).then(() => {
          if (input.value === text) input.value = tree.query;
        }).catch(tree.onError).finally(() => { this.locating = false; });
        return;
      }
      if (event.key === "Escape" && input.value) {
        event.preventDefault();
        input.value = "";
        void tree.setFilter("");
      }
      if (event.key === "ArrowDown") {
        const first = tree.element.querySelector(".tree-select");
        if (first) { event.preventDefault(); first.focus(); }
      }
    });
  }
  update(title) {
    const input = this.input;
    input.placeholder = `过滤${title}`;
    input.setAttribute("aria-label", `过滤${title}名称或简介`);
    input.title = `${title} · 按名称或简介过滤 · ⌘K / Ctrl+K`;
    if (!this.composing && !this.isLocation() && input.value.trim() !== this.tree.query) input.value = this.tree.query;
  }
  focus() {
    this.input.focus();
    this.input.select();
  }
}

export function treeViewItems(tree, allLabel, kinds) {
  return [
    { label: "按虚拟路径浏览", icon: "branch", checked: tree.mode === "tree", action: () => tree.setMode("tree") },
    { label: allLabel, icon: "library", checked: tree.mode === "all" && !tree.kind, action: () => tree.setKind("") },
    { separator: true },
    ...kinds.map(({ kind, label, icon = kind }) => ({ label, icon, checked: tree.mode === "all" && tree.kind === kind, action: () => tree.setKind(kind) })),
  ];
}

export function bindTreeRefresh(button, tree, onError) {
  button.addEventListener("click", async () => {
    if (button.getAttribute("aria-disabled") === "true") return;
    button.setAttribute("aria-disabled", "true");
    try { await tree.refresh(); }
    catch (error) { onError(error); }
    finally { button.removeAttribute("aria-disabled"); }
  });
}
