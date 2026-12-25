import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const FORMAT = "2";
const PLACEHOLDER = "/__tlh_node_modules_cache__";
const MARKER = ".tlh-restore-incomplete";
const INSTALL_STAMP = ".bb-env-setup-install-hash";
const WORKERS = 4;
const KEEP = 2;
const CLAIM_LIFETIME = 10 * 60 * 1000;
const INPUT_NAMES = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
  ".pnpmfile.cjs",
];
const MANIFEST_NAMES = ["package.json", "package.yaml", "package.json5"];
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];
const ROOT_SCRIPTS = [
  ...INSTALL_SCRIPTS,
  "pnpm:devPreinstall",
  "preprepare",
  "postprepare",
];
const CLONE = `
$/ = "\\0";
while (defined(my $from = <STDIN>)) {
  my $to = <STDIN>;
  chomp($from) + chomp($to) == 2 or die "truncated job list\\n";
  getppid() == $ARGV[0] or die "the parent process is gone\\n";
  syscall(462, -2, $from, -2, $to, 1) == 0 or die "clone $from: $!\\n";
}
`;

const root = realpathSync(process.cwd());

class EntryFault extends Error {}

function git(...args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed`);
  }
  return result.stdout;
}

function cacheDirectory() {
  const common = git(
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ).trim();
  return join(common, "bb-cache", "node-modules");
}

function assertEnabled() {
  if (process.platform !== "darwin") {
    throw new Error("bypassed: platform is not darwin");
  }
  const config = spawnSync(
    "git",
    ["config", "--type=bool", "--get", "tlh.nodeModulesCache"],
    { cwd: root, encoding: "utf8" },
  );
  if (config.status !== 0 && config.status !== 1) {
    throw new Error("bypassed: cannot read git config tlh.nodeModulesCache");
  }
  if (config.stdout.trim() === "false") {
    throw new Error("bypassed: git config tlh.nodeModulesCache is false");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("bypassed: NODE_ENV is production");
  }
  const override = Object.keys(process.env)
    .sort()
    .find(
      (name) =>
        /^(npm|pnpm)_config_/i.test(name) &&
        !/^(npm|pnpm)_config_(user_agent|registry)$/i.test(name),
    );
  if (override) throw new Error(`bypassed: ${override} is set`);
}

function readInput(path) {
  try {
    return readFileSync(join(root, path));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function assertNoInstallScripts(path, content) {
  if (basename(path) !== "package.json") return;
  const { scripts } = JSON.parse(content.toString("utf8"));
  const names =
    path === "package.json" ? ROOT_SCRIPTS : [...INSTALL_SCRIPTS, "prepare"];
  if (names.some((name) => scripts?.[name] !== undefined)) {
    throw new Error(`bypassed: ${path} has install scripts`);
  }
}

function workspacePatterns(content) {
  const lines = content.toString("utf8").split(/\r?\n/);
  const starts = lines.flatMap((line, index) =>
    /^packages:\s*(#.*)?$/.test(line) ? [index] : [],
  );
  const patterns = [];
  let indentation;
  if (starts.length === 1) {
    for (const line of lines.slice(starts[0] + 1)) {
      if (/^\s*(#.*)?$/.test(line)) continue;
      if (/^[^\s#-]/.test(line)) break;
      const item =
        /^( *)- +(?:"([^"\\]*)"|'([^']*)'|([A-Za-z0-9_][^\s#]*))\s*(?:\s#.*)?$/.exec(
          line,
        );
      indentation ??= item?.[1];
      if (!item || item[1] !== indentation) {
        throw new Error("bypassed: cannot read pnpm-workspace.yaml packages");
      }
      patterns.push(item[2] ?? item[3] ?? item[4]);
    }
  }
  if (patterns.length === 0) {
    throw new Error("bypassed: cannot read pnpm-workspace.yaml packages");
  }
  return patterns;
}

function matchingDirectories([segment, ...rest], relative = "") {
  if (segment === undefined) return [relative];
  let names = [segment];
  if (segment === "*") {
    try {
      names = readdirSync(join(root, relative)).filter(
        (name) => name !== "node_modules" && name !== "bower_components",
      );
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      return [];
    }
  }
  return names.flatMap((name) =>
    matchingDirectories(rest, relative ? `${relative}/${name}` : name),
  );
}

function workspaceDirectories(content) {
  const included = [];
  const excluded = [];
  for (const pattern of workspacePatterns(content)) {
    const negated = /^!\*\*\/((?:[A-Za-z0-9_@.-]|\*(?!\*))+)$/.exec(pattern);
    const segments = pattern.split("/");
    if (negated) {
      const name = negated[1].replaceAll(".", "\\.").replaceAll("*", ".*");
      excluded.push(new RegExp(`^${name}$`));
    } else if (
      segments.every((segment) =>
        /^(\*|(?!\.\.?$)[A-Za-z0-9_@.-]+)$/.test(segment),
      )
    ) {
      included.push(segments);
    } else {
      throw new Error(`bypassed: unsupported workspace pattern ${pattern}`);
    }
  }
  return included
    .flatMap((segments) => matchingDirectories(segments))
    .filter((path) => !excluded.some((name) => name.test(basename(path))));
}

function assertWorkspaceListed(listed) {
  const content = readInput("pnpm-workspace.yaml");
  if (!content) return;
  for (const directory of workspaceDirectories(content)) {
    for (const name of MANIFEST_NAMES) {
      const path = `${directory}/${name}`;
      if (!existsSync(join(root, path))) continue;
      if (realpathSync(join(root, path)) !== join(root, path)) {
        throw new Error(`bypassed: ${path} is behind a symlink`);
      }
      if (!listed.has(path)) {
        throw new Error(`bypassed: ${path} is not a git-listed input`);
      }
    }
  }
}

function cacheKey() {
  if (realpathSync(git("rev-parse", "--show-toplevel").trim()) !== root) {
    throw new Error("not at the worktree root");
  }
  assertEnabled();
  const listed = git(
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "*package.json",
    "patches/*",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "*.npmrc",
    "*.pnpmfile.cjs",
  )
    .split("\0")
    .filter(
      (path) =>
        path.startsWith("patches/") || INPUT_NAMES.includes(basename(path)),
    );
  const hash = createHash("sha256").update(
    [
      FORMAT,
      process.version,
      process.versions.modules,
      process.platform,
      process.arch,
      "",
    ].join("\0"),
  );
  for (const path of [...new Set([...listed, ...INPUT_NAMES])].sort()) {
    const content = readInput(path);
    hash.update(`${path}\0${content ? content.length : "missing"}\0`);
    if (!content) continue;
    if (realpathSync(join(root, path)) !== join(root, path)) {
      throw new Error(`bypassed: ${path} is behind a symlink`);
    }
    hash.update(content);
    assertNoInstallScripts(path, content);
  }
  assertWorkspaceListed(new Set(listed));
  return hash.digest("hex");
}

function exists(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function moduleDirectories(relative = "", base = root) {
  const found = [];
  for (const entry of readdirSync(join(base, relative), {
    withFileTypes: true,
  })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.name === "node_modules") found.push(path);
    else if (
      entry.isDirectory() &&
      entry.name !== ".git" &&
      !exists(join(base, path, ".git"))
    ) {
      found.push(...moduleDirectories(path, base));
    }
  }
  return found.sort();
}

function removeModules(directories) {
  const remove = (path) =>
    rmSync(join(root, path), { recursive: true, force: true });
  directories.filter((path) => path !== "node_modules").forEach(remove);
  if (!directories.includes("node_modules")) return;
  const stats = lstatSync(join(root, "node_modules"), {
    throwIfNoEntry: false,
  });
  if (stats?.isDirectory()) {
    for (const name of readdirSync(join(root, "node_modules"))) {
      if (name !== MARKER) remove(`node_modules/${name}`);
    }
  }
  remove("node_modules");
}

function cloneWorker(pairs) {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/perl", ["-e", CLONE, String(process.pid)], {
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.on("error", () => {});
    child.on("error", (error) =>
      resolve(new Error(`cannot run perl (${error.code})`)),
    );
    child.on("close", (status) =>
      resolve(
        status === 0 ? null : new EntryFault(stderr.trim() || "clone failed"),
      ),
    );
    child.stdin.end(pairs.map(([from, to]) => `${from}\0${to}\0`).join(""));
  });
}

async function cloneAll(from, to, jobs) {
  for (const parent of new Set(jobs.map((job) => dirname(job)))) {
    mkdirSync(join(to, parent), { recursive: true });
  }
  const workers = Array.from({ length: WORKERS }, (_, worker) =>
    jobs
      .filter((__, index) => index % WORKERS === worker)
      .map((job) => [join(from, job), join(to, job)]),
  );
  const failures = (await Promise.all(workers.map(cloneWorker))).filter(
    Boolean,
  );
  const failure =
    failures.find((error) => !(error instanceof EntryFault)) ?? failures[0];
  if (failure) throw failure;
}

function cloneJobs(directories, base = root) {
  const jobs = [];
  for (const name of readdirSync(join(base, "node_modules"))) {
    if (name === MARKER || name === INSTALL_STAMP || name === ".pnpm") continue;
    jobs.push(`node_modules/${name}`);
  }
  if (existsSync(join(base, "node_modules/.pnpm"))) {
    for (const name of readdirSync(join(base, "node_modules/.pnpm"))) {
      jobs.push(`node_modules/.pnpm/${name}`);
    }
  }
  jobs.push(...directories.filter((path) => path !== "node_modules"));
  return jobs;
}

function danglingDependency(directories) {
  const store = "node_modules/.pnpm";
  const levels = [...directories];
  if (existsSync(join(root, store))) {
    for (const name of readdirSync(join(root, store))) {
      levels.push(
        name === "node_modules"
          ? `${store}/${name}`
          : `${store}/${name}/node_modules`,
      );
    }
  }
  while (levels.length > 0) {
    const level = levels.pop();
    if (!existsSync(join(root, level))) continue;
    for (const entry of readdirSync(join(root, level), {
      withFileTypes: true,
    })) {
      const path = `${level}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        if (!existsSync(join(root, path))) return path;
      } else if (entry.isDirectory() && entry.name.startsWith("@")) {
        levels.push(path);
      }
    }
  }
  return null;
}

function launcherFiles(tree, relative) {
  const found = [];
  for (const entry of readdirSync(join(tree, relative), {
    withFileTypes: true,
  })) {
    const path = `${relative}/${entry.name}`;
    if (entry.isDirectory()) found.push(...launcherFiles(tree, path));
    else if (entry.isFile() && basename(relative) === ".bin") found.push(path);
  }
  return found;
}

function rewrite(file, from, to) {
  const needle = Buffer.from(`${from}/`).toString("latin1");
  const parts = readFileSync(file, "latin1").split(needle);
  if (parts.length === 1) return false;
  const replacement = Buffer.from(`${to}/`).toString("latin1");
  writeFileSync(file, parts.join(replacement), "latin1");
  return true;
}

function writeList(path, items) {
  writeFileSync(path, JSON.stringify(items));
}

function readList(path) {
  try {
    const items = JSON.parse(readFileSync(path, "utf8"));
    if (
      Array.isArray(items) &&
      items.every((item) => typeof item === "string")
    ) {
      return items;
    }
  } catch (error) {
    throw new EntryFault(error.message);
  }
  throw new EntryFault(`${basename(path)} is not a list of paths`);
}

function listsDigest(lists) {
  return createHash("sha256").update(JSON.stringify(lists)).digest("hex");
}

function restoreLauncher(path) {
  let rewritten;
  try {
    rewritten = rewrite(join(root, path), PLACEHOLDER, root);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new EntryFault(`${path} was not restored`);
  }
  if (!rewritten) {
    throw new EntryFault(`${path} does not contain the placeholder path`);
  }
}

function removeIncompleteRestore() {
  if (existsSync(join(root, "node_modules", MARKER))) {
    removeModules(moduleDirectories());
  }
}

async function restore() {
  removeIncompleteRestore();
  if (moduleDirectories().length > 0) {
    throw new Error("node_modules already present");
  }
  const key = cacheKey();
  const cache = cacheDirectory();
  const entry = join(cache, key);
  if (!existsSync(entry)) {
    console.log(key);
    throw new Error(`miss: nothing cached for ${key}`);
  }
  if (statSync(entry).dev !== statSync(root).dev) {
    throw new Error("the cache is on a different device from the worktree");
  }
  try {
    await restoreEntry(entry);
  } catch (error) {
    if (error instanceof EntryFault) {
      retire(cache, key);
      console.log(key);
    }
    throw error;
  }
  console.error(`[nm-cache] restored ${key}`);
}

function assertCompleteJobs(tree, jobs) {
  let expected;
  try {
    expected = cloneJobs(moduleDirectories("", tree), tree);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    throw new EntryFault(error.message);
  }
  if (JSON.stringify(expected.sort()) !== JSON.stringify([...jobs].sort())) {
    throw new EntryFault("jobs.json does not match the cached tree");
  }
}

async function restoreEntry(entry) {
  const directories = readList(join(entry, "directories.json"));
  const jobs = readList(join(entry, "jobs.json"));
  const launchers = readList(join(entry, "launchers.json"));
  assertCompleteJobs(join(entry, "tree"), jobs);
  const [digest] = readList(join(entry, "digest.json"));
  if (digest !== listsDigest([directories, jobs, launchers])) {
    throw new EntryFault("the saved lists changed since publish");
  }
  for (const path of directories) {
    if (!existsSync(join(root, dirname(path)))) {
      throw new Error(`${dirname(path)} is missing from the worktree`);
    }
  }
  mkdirSync(join(root, "node_modules"));
  try {
    writeFileSync(join(root, "node_modules", MARKER), "");
    await cloneAll(join(entry, "tree"), root, jobs);
    for (const path of directories) {
      if (!exists(join(root, path))) {
        throw new EntryFault(`${path} was not restored`);
      }
    }
    launchers.forEach(restoreLauncher);
    const now = new Date();
    utimesSync(entry, now, now);
  } catch (error) {
    removeModules(moduleDirectories());
    throw error;
  }
}

function removeInBackground(paths) {
  if (paths.length === 0) return;
  const child = spawn("/bin/rm", ["-rf", ...paths], {
    detached: true,
    stdio: "ignore",
  });
  child.on("error", () => {});
  child.unref();
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function sweep(cache) {
  const stale = readdirSync(cache).filter(
    (name) =>
      name.startsWith(".trash-") ||
      (name.startsWith(".tmp-") && !isAlive(Number(name.split("-").at(-1)))),
  );
  removeInBackground(stale.map((name) => join(cache, name)));
}

function evict(cache) {
  const entries = [];
  for (const name of readdirSync(cache)) {
    if (name.startsWith(".")) continue;
    const stats = lstatSync(join(cache, name), { throwIfNoEntry: false });
    if (stats?.isDirectory()) entries.push({ name, used: stats.mtimeMs });
  }
  discard(
    cache,
    entries
      .sort((a, b) => b.used - a.used)
      .slice(KEEP)
      .map(({ name }) => name),
  );
}

function discard(cache, names) {
  const trash = [];
  for (const name of names) {
    const target = join(cache, `.trash-${name}-${Date.now()}-${process.pid}`);
    try {
      renameSync(join(cache, name), target);
      trash.push(target);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  removeInBackground(trash);
}

function retire(cache, key) {
  try {
    discard(cache, [key]);
  } catch {
    return;
  }
}

function isHeld(claim) {
  try {
    return (
      Date.now() - lstatSync(claim).mtimeMs < CLAIM_LIFETIME &&
      isAlive(Number(readlinkSync(claim)))
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return false;
  }
}

function releaseClaim(claim) {
  try {
    unlinkSync(claim);
  } catch {
    return;
  }
}

function claimPublish(cache, key) {
  const prefix = `.claim-${key}-`;
  const earlier = readdirSync(cache)
    .filter((name) => name.startsWith(prefix))
    .map((name) => Number(name.slice(prefix.length)));
  const latest = Math.max(0, ...earlier);
  if (latest > 0 && isHeld(join(cache, `${prefix}${latest}`))) return null;
  const claim = join(cache, `${prefix}${latest + 1}`);
  try {
    symlinkSync(String(process.pid), claim);
  } catch (error) {
    if (error.code === "EEXIST") return null;
    throw error;
  }
  for (const generation of earlier) {
    releaseClaim(join(cache, `${prefix}${generation}`));
  }
  return claim;
}

async function publish(expected) {
  const key = cacheKey();
  if (key !== expected) {
    throw new Error(
      "publish refused: the cache key changed during the install",
    );
  }
  const cache = cacheDirectory();
  mkdirSync(cache, { recursive: true });
  sweep(cache);
  const entry = join(cache, key);
  const alreadyCached = () => {
    if (!existsSync(entry)) return false;
    console.error(`[nm-cache] already cached ${key}`);
    return true;
  };
  if (alreadyCached()) return;
  const claim = claimPublish(cache, key);
  if (!claim) {
    console.error(`[nm-cache] another setup is publishing ${key}`);
    return;
  }
  try {
    if (!alreadyCached()) await publishEntry(cache, key);
  } finally {
    releaseClaim(claim);
  }
}

async function publishEntry(cache, key) {
  const entry = join(cache, key);
  const directories = moduleDirectories();
  if (!directories.includes("node_modules")) {
    throw new Error("publish failed: there is no root node_modules");
  }
  if (directories.some((path) => !lstatSync(join(root, path)).isDirectory())) {
    throw new Error("publish failed: a node_modules is not a directory");
  }
  const dangling = danglingDependency(directories);
  if (dangling) {
    throw new Error(`publish failed: ${dangling} is a dangling link`);
  }
  const temporary = join(cache, `.tmp-${key}-${process.pid}`);
  try {
    const tree = join(temporary, "tree");
    const jobs = cloneJobs(directories);
    mkdirSync(join(tree, "node_modules"), { recursive: true });
    await cloneAll(root, tree, jobs);
    const launchers = directories
      .flatMap((path) => launcherFiles(tree, path))
      .filter((path) => rewrite(join(tree, path), root, PLACEHOLDER));
    if (launchers.length === 0) {
      throw new Error("publish failed: no launchers name this worktree");
    }
    writeList(join(temporary, "directories.json"), directories);
    writeList(join(temporary, "jobs.json"), jobs);
    writeList(join(temporary, "launchers.json"), launchers);
    writeList(join(temporary, "digest.json"), [
      listsDigest([directories, jobs, launchers]),
    ]);
    const now = new Date();
    utimesSync(temporary, now, now);
    try {
      renameSync(temporary, entry);
    } catch (error) {
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
      console.error(`[nm-cache] another setup published ${key} first`);
      return;
    }
  } finally {
    retire(cache, basename(temporary));
  }
  evict(cache);
  console.error(`[nm-cache] published ${key}`);
}

const [command, argument] = process.argv.slice(2);

try {
  if (command === "key") console.log(cacheKey());
  else if (command === "restore") await restore();
  else if (command === "clean") removeIncompleteRestore();
  else if (command === "finish") {
    rmSync(join(root, "node_modules", MARKER), { force: true });
  } else if (command === "publish" && argument) await publish(argument);
  else
    throw new Error(
      "usage: node-modules-cache.mjs restore|clean|finish|publish <key>|key",
    );
} catch (error) {
  console.error(
    `[nm-cache] ${String(error.message).replace(/\s*\n\s*/g, " ")}`,
  );
  process.exitCode = 1;
}
