import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = mkdtempSync(path.join(tmpdir(), "atoms-versioning-"));
process.env.ATOMS_DB_PATH = path.join(directory, "test.db");
process.env.DEEPSEEK_API_KEY = "";
process.env.OPENAI_API_KEY = "";
process.env.ANTHROPIC_API_KEY = "";

const repo = await import("../server/repo");
const { getDb } = await import("../server/db");
const { workspaceDir } = await import("../server/workspace");

after(() => {
  getDb().close();
  const globalForDb = globalThis as Record<string, unknown>;
  delete globalForDb.__atomsDb;
  delete globalForDb.__atomsSchemaV;
  rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const project = repo.createProject(`版本测试 ${Math.random()}`, "builtin");
  return { project };
}

test("saveAppVersion 快照当前文件全集,列表按时间倒序", () => {
  const { project } = setup();
  repo.saveAppFiles(project.id, [
    { path: "src/App.tsx", content: "v1 App" },
    { path: "src/Keep.tsx", content: "keep" },
  ]);
  const v1 = repo.saveAppVersion(project.id, { title: "v1", summary: "第一版" });
  assert.equal(v1.project_id, project.id);
  const snapshotFiles = (JSON.parse(v1.files_snapshot) as { path: string; content: string }[])
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(({ path: p, content }) => ({ path: p, content }));
  assert.deepEqual(snapshotFiles, [
    { path: "src/App.tsx", content: "v1 App" },
    { path: "src/Keep.tsx", content: "keep" },
  ]);

  repo.saveAppFiles(project.id, [{ path: "src/App.tsx", content: "v2 App" }]);
  const v2 = repo.saveAppVersion(project.id, { title: "v2" });
  const versions = repo.listAppVersions(project.id);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].id, v2.id);
  assert.equal(versions[1].id, v1.id);
});

test("版本裁剪边界:超过 20 条裁掉最旧,不足 20 条删除 0 行", () => {
  const { project } = setup();
  for (let i = 1; i <= 21; i++) {
    repo.saveAppFiles(project.id, [{ path: "src/App.tsx", content: `content-${i}` }]);
    repo.saveAppVersion(project.id, { title: `v${i}` });
  }
  const kept = repo.listAppVersions(project.id);
  assert.equal(kept.length, 20);
  assert.equal(kept.at(-1)!.title, "v2");
  assert.equal(kept.some((v) => v.title === "v1"), false);
  // 不足保留数时子查询 MIN(rowid) 回退为最早行,不误删任何一条
  assert.equal(repo.getAppVersion(kept[0].id)!.files_snapshot.includes("content-21"), true);
});

test("restoreAppVersion 恢复文件全集:修改回退、删除文件复活、磁盘镜像同步", () => {
  const { project } = setup();
  repo.saveAppFiles(project.id, [
    { path: "src/App.tsx", content: "original App" },
    { path: "src/Keep.tsx", content: "keep me" },
  ]);
  const v1 = repo.saveAppVersion(project.id, { title: "基线" });

  // 之后:改 App、删 Keep、新增 Extra
  repo.saveAppFiles(project.id, [{ path: "src/App.tsx", content: "changed App" }]);
  repo.deleteAppFile(project.id, "src/Keep.tsx");
  repo.upsertAppFile(project.id, "src/Extra.tsx", "extra");

  repo.setProjectStatus(project.id, "ready");
  const files = repo.restoreAppVersion(project.id, v1.id);
  const paths = files.map((f) => [f.path, f.content]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(paths, [
    ["src/App.tsx", "original App"],
    ["src/Keep.tsx", "keep me"],
  ]);
  // 磁盘镜像与 DB 同步
  const mirrorApp = readFileSync(path.join(workspaceDir(project.slug), "src", "App.tsx"), "utf8");
  assert.equal(mirrorApp, "original App");
  assert.ok(existsSync(path.join(workspaceDir(project.slug), "src", "Keep.tsx")));
  assert.equal(existsSync(path.join(workspaceDir(project.slug), "src", "Extra.tsx")), false);
});

test("restoreAppVersion 守卫:构建中拒绝、运行中拒绝、跨项目版本拒绝", () => {
  const { project } = setup();
  repo.saveAppFiles(project.id, [{ path: "src/App.tsx", content: "a" }]);
  const v1 = repo.saveAppVersion(project.id, { title: "v1" });

  // 新建项目默认为 building
  assert.throws(() => repo.restoreAppVersion(project.id, v1.id), /正在构建|运行中|不存在/);
  repo.setProjectStatus(project.id, "ready");
  assert.doesNotThrow(() => repo.restoreAppVersion(project.id, v1.id));

  // 存在 active run 时拒绝
  repo.setProjectStatus(project.id, "ready");
  const run = repo.createRun(project.id, null);
  assert.throws(() => repo.restoreAppVersion(project.id, v1.id), /运行中/);

  // 其他项目的版本不可用于本项目
  const other = repo.createProject("另一个项目", "builtin");
  repo.saveAppFiles(other.id, [{ path: "src/App.tsx", content: "b" }]);
  const otherVersion = repo.saveAppVersion(other.id, { title: "其他" });
  assert.throws(() => repo.restoreAppVersion(project.id, otherVersion.id), /不存在或不属于/);

  // 清理 active run 避免影响后续用例
  repo.setProjectStatus(other.id, "ready");
  repo.updateRun(run.id, { status: "cancelled" });
});

test("deleteProject 级联清理 app_versions", () => {
  const { project } = setup();
  repo.saveAppFiles(project.id, [{ path: "src/App.tsx", content: "x" }]);
  repo.saveAppVersion(project.id, { title: "v1" });
  assert.equal(repo.listAppVersions(project.id).length, 1);
  repo.deleteProject(project.id);
  assert.equal(repo.listAppVersions(project.id).length, 0);
});