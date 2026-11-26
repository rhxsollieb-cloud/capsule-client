import { action } from "./api.mjs";
import { node, replace } from "./dom.mjs";
import { form, input, section } from "./admin-common.mjs";

export async function accessPage(context) {
  const name = input("cap 名称", context.capName || "", { required: true });
  const output = node("div");
  let request = 0;
  const load = async () => {
    const current = ++request;
    try {
      const record = await action("cap-access", { name: name.control.value.trim() });
      if (!context.current() || request !== current) return;
      const permission = input("非管理员权限", record.permission, {
        options: { edit: "可读取和编辑", read: "创建者可编辑，其他员工只读", none: "仅管理员可访问" },
      });
      replace(output, section(record.name,
        node("p", "property-note", `权限修订 ${record.revision}。该 cap 的全部挂载共用此设置。只读员工可以复制为新 cap 后编辑。`),
        form([permission.field], "保存 cap 权限", () => context.perform("cap-access", {
          name: record.name, revision: record.revision, permission: permission.control.value,
        }, load)),
        node("p", "property-note", "新建与复制的 cap 默认为可读取和编辑。权限独立于内容版本和虚拟父目录。")));
    } catch (error) { if (context.current() && request === current) context.error(error); }
  };
  replace(context.body, section("胶囊权限", form([name.field], "读取 cap 权限", load)), output);
  if (context.capName) await load();
}
