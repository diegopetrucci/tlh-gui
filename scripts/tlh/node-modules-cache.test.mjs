import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "node-modules-cache.mjs",
);
const HOOK = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../.bb-env-setup.sh",
);
const MARKER = "node_modules/.tlh-restore-incomplete";
const STAMP = "node_modules/.bb-env-setup-install-hash";
const CLONE_SKIP =
  process.platform === "darwin" ? false : "clonefileat needs macOS APFS";

const tempRoots = [];

after(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
});

const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(npm_config_|pnpm_config_|git_)|^NODE_ENV$/i.test(name),
  ),
);
Object.assign(environment, {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});

function preload(source) {
  return ["--import", `data:text/javascript,${encodeURIComponent(source)}`];
}

const platform = (name) =>
  preload(`Object.defineProperty(process, "platform", { value: "${name}" });`);

const patchBuiltin = (module, name, replacement) =>
  preload(`
    import target from "node:${module}";
    import { syncBuiltinESMExports } from "node:module";
    const original = target.${name};
    target.${name} = ${replacement};
    syncBuiltinESMExports();
  `);

const beforeRename = (statement) =>
  preload(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (from.includes("/.tmp-") && !to.includes("/.trash-")) {
        ${statement}
      }
      return rename(from, to);
    };
    syncBuiltinESMExports();
  `);

function run(cwd, args, { env = {}, node = [] } = {}) {
  return spawnSync(process.execPath, [...node, SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...environment, ...env },
  });
}

function git(cwd, ...args) {
  execFileSync("git", args, { cwd, env: environment, stdio: "pipe" });
}

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function fixture() {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "nm-cache-")));
  tempRoots.push(temp);
  const root = join(temp, "main");
  mkdirSync(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  write(root, ".gitignore", "node_modules\n");
  write(root, ".npmrc", "strict-peer-dependencies=false\n");
  write(root, "package.json", '{"scripts":{"prepare":"true"}}\n');
  write(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
  write(root, "pnpm-workspace.yaml", 'packages:\n  - "packages/*"\n');
  write(root, "packages/a/package.json", '{"name":"a"}\n');
  write(root, "patches/dep.patch", "patch\n");
  write(root, "src/index.js", "export {};\n");
  git(root, "add", ".");
  git(root, "commit", "--quiet", "--message=fixture");
  return { temp, root };
}

function worktree({ temp, root }, name) {
  const path = join(temp, name);
  git(root, "worktree", "add", "--quiet", "--detach", path);
  return path;
}

function install(root) {
  const launcher = `#!/bin/sh\nexport NODE_PATH="${root}/node_modules/.pnpm/node_modules:${root}/node_modules"\n`;
  write(root, "node_modules/.pnpm/dep@1/node_modules/dep/index.js", "dep\n");
  write(root, "node_modules/.pnpm/other@1/node_modules/other/index.js", "o\n");
  write(root, "node_modules/.pnpm/dep@1/node_modules/.bin/nested", launcher);
  write(root, "node_modules/.pnpm/lock.yaml", "lock\n");
  write(root, "node_modules/.bin/tool", launcher);
  chmodSync(join(root, "node_modules/.bin/tool"), 0o755);
  symlinkSync("tool", join(root, "node_modules/.bin/alias"));
  symlinkSync(".pnpm/dep@1/node_modules/dep", join(root, "node_modules/dep"));
  write(root, "packages/a/node_modules/.bin/tool", launcher);
  write(root, "node_modules/.modules.yaml", "modules\n");
  write(root, STAMP, "stamp\n");
}

function snapshot(root) {
  const entries = {};
  const visit = (path) => {
    const full = join(root, path);
    const stats = lstatSync(full);
    if (stats.isSymbolicLink()) entries[path] = `link:${readlinkSync(full)}`;
    else if (stats.isDirectory()) {
      entries[path] = "directory";
      for (const name of readdirSync(full)) visit(`${path}/${name}`);
    } else {
      const content = readFileSync(full, "utf8").replaceAll(root, "<root>");
      entries[path] = `${stats.mode & 0o777}:${content}`;
    }
  };
  for (const path of ["node_modules", "packages/a/node_modules"]) visit(path);
  delete entries[STAMP];
  delete entries[MARKER];
  return entries;
}

function dropListed(entry, list, dropped) {
  const path = join(entry, list);
  const items = JSON.parse(readFileSync(path, "utf8"));
  assert.ok(items.includes(dropped));
  writeFileSync(path, JSON.stringify(items.filter((item) => item !== dropped)));
}

function assertNoModules(root) {
  assert.equal(existsSync(join(root, "node_modules")), false);
  assert.equal(existsSync(join(root, "packages/a/node_modules")), false);
}

function assertFailure(result, pattern) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
  assert.match(result.stderr, /^\[nm-cache\] [^\n]*\n$/);
}

function assertSuccess(result) {
  assert.equal(result.status, 0, result.stderr);
}

function keyOf(root, options) {
  const result = run(root, ["key"], options);
  assertSuccess(result);
  return result.stdout.trim();
}

const cacheOf = (root) => join(root, ".git/bb-cache/node-modules");
const listCache = (root) =>
  existsSync(cacheOf(root)) ? readdirSync(cacheOf(root)).sort() : [];
const entries = (root) =>
  listCache(root).filter((name) => !name.startsWith("."));

function publish(root, options) {
  const key = keyOf(root);
  assertSuccess(run(root, ["publish", key], options));
  return key;
}

const gates = (claiming) =>
  preload(`
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const stop = (stage) => {
    fs.writeSync(3, stage + "\\n");
    fs.readSync(4, Buffer.alloc(1));
  };
  const symlink = fs.symlinkSync;
  fs.symlinkSync = (target, path, ...rest) => {
    if (${claiming} && String(path).includes("/.claim-")) stop("claiming");
    return symlink(target, path, ...rest);
  };
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (from.includes("/.tmp-") && !to.includes("/.trash-")) stop("cloned");
    return rename(from, to);
  };
  syncBuiltinESMExports();
`);

function gatedPublish(cwd, key, { claiming = false } = {}) {
  const child = spawn(
    process.execPath,
    [...gates(claiming), SCRIPT, "publish", key],
    {
      cwd,
      env: environment,
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    },
  );
  const stages = [];
  let waiting = () => {};
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.stdio[3].on("data", (chunk) => {
    stages.push(...String(chunk).split("\n").filter(Boolean));
    waiting();
  });
  child.stdio[4].on("error", () => {});
  const closed = new Promise((resolve) => {
    child.on("close", (status) => {
      resolve({ status, stderr });
      waiting();
    });
  });
  const reaches = (stage) =>
    new Promise((resolve) => {
      waiting = () => {
        if (stages.includes(stage) || stages.includes("cloned")) resolve(true);
        else if (child.exitCode !== null || child.signalCode !== null) {
          resolve(false);
        }
      };
      waiting();
    });
  const release = () => child.stdio[4].write("x");
  return { child, closed, reaches, release };
}

async function holdPublish(cwd, key) {
  const publisher = gatedPublish(cwd, key);
  assert.equal(await publisher.reaches("cloned"), true);
  return publisher;
}

const noClone = patchBuiltin(
  "child_process",
  "spawn",
  `(command, ...rest) => {
    if (command === "/usr/bin/perl") throw new Error("cloned");
    return original(command, ...rest);
  }`,
);

const noDelete = patchBuiltin(
  "child_process",
  "spawn",
  `(command, ...rest) =>
    original(command === "/bin/rm" ? "/usr/bin/true" : command, ...rest)`,
);

function assertSkipped(result) {
  assertSuccess(result);
  assert.match(
    result.stderr,
    /^\[nm-cache\] another setup is publishing [0-9a-f]{64}\n$/,
  );
}

async function until(condition) {
  const deadline = Date.now() + 60_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "condition was not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

void describe("key and bypass", () => {
  const darwin = { node: platform("darwin") };

  void it("changes with install inputs and not with sources", () => {
    const { root } = fixture();
    const initial = keyOf(root, darwin);
    assert.match(initial, /^[0-9a-f]{64}$/);
    write(root, "src/index.js", "export const changed = 1;\n");
    assert.equal(keyOf(root, darwin), initial);
    const seen = new Set([initial]);
    for (const [path, content] of [
      ["pnpm-lock.yaml", "lockfileVersion: '10.0'\n"],
      ["packages/a/package.json", '{"name":"b"}\n'],
      ["patches/dep.patch", "changed\n"],
      [".npmrc", "hoist=false\n"],
    ]) {
      write(root, path, content);
      const key = keyOf(root, darwin);
      assert.equal(seen.has(key), false, `${path} did not change the key`);
      seen.add(key);
    }
    rmSync(join(root, ".npmrc"));
    assert.equal(seen.has(keyOf(root, darwin)), false);
  });

  void it("includes untracked inputs and excludes ignored ones", () => {
    const { root } = fixture();
    const initial = keyOf(root, darwin);
    write(root, ".git/info/exclude", "ignored/\n");
    write(root, "ignored/package.json", '{"scripts":{"postinstall":"true"}}\n');
    assert.equal(keyOf(root, darwin), initial);
    write(root, "packages/new/package.json", '{"name":"new"}\n');
    assert.notEqual(keyOf(root, darwin), initial);
  });

  void it("bypasses for install scripts in an untracked package", () => {
    const { root } = fixture();
    write(
      root,
      "packages/new/package.json",
      '{"scripts":{"postinstall":"true"}}\n',
    );
    assertFailure(
      run(root, ["key"], darwin),
      /packages\/new\/package\.json has install scripts/,
    );
  });

  for (const script of [
    "preinstall",
    "install",
    "postinstall",
    "pnpm:devPreinstall",
    "preprepare",
    "postprepare",
  ]) {
    void it(`bypasses when the root package declares ${script}`, () => {
      const { root } = fixture();
      write(
        root,
        "package.json",
        JSON.stringify({ scripts: { prepare: "true", [script]: "true" } }),
      );
      assertFailure(
        run(root, ["key"], darwin),
        /: package\.json has install scripts/,
      );
    });
  }

  void it("bypasses when an input resolves outside its path", () => {
    const { temp, root } = fixture();
    write(temp, "other/package.json", '{"name":"a"}\n');
    rmSync(join(root, "packages/a"), { recursive: true });
    symlinkSync(join(temp, "other"), join(root, "packages/a"));
    assertFailure(
      run(root, ["key"], darwin),
      /packages\/a\/package\.json is behind a symlink/,
    );
  });

  const unlisted = [
    [
      "is a symlink",
      ({ temp, root }) => {
        write(temp, "elsewhere/package.json", '{"name":"extra"}\n');
        symlinkSync(join(temp, "elsewhere"), join(root, "packages/extra"));
      },
      /packages\/extra\/package\.json is behind a symlink/,
    ],
    [
      "is ignored by git",
      ({ root }) => {
        write(root, ".git/info/exclude", "dist/\n");
        write(root, "packages/dist/package.json", '{"name":"dist"}\n');
      },
      /packages\/dist\/package\.json is not a git-listed input/,
    ],
    [
      "is a nested checkout",
      ({ root }) => {
        write(root, "packages/inner/package.json", '{"name":"inner"}\n');
        git(join(root, "packages/inner"), "init", "--quiet");
      },
      /packages\/inner\/package\.json is not a git-listed input/,
    ],
    [
      "has a package.yaml",
      ({ root }) => write(root, "packages/yaml/package.yaml", "name: yaml\n"),
      /packages\/yaml\/package\.yaml is not a git-listed input/,
    ],
  ];
  for (const [name, arrange, pattern] of unlisted) {
    void it(`bypasses when a workspace package ${name}`, () => {
      const repository = fixture();
      arrange(repository);
      assertFailure(run(repository.root, ["key"], darwin), pattern);
    });
  }

  void it("honours a negated workspace pattern", () => {
    const { root } = fixture();
    write(
      root,
      "pnpm-workspace.yaml",
      "packages:\n  # comment\n  - \"packages/*\"\n  - '!**/.staged-*'\n\nallowed: true\n",
    );
    write(root, ".git/info/exclude", ".staged-*\n");
    write(root, "packages/.staged-1/package.json", '{"name":"staged"}\n');
    keyOf(root, darwin);
  });

  for (const workspace of [
    'packages:\n  - "packages/**"\n',
    'packages:\n  - "packages/a*"\n',
    'packages:\n  - "{packages,apps}/*"\n',
    'packages:\n  - "packages/*"\n  - "!packages/a"\n',
    'packages:\n  - "../other"\n',
    'packages: ["packages/*"]\n',
    "packages:\n  - &first packages/*\n",
    "catalog: {}\n",
  ]) {
    void it(`bypasses for the workspace file ${JSON.stringify(workspace)}`, () => {
      const { root } = fixture();
      write(root, "pnpm-workspace.yaml", workspace);
      assertFailure(
        run(root, ["key"], darwin),
        /unsupported workspace pattern|cannot read pnpm-workspace\.yaml/,
      );
    });
  }

  void it("leaves the modules of a nested checkout alone when cleaning", () => {
    const { root } = fixture();
    write(root, MARKER, "");
    write(root, "packages/a/node_modules/x", "x\n");
    write(root, "nested/inner/.git", "gitdir: elsewhere\n");
    write(root, "nested/inner/node_modules/keep", "keep\n");
    assertSuccess(run(root, ["clean"]));
    assertNoModules(root);
    assert.equal(
      existsSync(join(root, "nested/inner/node_modules/keep")),
      true,
    );
  });

  const bypasses = [
    ["another platform", { node: platform("linux") }, /platform/],
    ["NODE_ENV=production", { env: { NODE_ENV: "production" } }, /NODE_ENV/],
    [
      "an npm_config override",
      { env: { npm_config_node_linker: "hoisted" } },
      /npm_config_node_linker is set/,
    ],
    [
      "a pnpm_config override",
      { env: { pnpm_config_store_dir: "/elsewhere" } },
      /pnpm_config_store_dir is set/,
    ],
  ];
  for (const [name, options, pattern] of bypasses) {
    void it(`bypasses for ${name}`, () => {
      const { root } = fixture();
      const settings = { ...darwin, ...options };
      for (const args of [["key"], ["restore"], ["publish", "anything"]]) {
        assertFailure(run(root, args, settings), pattern);
      }
      assert.deepEqual(listCache(root), []);
      assert.equal(existsSync(join(root, "node_modules")), false);
    });
  }

  void it("allows the user agent and registry variables", () => {
    const { root } = fixture();
    keyOf(root, {
      ...darwin,
      env: {
        npm_config_user_agent: "pnpm",
        npm_config_registry: "https://registry.example.com",
      },
    });
  });

  void it("bypasses when git config turns the cache off", () => {
    const { root } = fixture();
    git(root, "config", "tlh.nodeModulesCache", "false");
    assertFailure(run(root, ["key"], darwin), /tlh\.nodeModulesCache is false/);
    git(root, "config", "tlh.nodeModulesCache", "true");
    keyOf(root, darwin);
  });

  void it("bypasses for install scripts in packages/templates", () => {
    const { root } = fixture();
    write(
      root,
      "packages/templates/package.json",
      '{"scripts":{"postinstall":"true"}}\n',
    );
    git(root, "add", ".");
    assertFailure(
      run(root, ["key"], darwin),
      /packages\/templates\/package\.json has install scripts/,
    );
  });

  for (const script of ["preinstall", "install", "postinstall", "prepare"]) {
    void it(`bypasses when a workspace package declares ${script}`, () => {
      const { root } = fixture();
      write(
        root,
        "packages/a/package.json",
        JSON.stringify({ scripts: { [script]: "true" } }),
      );
      assertFailure(
        run(root, ["key"], darwin),
        /packages\/a\/package\.json has install scripts/,
      );
    });
  }
});

void describe("cache", { skip: CLONE_SKIP }, () => {
  void it("restores an identical tree that points at the new worktree", () => {
    const repository = fixture();
    const { root } = repository;
    install(root);
    const expected = snapshot(root);
    const key = publish(root);
    assert.deepEqual(snapshot(root), expected);
    const target = worktree(repository, "next");
    assertSuccess(run(target, ["restore"]));
    assert.deepEqual(snapshot(target), expected);
    for (const path of [
      "node_modules/.bin/tool",
      "packages/a/node_modules/.bin/tool",
      "node_modules/.pnpm/dep@1/node_modules/.bin/nested",
    ]) {
      const content = readFileSync(join(target, path), "utf8");
      assert.ok(content.includes(`${target}/node_modules`), path);
      assert.equal(content.includes(root), false, path);
    }
    assert.equal(existsSync(join(target, STAMP)), false);
    assert.equal(existsSync(join(target, MARKER)), true);
    assertSuccess(run(target, ["finish"]));
    assert.equal(existsSync(join(target, MARKER)), false);

    write(target, "node_modules/.pnpm/dep@1/node_modules/dep/index.js", "x\n");
    assert.equal(
      readFileSync(
        join(
          cacheOf(root),
          key,
          "tree/node_modules/.pnpm/dep@1/node_modules/dep/index.js",
        ),
        "utf8",
      ),
      "dep\n",
    );
  });

  void it("fails without node_modules when nothing is cached", () => {
    const { root } = fixture();
    assertFailure(run(root, ["restore"]), /miss/);
    assertNoModules(root);
  });

  const damages = [
    [
      "lost a package",
      (entry) =>
        rmSync(join(entry, "tree/node_modules/.pnpm/other@1"), {
          recursive: true,
        }),
      /does not match the cached tree/,
    ],
    [
      "has a file that cannot be cloned",
      (entry) =>
        chmodSync(join(entry, "tree/node_modules/.pnpm/lock.yaml"), 0o000),
      /clone/,
    ],
    [
      "has a launcher without the placeholder",
      (entry) => write(entry, "tree/node_modules/.bin/tool", "#!/bin/sh\n"),
      /placeholder/,
    ],
    [
      "has an unparsable jobs.json",
      (entry) => write(entry, "jobs.json", "["),
      /JSON/,
    ],
    [
      "has a jobs.json that is not a list",
      (entry) => write(entry, "jobs.json", "{}"),
      /jobs\.json is not a list/,
    ],
    [
      "has no launchers.json",
      (entry) => rmSync(join(entry, "launchers.json")),
      /launchers\.json/,
    ],
    [
      "has an incomplete jobs.json",
      (entry) => write(entry, "jobs.json", "[]"),
      /does not match the cached tree/,
    ],
    [
      "has a jobs.json that lost a package",
      (entry) => dropListed(entry, "jobs.json", "node_modules/.pnpm/other@1"),
      /does not match the cached tree/,
    ],
    [
      "has a launchers.json that lost a launcher",
      (entry) => dropListed(entry, "launchers.json", "node_modules/.bin/tool"),
      /saved lists changed/,
    ],
    [
      "has a directories.json that lost a directory",
      (entry) =>
        dropListed(entry, "directories.json", "packages/a/node_modules"),
      /saved lists changed/,
    ],
    [
      "lost a workspace node_modules from both lists",
      (entry) => {
        dropListed(entry, "jobs.json", "packages/a/node_modules");
        write(entry, "directories.json", '["node_modules"]');
        write(
          entry,
          "launchers.json",
          JSON.stringify(["node_modules/.bin/tool"]),
        );
      },
      /does not match the cached tree/,
    ],
  ];
  for (const [name, damage, pattern] of damages) {
    void it(`retires an entry that ${name} so it can be replaced`, async () => {
      const repository = fixture();
      const { root } = repository;
      install(root);
      const expected = snapshot(root);
      const key = publish(root);
      damage(join(cacheOf(root), key));
      const target = worktree(repository, "next");
      assertFailure(run(target, ["restore"]), pattern);
      assertNoModules(target);
      assert.deepEqual(entries(root), []);
      await until(() => listCache(root).length === 0);
      publish(root);
      assertSuccess(run(target, ["restore"]));
      assert.deepEqual(snapshot(target), expected);
    });
  }

  void it("reports the original failure when retiring fails", () => {
    const repository = fixture();
    install(repository.root);
    const key = publish(repository.root);
    write(join(cacheOf(repository.root), key), "jobs.json", "{}");
    const target = worktree(repository, "next");
    const result = run(target, ["restore"], {
      node: patchBuiltin(
        "fs",
        "renameSync",
        `() => { throw Object.assign(new Error("denied"), { code: "EACCES" }); }`,
      ),
    });
    assertFailure(result, /jobs\.json is not a list/);
    assertNoModules(target);
    assert.deepEqual(entries(repository.root), [key]);
  });

  const environmentFailures = [
    [
      "the worktree is on another device",
      patchBuiltin(
        "fs",
        "statSync",
        `(path, ...rest) => {
          const stats = original(path, ...rest);
          if (String(path).includes("bb-cache")) stats.dev += 1;
          return stats;
        }`,
      ),
      /different device/,
    ],
    [
      "perl cannot be started",
      patchBuiltin(
        "child_process",
        "spawn",
        `(command, ...rest) =>
          original(command === "/usr/bin/perl" ? "/missing/perl" : command, ...rest)`,
      ),
      /cannot run perl \(ENOENT\)/,
    ],
  ];
  for (const [name, node, pattern] of environmentFailures) {
    void it(`keeps the entry when ${name}`, () => {
      const repository = fixture();
      install(repository.root);
      const key = publish(repository.root);
      const target = worktree(repository, "next");
      assertFailure(run(target, ["restore"], { node }), pattern);
      assertNoModules(target);
      assert.deepEqual(entries(repository.root), [key]);
    });
  }

  void it("recovers from an interrupted restore", () => {
    const repository = fixture();
    install(repository.root);
    const expected = snapshot(repository.root);
    publish(repository.root);
    const target = worktree(repository, "next");
    write(target, MARKER, "");
    write(target, "node_modules/.pnpm/partial/file", "partial\n");
    write(target, "packages/a/node_modules/partial", "partial\n");
    assertSuccess(run(target, ["restore"]));
    assert.deepEqual(snapshot(target), expected);
  });

  void it("leaves an existing node_modules alone", () => {
    const repository = fixture();
    install(repository.root);
    const key = publish(repository.root);
    for (const path of ["node_modules", "packages/a/node_modules"]) {
      const target = worktree(repository, `next-${path.length}`);
      write(target, `${path}/mine`, "mine\n");
      assertFailure(run(target, ["restore"]), /already present/);
      assert.deepEqual(readdirSync(join(target, path)), ["mine"]);
    }
    assert.deepEqual(entries(repository.root), [key]);
  });

  void it("prints the key only when publishing would be right", () => {
    const repository = fixture();
    const { root } = repository;
    const key = keyOf(root);
    assert.equal(run(root, ["restore"]).stdout, `${key}\n`);
    install(root);
    assert.equal(run(root, ["restore"]).stdout, "");
    publish(root);
    const target = worktree(repository, "next");
    assert.equal(run(target, ["restore"]).stdout, "");
    assertSuccess(run(target, ["clean"]));
    assertNoModules(target);
    writeFileSync(join(cacheOf(root), key, "jobs.json"), "broken");
    const retired = run(target, ["restore"]);
    assert.notEqual(retired.status, 0);
    assert.equal(retired.stdout, `${key}\n`);
    assert.deepEqual(entries(root), []);
  });

  for (const link of [
    "node_modules/gone",
    "node_modules/@s/gone",
    "packages/a/node_modules/gone",
    "node_modules/.pnpm/dep@1/node_modules/gone",
    "node_modules/.pnpm/dep@1/node_modules/@s/gone",
    "node_modules/.pnpm/node_modules/@s/gone",
  ]) {
    void it(`refuses to publish a dangling ${link}`, () => {
      const { root } = fixture();
      install(root);
      mkdirSync(dirname(join(root, link)), { recursive: true });
      symlinkSync("nowhere", join(root, link));
      assertFailure(run(root, ["publish", keyOf(root)]), /dangling/);
      assert.deepEqual(entries(root), []);
    });
  }

  void it("never clones from a truncated job list", () => {
    const { root } = fixture();
    install(root);
    const truncate = patchBuiltin(
      "child_process",
      "spawn",
      `(command, ...rest) => {
        const child = original(command, ...rest);
        if (command === "/usr/bin/perl") {
          const end = child.stdin.end.bind(child.stdin);
          child.stdin.end = (data) => end(data.slice(0, -3));
        }
        return child;
      }`,
    );
    const result = run(root, ["publish", keyOf(root)], { node: truncate });
    assertFailure(result, /truncated/);
    assert.deepEqual(entries(root), []);
  });

  void it("clones workspace modules after the root ones", () => {
    const { root } = fixture();
    install(root);
    const key = publish(root);
    const jobs = JSON.parse(
      readFileSync(join(cacheOf(root), key, "jobs.json"), "utf8"),
    );
    assert.equal(jobs.at(-1), "packages/a/node_modules");
  });

  void it("clones nothing once the restore process is gone", () => {
    const repository = fixture();
    const { root } = repository;
    install(root);
    publish(root);
    const target = worktree(repository, "next");
    const orphan = patchBuiltin(
      "child_process",
      "spawn",
      `(command, args, options) => {
        if (command !== "/usr/bin/perl") {
          return original(command, args, options);
        }
        setImmediate(() => process.kill(process.pid, "SIGKILL"));
        return original(
          "/bin/sh",
          ["-c", 'cat <&3 >/dev/null; exec "$@"', "sh", command, ...args],
          { ...options, stdio: ["pipe", "inherit", "pipe", "pipe"] },
        );
      }`,
    );
    const result = run(target, ["restore"], { node: orphan });
    assert.equal(result.signal, "SIGKILL");
    assert.deepEqual(readdirSync(join(target, "node_modules")).sort(), [
      ".pnpm",
      ".tlh-restore-incomplete",
    ]);
    assert.deepEqual(readdirSync(join(target, "node_modules/.pnpm")), []);
    assert.equal(existsSync(join(target, "packages/a/node_modules")), false);
  });

  void it("never deletes paths named by a damaged entry", () => {
    const repository = fixture();
    const { root } = repository;
    install(root);
    const key = publish(root);
    const target = worktree(repository, "next");
    writeFileSync(
      join(cacheOf(root), key, "directories.json"),
      JSON.stringify(["../main/node_modules", "node_modules", "src/gone"]),
    );
    mkdirSync(join(target, "src"), { recursive: true });
    assert.notEqual(run(target, ["restore"]).status, 0);
    assert.equal(existsSync(join(root, "node_modules/dep")), true);
    assertNoModules(target);
  });

  void it("refuses to publish under a stale key", () => {
    const { root } = fixture();
    install(root);
    const key = keyOf(root);
    write(root, "pnpm-lock.yaml", "changed\n");
    assertFailure(run(root, ["publish", key]), /refused/);
    assert.deepEqual(entries(root), []);
  });

  void it("keeps one entry when publishes run concurrently", async () => {
    const { root } = fixture();
    install(root);
    const key = keyOf(root);
    const statuses = await Promise.all(
      Array.from(
        { length: 3 },
        () =>
          new Promise((resolve) => {
            spawn(process.execPath, [SCRIPT, "publish", key], {
              cwd: root,
              env: environment,
              stdio: "ignore",
            }).on("close", resolve);
          }),
      ),
    );
    assert.deepEqual(statuses, [0, 0, 0]);
    assert.deepEqual(listCache(root), [key]);
  });

  void it("discards its copy when another publish wins the rename", async () => {
    const { root } = fixture();
    install(root);
    const key = keyOf(root);
    const result = run(root, ["publish", key], {
      node: beforeRename(
        `fs.mkdirSync(to); fs.writeFileSync(to + "/winner", "");`,
      ),
    });
    assertSuccess(result);
    assert.match(result.stderr, /first/);
    assert.deepEqual(entries(root), [key]);
    assert.deepEqual(readdirSync(join(cacheOf(root), key)), ["winner"]);
    await until(() => listCache(root).length === 1);
  });

  const drops = [
    [
      "it loses the rename",
      beforeRename(`fs.mkdirSync(to); fs.writeFileSync(to + "/winner", "");`),
      0,
    ],
    [
      "it fails",
      beforeRename(`throw Object.assign(new Error("denied"), {
        code: "EACCES",
      });`),
      1,
    ],
  ];
  for (const [name, node, status] of drops) {
    void it(`leaves deleting its copy to the background when ${name}`, () => {
      const { root } = fixture();
      install(root);
      const key = keyOf(root);
      const result = run(root, ["publish", key], {
        node: [...node, ...noDelete],
      });
      assert.equal(result.status, status, result.stderr);
      const hidden = listCache(root).filter((item) => item.startsWith("."));
      assert.equal(hidden.length, 1, String(hidden));
      assert.ok(hidden[0].startsWith(`.trash-.tmp-${key}-`), hidden[0]);
      assert.ok(existsSync(join(cacheOf(root), hidden[0], "tree")));
    });
  }

  void it("skips only the key that a live publisher holds", async () => {
    const repository = fixture();
    const { root } = repository;
    install(root);
    const key = keyOf(root);
    const holder = await holdPublish(root, key);
    try {
      const second = worktree(repository, "second");
      install(second);
      assertSkipped(run(second, ["publish", key], { node: noClone }));
      assert.deepEqual(entries(root), []);
      write(second, "pnpm-lock.yaml", "other\n");
      const other = publish(second);
      assert.deepEqual(entries(root), [other]);
      holder.release();
      assert.equal((await holder.closed).status, 0);
      assert.deepEqual(listCache(root), [key, other].sort());
      assertSuccess(run(worktree(repository, "next"), ["restore"]));
    } finally {
      holder.child.kill("SIGKILL");
    }
  });

  const abandonments = [
    [
      "whose publisher was killed",
      async (holder) => {
        holder.child.kill("SIGKILL");
        await holder.closed;
      },
    ],
    [
      "that has expired",
      (_, root) => {
        const claims = listCache(root).filter((name) =>
          name.startsWith(".claim-"),
        );
        assert.equal(claims.length, 1);
        lutimesSync(join(cacheOf(root), claims[0]), 1000, 1000);
      },
    ],
  ];
  for (const [name, abandon] of abandonments) {
    void it(`is not blocked by a claim ${name}`, async () => {
      const { root } = fixture();
      install(root);
      const key = keyOf(root);
      const holder = await holdPublish(root, key);
      try {
        assertSkipped(run(root, ["publish", key], { node: noClone }));
        await abandon(holder, root);
        const result = run(root, ["publish", key]);
        assertSuccess(result);
        assert.match(result.stderr, /published/);
        assert.deepEqual(entries(root), [key]);
        assert.deepEqual(
          listCache(root).filter((item) => item.startsWith(".claim-")),
          [],
        );
      } finally {
        holder.child.kill("SIGKILL");
      }
    });
  }

  for (const [name, abandoned] of [
    ["", false],
    [" after a publisher was killed", true],
  ]) {
    void it(`clones once for simultaneous publishes${name}`, async () => {
      const repository = fixture();
      const { root } = repository;
      install(root);
      const expected = snapshot(root);
      const key = keyOf(root);
      if (abandoned) {
        const holder = await holdPublish(root, key);
        holder.child.kill("SIGKILL");
        await holder.closed;
      }
      const publishers = Array.from({ length: 3 }, () =>
        gatedPublish(root, key, { claiming: true }),
      );
      try {
        await Promise.all(publishers.map((item) => item.reaches("claiming")));
        publishers.forEach((item) => item.release());
        const cloned = await Promise.all(
          publishers.map((item) => item.reaches("cloned")),
        );
        assert.equal(cloned.filter(Boolean).length, 1);
        publishers.forEach((item) => item.release());
        for (const item of publishers) {
          assert.equal((await item.closed).status, 0);
        }
      } finally {
        publishers.forEach((item) => item.child.kill("SIGKILL"));
      }
      assert.deepEqual(entries(root), [key]);
      const target = worktree(repository, "next");
      assertSuccess(run(target, ["restore"]));
      assert.deepEqual(snapshot(target), expected);
    });
  }

  void it("leaves no usable entry when killed and sweeps it later", async () => {
    const repository = fixture();
    const { root } = repository;
    install(root);
    const key = keyOf(root);
    const killed = run(root, ["publish", key], {
      node: beforeRename(`process.kill(process.pid, "SIGKILL");`),
    });
    assert.equal(killed.signal, "SIGKILL");
    assert.deepEqual(entries(root), []);
    assert.equal(listCache(root).length, 2);
    assertFailure(run(worktree(repository, "next"), ["restore"]), /miss/);

    const running = `.tmp-other-${process.pid}`;
    mkdirSync(join(cacheOf(root), running));
    mkdirSync(join(cacheOf(root), ".trash-old"));
    publish(root);
    await until(() => listCache(root).length === 2);
    assert.deepEqual(listCache(root), [running, key]);
  });

  void it("keeps the two most recently used entries", async () => {
    const repository = fixture();
    const { root } = repository;
    install(root);
    const first = publish(root);
    write(root, "pnpm-lock.yaml", "second\n");
    const second = publish(root);
    utimesSync(join(cacheOf(root), first), 1000, 1000);
    utimesSync(join(cacheOf(root), second), 2000, 2000);
    assertSuccess(run(worktree(repository, "next"), ["restore"]));
    write(root, "pnpm-lock.yaml", "third\n");
    const third = publish(root);
    assert.deepEqual(entries(root), [first, third].sort());
    await until(() => listCache(root).length === 2);
  });
});

const FAKE_PNPM = `#!/bin/sh
echo "$*" >> "$FAKE_PNPM_LOG"
root="$(pwd -P)"
case "$1" in
install)
  mkdir -p node_modules/.pnpm/dep@1/node_modules/dep node_modules/.bin packages/a/node_modules/.bin
  echo dep > node_modules/.pnpm/dep@1/node_modules/dep/index.js
  printf '#!/bin/sh\\nexport NODE_PATH="%s/node_modules"\\n' "$root" > node_modules/.bin/tool
  cp node_modules/.bin/tool packages/a/node_modules/.bin/tool
  [ -z "\${FAKE_INSTALL_FAILS:-}" ] || exit 1
  ;;
run)
  if [ -n "\${FAKE_PREPARE_FAILS:-}" ]; then
    echo left > node_modules/.left-by-prepare
    exit 1
  fi
  grep -q "$root/node_modules" node_modules/.bin/tool || exit 1
  ;;
esac
`;

function hookFixture({ script = true } = {}) {
  const repository = fixture();
  const { temp, root } = repository;
  if (script) {
    write(root, "scripts/tlh/node-modules-cache.mjs", readFileSync(SCRIPT));
    git(root, "add", ".");
    git(root, "commit", "--quiet", "--message=script");
  }
  const bin = join(temp, "bin");
  write(temp, "bin/pnpm", FAKE_PNPM);
  chmodSync(join(bin, "pnpm"), 0o755);
  return { ...repository, bin, log: join(temp, "pnpm.log") };
}

function hookEnvironment(repository, env) {
  const path = [repository.bin, dirname(process.execPath), process.env.PATH];
  return {
    ...environment,
    PATH: path.join(":"),
    FAKE_PNPM_LOG: repository.log,
    ...env,
  };
}

function hook(repository, cwd, env = {}) {
  rmSync(repository.log, { force: true });
  const result = spawnSync("sh", [HOOK], {
    cwd,
    encoding: "utf8",
    env: hookEnvironment(repository, env),
  });
  assert.equal(result.status, 0, result.stderr);
  const calls = existsSync(repository.log)
    ? readFileSync(repository.log, "utf8").trim().split("\n")
    : [];
  return { ...result, calls };
}

function assertInstalled(root) {
  for (const path of [
    "node_modules/.bin/tool",
    "packages/a/node_modules/.bin/tool",
  ]) {
    assert.ok(
      readFileSync(join(root, path), "utf8").includes(`"${root}/node_modules"`),
      path,
    );
  }
  assert.equal(
    readFileSync(
      join(root, "node_modules/.pnpm/dep@1/node_modules/dep/index.js"),
      "utf8",
    ),
    "dep\n",
  );
  assert.equal(existsSync(join(root, MARKER)), false);
}

function assertStamped(repository, root) {
  assert.match(readFileSync(join(root, STAMP), "utf8"), /^[0-9a-f]{64}\n$/);
  const again = hook(repository, root);
  assert.deepEqual(again.calls, []);
  assert.match(again.stdout, /already matches/);
}

void describe("environment setup hook", () => {
  void it("installs as before when the script is missing", () => {
    const repository = hookFixture({ script: false });
    const { root } = repository;
    const result = hook(repository, root);
    assert.deepEqual(result.calls, ["install"]);
    assert.equal(result.stderr, "");
    assertInstalled(root);
    assertStamped(repository, root);
    assert.deepEqual(listCache(root), []);
  });

  const system = `/usr/bin:/bin`;
  const hasSystemNode = ["/usr/bin/node", "/bin/node"].some(existsSync);
  void it(
    "installs as before when node is not on PATH",
    { skip: hasSystemNode && "node is in a system directory" },
    () => {
      const repository = hookFixture();
      const { root } = repository;
      const result = hook(repository, root, {
        PATH: `${repository.bin}:${system}`,
      });
      assert.deepEqual(result.calls, ["install"]);
      assert.equal(result.stderr, "");
      assertInstalled(root);
      assert.deepEqual(listCache(root), []);
    },
  );

  void it("writes no stamp and publishes nothing when the install fails", () => {
    const repository = hookFixture();
    const { root } = repository;
    const result = hook(repository, root, { FAKE_INSTALL_FAILS: "1" });
    assert.deepEqual(result.calls, ["install"]);
    assert.match(result.stdout, /pnpm install failed/);
    assert.equal(existsSync(join(root, STAMP)), false);
    assert.deepEqual(listCache(root), []);
  });
});

void describe("environment setup hook cache", { skip: CLONE_SKIP }, () => {
  void it("publishes on a miss and reuses it in the next worktree", () => {
    const repository = hookFixture();
    const { root } = repository;
    const miss = hook(repository, root);
    assert.deepEqual(miss.calls, ["install"]);
    assert.match(miss.stderr, /published/);
    assertInstalled(root);
    assert.equal(entries(root).length, 1);
    assertStamped(repository, root);

    const target = worktree(repository, "next");
    const hit = hook(repository, target);
    assert.deepEqual(hit.calls, ["run prepare"]);
    assert.match(hit.stdout, /Used the node_modules cache/);
    assertInstalled(target);
    assertStamped(repository, target);
  });

  void it("falls back to one clean install when prepare fails", () => {
    const repository = hookFixture();
    const { root } = repository;
    hook(repository, root);
    const cached = entries(root);
    const target = worktree(repository, "next");
    const result = hook(repository, target, { FAKE_PREPARE_FAILS: "1" });
    assert.deepEqual(result.calls, ["run prepare", "install"]);
    assert.doesNotMatch(result.stderr, /published|already cached/);
    assert.equal(
      existsSync(join(target, "node_modules/.left-by-prepare")),
      false,
    );
    assertInstalled(target);
    assertStamped(repository, target);
    assert.deepEqual(entries(root), cached);
  });

  for (const path of ["node_modules", "packages/a/node_modules"]) {
    void it(`never publishes over a pre-existing ${path}`, () => {
      const repository = hookFixture();
      const { root } = repository;
      write(root, `${path}/mine`, "mine\n");
      const result = hook(repository, root);
      assert.deepEqual(result.calls, ["install"]);
      assert.equal(existsSync(join(root, path, "mine")), true);
      assertStamped(repository, root);
      assert.deepEqual(listCache(root), []);
    });
  }

  void it("writes the stamp when publish fails under inherited errexit", () => {
    const repository = hookFixture();
    const { root } = repository;
    write(
      repository.temp,
      "bin/pnpm",
      `${FAKE_PNPM}ln -s nowhere node_modules/gone\n`,
    );
    const result = hook(repository, root, { SHELLOPTS: "errexit" });
    assert.deepEqual(result.calls, ["install"]);
    assert.match(result.stderr, /dangling/);
    assert.match(result.stdout, /Warning: could not publish/);
    assert.match(readFileSync(join(root, STAMP), "utf8"), /^[0-9a-f]{64}\n$/);
    assert.deepEqual(entries(root), []);
  });

  void it("installs as before when git config turns the cache off", () => {
    const repository = hookFixture();
    const { root } = repository;
    hook(repository, root);
    const cached = listCache(root);
    git(root, "config", "tlh.nodeModulesCache", "false");
    const target = worktree(repository, "next");
    assert.deepEqual(hook(repository, target).calls, ["install"]);
    assertInstalled(target);
    assertStamped(repository, target);
    assert.deepEqual(listCache(root), cached);
  });

  const killRestore = (also = "") => ({
    NODE_OPTIONS: preload(`
      import fs from "node:fs";
      import path from "node:path";
      import { syncBuiltinESMExports } from "node:module";
      const write = fs.writeFileSync;
      fs.writeFileSync = (file, ...rest) => {
        write(file, ...rest);
        if (String(file).endsWith("/node_modules/.bin/tool")) {
          const modules = path.dirname(path.dirname(String(file)));
          write(modules + "/half-written", "");
          ${also}
          process.kill(process.pid, "SIGKILL");
        }
      };
      syncBuiltinESMExports();
    `).join("="),
  });

  void it("cleans up when only the restore process is killed", () => {
    const repository = hookFixture();
    const { root } = repository;
    hook(repository, root);
    const target = worktree(repository, "next");
    const result = hook(repository, target, killRestore());
    assert.deepEqual(result.calls, ["install"]);
    assert.equal(existsSync(join(target, "node_modules/half-written")), false);
    assertInstalled(target);
    assertStamped(repository, target);
  });

  void it("writes no stamp while an incomplete restore remains", () => {
    const repository = hookFixture();
    const { root } = repository;
    hook(repository, root);
    const cached = listCache(root);
    const target = worktree(repository, "next");
    const stuck = join(target, "node_modules/stuck");
    try {
      const result = hook(
        repository,
        target,
        killRestore(`
          fs.mkdirSync(modules + "/stuck");
          write(modules + "/stuck/file", "");
          fs.chmodSync(modules + "/stuck", 0o555);
        `),
      );
      assert.deepEqual(result.calls, ["install"]);
      assert.match(result.stdout, /Warning: could not remove/);
      assert.equal(existsSync(join(target, MARKER)), true);
      assert.equal(existsSync(join(target, STAMP)), false);
      assert.deepEqual(listCache(root), cached);
    } finally {
      chmodSync(stuck, 0o755);
    }
  });

  void it("never touches the modules behind a symlinked package", () => {
    const repository = hookFixture();
    const { root } = repository;
    hook(repository, root);
    const cached = listCache(root);
    const other = worktree(repository, "other");
    write(other, "packages/a/node_modules/keep", "keep\n");
    const target = worktree(repository, "next");
    rmSync(join(target, "packages/a"), { recursive: true });
    symlinkSync(join(other, "packages/a"), join(target, "packages/a"));
    const result = hook(repository, target);
    assert.deepEqual(result.calls, ["install"]);
    assert.match(result.stderr, /behind a symlink/);
    assert.equal(existsSync(join(other, "packages/a/node_modules/keep")), true);
    assert.deepEqual(listCache(root), cached);
  });

  void it("ends in a correct tree after a restore is killed", async () => {
    const repository = hookFixture();
    const { root } = repository;
    hook(repository, root);
    const target = worktree(repository, "next");
    const kill = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const write = fs.writeFileSync;
      fs.writeFileSync = (path, ...rest) => {
        write(path, ...rest);
        if (String(path).endsWith("/.bin/tool")) {
          fs.writeSync(3, "ready");
          fs.readFileSync(4);
          process.kill(process.pid, "SIGKILL");
        }
      };
      syncBuiltinESMExports();
    `;
    const signal = await new Promise((resolve) => {
      const shell = spawn("sh", [HOOK], {
        cwd: target,
        stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
        env: hookEnvironment(repository, {
          NODE_OPTIONS: preload(kill).join("="),
        }),
      });
      shell.stdio[3].once("data", () => shell.kill("SIGKILL"));
      shell.once("exit", () => shell.stdio[4].end());
      shell.on("close", (_, name) => resolve(name));
    });
    assert.equal(signal, "SIGKILL");
    assert.equal(existsSync(join(target, MARKER)), true);
    assert.equal(existsSync(join(target, STAMP)), false);
    write(target, "node_modules/half-written", "x\n");

    const rerun = hook(repository, target);
    assert.deepEqual(rerun.calls, ["run prepare"]);
    assert.equal(existsSync(join(target, "node_modules/half-written")), false);
    assertInstalled(target);
    assertStamped(repository, target);
  });
});
