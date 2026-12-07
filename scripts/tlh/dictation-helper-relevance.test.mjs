import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
const WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/tlh-ci.yml");
const STEP_NAME = "Decide whether this change involves the dictation helper";
const MISSING_COMMIT = "0123456789abcdef0123456789abcdef01234567";

const tempRoots = [];

after(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

function gitStatus(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" }).status;
}

function hasCommit(cwd, sha) {
  return gitStatus(cwd, "cat-file", "-e", `${sha}^{commit}`) === 0;
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed in ${cwd}: ${result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
}

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "dictation-relevance-"));
  tempRoots.push(root);
  return root;
}

function relevanceStepScript() {
  const lines = readFileSync(WORKFLOW_PATH, "utf8").split("\n");
  const stepStart = lines.indexOf(`      - name: ${STEP_NAME}`);
  assert.notEqual(stepStart, -1, `${STEP_NAME} step is missing`);
  const runStart = lines.indexOf("        run: |", stepStart);
  assert.notEqual(runStart, -1, `${STEP_NAME} step has no run script`);
  const body = [];
  for (const line of lines.slice(runStart + 1)) {
    if (line !== "" && !line.startsWith("          ")) break;
    body.push(line.replace(/^ {10}/, ""));
  }
  const script = body.join("\n").trimEnd();
  assert.match(script, /decide\(\)/, "relevance script lost its decide helper");
  return script;
}

const script = relevanceStepScript();

function relevantPaths() {
  const prefix = "          RELEVANT_PATHS: ";
  const line = readFileSync(WORKFLOW_PATH, "utf8")
    .split("\n")
    .find((entry) => entry.startsWith(prefix));
  assert.ok(line, "RELEVANT_PATHS is missing from the relevance step");
  return JSON.parse(line.slice(prefix.length));
}

const RELEVANT_PATHS = relevantPaths();

function decide({ cwd, event, before = "" }) {
  const outputPath = join(cwd, `.github-output-${Date.now()}-${Math.random()}`);
  writeFileSync(outputPath, "");
  const result = spawnSync("bash", ["-c", script], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      EVENT_NAME: event,
      BEFORE_SHA: before,
      RELEVANT_PATHS,
      GITHUB_OUTPUT: outputPath,
    },
  });
  assert.equal(
    result.status,
    0,
    `relevance step failed: ${result.stdout}${result.stderr}`,
  );
  const output = readFileSync(outputPath, "utf8");
  const match = /^relevant=(true|false)$/m.exec(output);
  assert.ok(match, `relevance step recorded no output: ${output}`);
  return match[1] === "true";
}

function initRepo() {
  const repo = join(tempRoot(), "repo");
  git(tempRoot(), "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.email", "ci@example.com");
  git(repo, "config", "user.name", "CI");
  git(repo, "config", "commit.gpgsign", "false");
  return repo;
}

function commit(repo, path, contents, message) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), contents);
  git(repo, "add", path);
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

function writeReadme(repo) {
  writeFileSync(join(repo, "README.md"), "# fixture\n");
}

void describe("dictation helper relevance step", () => {
  void it("diffs a pull request merge commit against its first parent", () => {
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");
    git(repo, "checkout", "-q", "-b", "pr");
    commit(repo, "docs/other.md", "docs only\n", "docs change");
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--no-ff", "pr", "-m", "merge pr");

    assert.equal(decide({ cwd: repo, event: "pull_request" }), false);
  });

  void it("reports a pull request that touches the plugin as relevant", () => {
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");
    git(repo, "checkout", "-q", "-b", "pr");
    commit(repo, "plugins/dictation/package.json", "{}\n", "plugin change");
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--no-ff", "pr", "-m", "merge pr");

    assert.equal(decide({ cwd: repo, event: "pull_request" }), true);
  });

  void it("builds the helper when the root Turbo config changes", () => {
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");
    git(repo, "checkout", "-q", "-b", "pr");
    commit(repo, "turbo.json", "{}\n", "turbo change");
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--no-ff", "pr", "-m", "merge pr");

    assert.equal(decide({ cwd: repo, event: "pull_request" }), true);
  });

  void it("builds the helper when a shared setup action changes", () => {
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");
    git(repo, "checkout", "-q", "-b", "pr");
    commit(
      repo,
      ".github/actions/setup-workspace-tools/action.yml",
      "name: setup\n",
      "action change",
    );
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--no-ff", "pr", "-m", "merge pr");

    assert.equal(decide({ cwd: repo, event: "pull_request" }), true);
  });

  void it("ignores a package-local Turbo config and unrelated actions paths", () => {
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");
    git(repo, "checkout", "-q", "-b", "pr");
    commit(repo, "apps/app/turbo.json", "{}\n", "package turbo change");
    commit(
      repo,
      "packages/domain/turbo.json.bak",
      "{}\n",
      "package turbo backup",
    );
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--no-ff", "pr", "-m", "merge pr");

    assert.equal(decide({ cwd: repo, event: "pull_request" }), false);
  });

  void it("fetches a push base commit that the clone does not contain", () => {
    const origin = join(tempRoot(), "origin.git");
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");
    const base = git(repo, "rev-parse", "HEAD");
    commit(repo, "docs/other.md", "docs only\n", "docs change");
    git(tempRoot(), "clone", "-q", "--bare", repo, origin);
    git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");

    const shallow = join(tempRoot(), "shallow");
    git(tempRoot(), "clone", "-q", "--depth=1", `file://${origin}`, shallow);
    assert.equal(hasCommit(shallow, base), false);

    assert.equal(decide({ cwd: shallow, event: "push", before: base }), false);
  });

  void it("treats a push whose base commit cannot be fetched as relevant", () => {
    const origin = join(tempRoot(), "origin.git");
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");
    commit(repo, "docs/other.md", "docs only\n", "docs change");
    git(tempRoot(), "clone", "-q", "--bare", repo, origin);

    const shallow = join(tempRoot(), "shallow");
    git(tempRoot(), "clone", "-q", "--depth=2", `file://${origin}`, shallow);
    assert.equal(hasCommit(shallow, git(shallow, "rev-parse", "HEAD^")), true);

    assert.equal(
      decide({ cwd: shallow, event: "push", before: MISSING_COMMIT }),
      true,
    );
  });

  void it("builds the helper when a workflow dispatch has no base commit", () => {
    const repo = initRepo();
    writeReadme(repo);
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "base");

    assert.equal(decide({ cwd: repo, event: "workflow_dispatch" }), true);
  });
});
