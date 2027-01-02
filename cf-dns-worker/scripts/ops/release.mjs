import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const cwd = new URL("../../../", import.meta.url);

async function git(...args) {
  try {
    const { stdout } = await exec("git", ["--literal-pathspecs", ...args], {
      cwd, timeout: 120000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" },
    });
    return stdout;
  } catch (error) {
    throw new Error(error.stderr?.trim() || "git " + args[0] + " 失败，请检查本地仓库和 Git 凭证。");
  }
}

export async function repository() {
  const [branch, latest, status, tags] = await Promise.all([
    git("branch", "--show-current"),
    git("log", "-1", "--format=%H%x00%s"),
    git("status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"),
    git("tag", "-l", "--sort=-version:refname", "v*"),
  ]);
  const [head, subject] = latest.trimEnd().split("\0");
  const files = status.split("\0").filter(Boolean).map(line => ({
    status: line.slice(0, 2), path: line.slice(3),
  })).filter(file => !/(^|\/)(\.dev\.vars(?:\..*)?|\.env(?:\..*)?|\.wrangler|运维与卡密管理速查\.md)(\/|$)/.test(file.path));
  return { branch: branch.trim(), head, subject, files, tag: tags.split("\n")[0] };
}

export async function publish({ head, version, files, message }, log) {
  if (typeof version !== "string" || !/^v\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/.test(version)) {
    throw new Error("版本号格式应为 v1.2.3 或 v1.2.3-rc.1。");
  }
  const repo = await repository();
  if (repo.branch !== "main" || head !== repo.head) throw new Error("请切回 main，刷新并核对最新提交。");
  if (!Array.isArray(files) || files.some(path => !repo.files.some(file => file.path === path))) {
    throw new Error("文件列表已变化，请刷新后重新选择。");
  }
  if (files.length && (typeof message !== "string" || !message.trim())) throw new Error("请填写提交说明。");
  if (await git("tag", "-l", version)) throw new Error("该版本标签已存在，请更换版本号。");

  log("检查 origin/main 和远端标签…");
  const remote = await git("ls-remote", "origin", "refs/heads/main", "refs/tags/" + version);
  if (remote.includes("refs/tags/")) throw new Error("远端已有此标签，请更换版本号。");
  if (remote) {
    try { await git("merge-base", "--is-ancestor", remote.split("\t")[0], head); }
    catch { throw new Error("远端 main 有尚未合并的提交，请先在本机同步。"); }
  }

  let revision = head;
  if (files.length) {
    // --only excludes unrelated changes already staged by the user.
    const untracked = repo.files.filter(file => file.status === "??" && files.includes(file.path));
    if (untracked.length) await git("add", "--intent-to-add", "--", ...untracked.map(file => file.path));
    log((await git("commit", "--only", "-m", message.trim(), "--", ...files)).trim());
    revision = (await git("rev-parse", "HEAD")).trim();
  }
  log("推送 " + revision.slice(0, 8) + " 到 main 并创建 " + version + "…");
  await git("push", "--atomic", "origin", revision + ":refs/heads/main", revision + ":refs/tags/" + version);
  log("推送成功，已触发 GitHub Actions。");
  await git("tag", version, revision);
}
