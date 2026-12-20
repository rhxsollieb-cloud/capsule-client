import { updateClient } from "../src/system/client-update.mjs";

try {
  const result = await updateClient({ automatic: true });
  if (result.state === "updated") console.log("胶囊客户端已更新至 " + result.current.slice(0, 12));
  if (result.state === "deferred") console.warn("客户端暂缓自动更新，" + result.reason);
} catch (error) {
  if (error.code === "CACHE_BUSY") throw new Error("客户端仍在更新，请稍后启动");
  console.warn("自动更新未完成，继续使用本机客户端。可运行 capsule self-update 查看详情。");
}
