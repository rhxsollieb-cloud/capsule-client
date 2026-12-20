import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { serverFixture, missingServer } from "./serverFixture.mjs";
import { registry } from "../src/skills/extensions.mjs";
import { openSkill, runTransfer } from "../src/skills/sdk.mjs";

test("custom Skill types, aliases and explicit versioned channel copies share the real client", {skip:missingServer}, async t => {
  const {directory, application, cli, clientHome} = await serverFixture(t);
  const skill = "编辑工作台";
  const inner = (...args) => cli("--scope",skill,...args);
  const code = await cli("create",skill,"--kind","code");
  const declared = await inner("extensions");
  assert.deepEqual(declared.types, {});
  const listed = (await inner("help", "--json")).groups.flatMap(group => group.commands.map(cmd => cmd.name));
  assert.deepEqual(declared.inherited, listed.filter(name => !["channel", "extensions"].includes(name)));
  assert.ok(!declared.inherited.includes("self-update"));
  const outside = await cli("create","说明","--description","示例");
  const decl = { version:1, types:{ board:{base:"files", body:"新工程"} },
    commands: { boards:{command:"list",kind:"board"}, design:{command:"create",kind:"board"} },
    channels: {import:[{use:"allow-kinds",kinds:["text"]},{use:"prefix-description",prefix:"来源 "},{use:"receipt"}],
      export:[{use:"require-description"}]} };
  const file = join(directory,"extensions.json");
  await writeFile(file, JSON.stringify(decl));
  await cli("put",skill,"capsule.extensions.json",file,"--token",code.token);
  const created = await inner("design","海报");
  assert.equal(created.kind,"board");
  assert.equal((await inner("stat","海报")).kind,"board");
  assert.equal((await inner("boards")).items[0].name,"海报");
  await assert.rejects(inner("channel","export","海报","--dry-run"),/简述/);
  await assert.rejects(inner("channel","import",skill,"--dry-run"),/不接受/);
  const preview = await inner("channel","import","说明","--dry-run");
  assert.equal(preview.token,outside.token);
  assert.equal((await inner("list")).total,1);
  await assert.rejects(inner("channel","import","说明","--token","stale"),/来源/);
  const copied = await inner("channel","import","说明","--token",outside.token,"--path","/说明");
  assert.equal(copied.receipt.sourceCommit,outside.commit);
  assert.equal((await inner("stat","说明")).description,"来源 示例");
  await assert.rejects(inner("channel","import","说明","--token",outside.token),/已存在/);
  const updated=await inner("update","说明","--description","内部变更","--token",copied.token);
  assert.equal((await cli("stat","说明")).description,"示例");
  await inner("channel","export","说明","交付","--token",updated.token);
  assert.equal((await cli("stat","交付")).description,"内部变更");
  const logs=[];
  const sdk=await openSkill({env:{CAPSULE_SERVER_URL:application.url,CAPSULE_TOKEN:"integration-only-token",
    CAPSULE_CLIENT_HOME:clientHome,CAPSULE_SKILL_NAME:skill},hooks:[async(ctx,next)=>{logs.push(ctx.direction);await next();logs.push("after");}]});
  assert.equal((await sdk.execute(["stat","海报"])).kind,"board");
  assert.equal((await sdk.execute(["boards"])).items[0].name,"海报");
  assert.equal((await sdk.execute(["extensions"])).scope,skill);
  await sdk.transfer({direction:"export",name:"说明",target:"预演",dryRun:true});
  await sdk.execute(["channel","import","说明","预演","--dry-run"]);
  assert.deepEqual(logs,["export","after","import","after"]);
  await sdk.close();
});

test("extensions cannot shadow inherited operations and hooks cannot transfer twice",async()=>{
  assert.throws(()=>registry(["files"],{version:1,commands:{stat:{command:"list"}}}));
  assert.throws(()=>registry(["files"],{version:1,types:{files:{base:"files"}}}));
  let saves=0;
  await assert.rejects(runTransfer({},[async(ctx,next)=>{await next();await next();}],async()=>++saves),/只能继续一次/);
  assert.equal(saves,1);
});

test("正在使用的其他预览退出前，本地库保持在线并允许 CLI 连入", { skip: missingServer, timeout: 30000 }, async t => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { openDevelopment } = await import("../src/skills/development.mjs");
  const { clientHome, cli } = await serverFixture(t);
  const env = { CAPSULE_CLIENT_HOME: clientHome };
  const host = await openDevelopment(env, { foreground: true });
  const moduleUrl = new URL("../src/skills/development.mjs", import.meta.url).href;
  const guest = spawn(process.execPath, ["--input-type=module", "-e", [
    'import { once } from "node:events";',
    'const { openDevelopment } = await import(' + JSON.stringify(moduleUrl) + ');',
    'const preview = await openDevelopment(process.env, { foreground:true });',
    'process.send(preview.environment.CAPSULE_SERVER_URL);',
    'await once(process, "message");',
    'await preview.close();',
  ].join("\n")], { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(guest, "exit");
  t.after(async () => { if (guest.exitCode === null) guest.kill(); await host.close(); });
  const [url] = await Promise.race([once(guest, "message"), exited]);
  assert.equal(url, host.environment.CAPSULE_SERVER_URL);
  const draining = host.close();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await fetch(url + "/api/health")).status, 200);
  assert.equal((await cli("--local", "list")).total, 0);
  guest.send("stop");
  assert.equal((await exited)[0], 0);
  await draining;
  await assert.rejects(fetch(url + "/api/health"));
});
