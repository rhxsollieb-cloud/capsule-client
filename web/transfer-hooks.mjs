// Shared by the browser drag adapter and Node CLI. Hooks may validate,
// transform and observe the result, but cannot commit the transfer twice.
export async function runTransfer(context, hooks, commit) {
  let committed = false, receipt;
  async function invoke(index) {
    const hook = hooks[index];
    if (!hook) {
      if (committed) throw new Error("传输操作不可重复提交");
      committed = true;
      receipt = await commit(context);
      return receipt;
    }
    let next, closed = false;
    try {
      await hook(context, () => {
        if (next || closed) throw new Error("通道钩子只能继续一次");
        next = invoke(index + 1);
        return next;
      });
      if (!next) throw new Error("传输已被通道钩子拦截");
      return await next;
    } finally { closed = true; }
  }
  try { return await invoke(0); }
  catch (error) {
    if (receipt !== undefined) {
      error.result = receipt;
      error.message += "。传输已有回执，请勿重复提交";
    }
    throw error;
  }
}

export function transferHooks(specs = []) {
  return specs.map(spec => async (context, next) => {
    if (spec.use === "allow-kinds" && !spec.kinds.includes(context.source.kind))
      throw new Error("此通道不接受该类型");
    if (spec.use === "limit-bytes" && (!Number.isSafeInteger(context.bytes) || context.bytes > spec.bytes))
      throw new Error("原件超过通道大小限制或大小未知");
    if (spec.use === "require-description" && !context.description?.trim())
      throw new Error("此通道需要来源简述");
    if (spec.use === "prefix-description") context.description = spec.prefix + context.description;
    const result = await next();
    if (spec.use === "receipt") context.receipt = { direction: context.direction, source: context.source.name,
      sourceCommit: context.source.commit, target: context.target, commit: result?.commit };
    return result;
  });
}
