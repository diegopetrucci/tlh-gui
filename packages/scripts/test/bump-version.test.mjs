import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { bumpVersion } from "../../../scripts/bump-version.mjs";
import { createRenameFailingFileSystem } from "./atomic-write-helpers.mjs";
import {
  deriveNightlyVersion,
  prepareNightlyVersion,
} from "../../../scripts/prepare-nightly-version.mjs";

const scriptPath = fileURLToPath(
  new URL("../../../scripts/bump-version.mjs", import.meta.url),
);
const testRoots = [];

function createPackageJson({ name, version }) {
  return `${JSON.stringify({ name, version, type: "module" }, null, 2)}\n`;
}

function createTestRepo({ bbAppVersion, desktopVersion }) {
  const repoRoot = mkdtempSync(join(tmpdir(), "bb-bump-version-"));
  testRoots.push(repoRoot);

  mkdirSync(join(repoRoot, "packages", "bb-app"), { recursive: true });
  mkdirSync(join(repoRoot, "apps", "desktop"), { recursive: true });
  writeFileSync(
    join(repoRoot, "packages", "bb-app", "package.json"),
    createPackageJson({ name: "bb-app", version: bbAppVersion }),
  );
  writeFileSync(
    join(repoRoot, "apps", "desktop", "package.json"),
    createPackageJson({ name: "@bb/desktop", version: desktopVersion }),
  );

  return repoRoot;
}

function readVersion(repoRoot, packagePath) {
  return JSON.parse(readFileSync(join(repoRoot, packagePath), "utf8")).version;
}

function readPackageContent(repoRoot, packagePath) {
  return readFileSync(join(repoRoot, packagePath), "utf8");
}

function runScript(repoRoot, args) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      BB_BUMP_VERSION_REPO_ROOT: repoRoot,
    },
  });
}

afterEach(() => {
  for (const testRoot of testRoots.splice(0)) {
    rmSync(testRoot, { force: true, recursive: true });
  }
});

describe("bump-version", () => {
  it("exits non-zero for an invalid version argument", () => {
    const repoRoot = createTestRepo({
      bbAppVersion: "0.0.6",
      desktopVersion: "0.0.6",
    });
    const result = runScript(repoRoot, ["not-semver"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Invalid version: not-semver");
    expect(readVersion(repoRoot, "packages/bb-app/package.json")).toBe("0.0.6");
    expect(readVersion(repoRoot, "apps/desktop/package.json")).toBe("0.0.6");
  });

  it("rejects a bump that is not greater than the bb-app version", () => {
    const repoRoot = createTestRepo({
      bbAppVersion: "0.0.6",
      desktopVersion: "0.0.9",
    });
    const originalBbAppContent = readPackageContent(
      repoRoot,
      "packages/bb-app/package.json",
    );
    const result = runScript(repoRoot, ["0.0.6"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "New version 0.0.6 must be greater than current max 0.0.6 across bb-app=0.0.6.",
    );
    expect(readPackageContent(repoRoot, "packages/bb-app/package.json")).toBe(
      originalBbAppContent,
    );
  });

  it("bumps only bb-app and leaves the desktop version alone", () => {
    const repoRoot = createTestRepo({
      bbAppVersion: "0.50.1",
      desktopVersion: "0.1.0",
    });
    const originalDesktopContent = readPackageContent(
      repoRoot,
      "apps/desktop/package.json",
    );
    const result = runScript(repoRoot, ["--minor"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Bumped: bb-app → 0.51.0");
    expect(readVersion(repoRoot, "packages/bb-app/package.json")).toBe(
      "0.51.0",
    );
    expect(readPackageContent(repoRoot, "apps/desktop/package.json")).toBe(
      originalDesktopContent,
    );
  });

  it.each([
    ["--patch", "0.1.1"],
    ["--minor", "0.2.0"],
    ["--major", "1.0.0"],
    ["0.3.0", "0.3.0"],
  ])(
    "bumps only the desktop version with --desktop %s",
    (argument, expected) => {
      const repoRoot = createTestRepo({
        bbAppVersion: "0.50.1",
        desktopVersion: "0.1.0",
      });
      const originalBbAppContent = readPackageContent(
        repoRoot,
        "packages/bb-app/package.json",
      );
      const result = runScript(repoRoot, ["--desktop", argument]);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`Bumped: @bb/desktop → ${expected}`);
      expect(readVersion(repoRoot, "apps/desktop/package.json")).toBe(expected);
      expect(readPackageContent(repoRoot, "packages/bb-app/package.json")).toBe(
        originalBbAppContent,
      );
    },
  );

  it("rejects a desktop bump that is not greater than the desktop version", () => {
    const repoRoot = createTestRepo({
      bbAppVersion: "0.50.1",
      desktopVersion: "0.1.0",
    });
    const result = runScript(repoRoot, ["--desktop", "0.0.9"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "New version 0.0.9 must be greater than current max 0.1.0 across @bb/desktop=0.1.0.",
    );
    expect(readVersion(repoRoot, "apps/desktop/package.json")).toBe("0.1.0");
  });

  it("requires exactly one version argument after --desktop", () => {
    const repoRoot = createTestRepo({
      bbAppVersion: "0.50.1",
      desktopVersion: "0.1.0",
    });

    expect(runScript(repoRoot, ["--desktop"]).status).not.toBe(0);
    expect(
      runScript(repoRoot, ["--desktop", "0.2.0", "0.3.0"]).status,
    ).not.toBe(0);
    expect(readVersion(repoRoot, "apps/desktop/package.json")).toBe("0.1.0");
  });

  it("restores the file and leaves no temp files when the rename fails", async () => {
    const repoRoot = createTestRepo({
      bbAppVersion: "0.0.6",
      desktopVersion: "0.0.6",
    });
    const originalBbAppContent = readPackageContent(
      repoRoot,
      "packages/bb-app/package.json",
    );
    const { fileSystem, getRenameCalls } = createRenameFailingFileSystem(1);

    await expect(
      bumpVersion({
        args: ["0.0.7"],
        fileSystem,
        log: () => {},
        repoRoot,
      }),
    ).rejects.toThrow("simulated rename failure");

    expect(getRenameCalls()).toBe(1);
    expect(readPackageContent(repoRoot, "packages/bb-app/package.json")).toBe(
      originalBbAppContent,
    );
    expect(
      readdirSync(join(repoRoot, "packages", "bb-app")),
    ).not.toContainEqual(expect.stringMatching(/^\.tmp-/u));
  });
});

describe("check-version-lockstep", () => {
  const lockstepScriptPath = fileURLToPath(
    new URL(
      "../../../.github/workflows/check-version-lockstep.mjs",
      import.meta.url,
    ),
  );

  function runLockstep(versions) {
    const repoRoot = createTestRepo(versions);
    const workflowsDir = join(repoRoot, ".github", "workflows");
    const libDir = join(repoRoot, "scripts", "lib");
    mkdirSync(workflowsDir, { recursive: true });
    mkdirSync(libDir, { recursive: true });
    writeFileSync(
      join(workflowsDir, "check-version-lockstep.mjs"),
      readFileSync(lockstepScriptPath),
    );
    writeFileSync(
      join(libDir, "semver.mjs"),
      readFileSync(
        fileURLToPath(
          new URL("../../../scripts/lib/semver.mjs", import.meta.url),
        ),
      ),
    );

    return spawnSync(
      process.execPath,
      [join(workflowsDir, "check-version-lockstep.mjs")],
      { encoding: "utf8" },
    );
  }

  it("passes and reports both versions when desktop and bb-app differ", () => {
    const result = runLockstep({
      bbAppVersion: "0.50.1",
      desktopVersion: "0.1.0",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("bb-app=0.50.1 @bb/desktop=0.1.0");
  });

  it("fails when a version is not valid semver", () => {
    const result = runLockstep({
      bbAppVersion: "0.50.1",
      desktopVersion: "not-semver",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Invalid semver for @bb/desktop");
  });
});

describe("prepare-nightly-version", () => {
  it("derives a unique next-patch prerelease from the workflow run", () => {
    expect(deriveNightlyVersion("1.2.3", "123456", "2")).toBe(
      "1.2.4-nightly.123456.2",
    );
    expect(deriveNightlyVersion("1.2.3-beta.4", "123456", "2")).toBe(
      "1.2.4-nightly.123456.2",
    );
  });

  it("rejects workflow identifiers that are not semver-safe integers", () => {
    expect(() => deriveNightlyVersion("1.2.3", "run-1", "1")).toThrow(
      "GITHUB_RUN_ID must be a positive integer",
    );
    expect(() => deriveNightlyVersion("1.2.3", "1", "0")).toThrow(
      "GITHUB_RUN_ATTEMPT must be a positive integer",
    );
  });

  it("updates only bb-app to the nightly version", async () => {
    const repoRoot = createTestRepo({
      bbAppVersion: "1.2.3",
      desktopVersion: "1.2.3",
    });

    await expect(
      prepareNightlyVersion({
        repoRoot,
        runAttempt: "1",
        runId: "987654",
      }),
    ).resolves.toBe("1.2.4-nightly.987654.1");
    expect(readVersion(repoRoot, "packages/bb-app/package.json")).toBe(
      "1.2.4-nightly.987654.1",
    );
    expect(readVersion(repoRoot, "apps/desktop/package.json")).toBe("1.2.3");
  });
});
