import {
  createUpdatedPackageContent,
  parsePackageJsonWithVersion,
  writeFilesAtomically,
} from "./lib/package-version.mjs";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareSemver, resolveVersionArgument } from "./lib/semver.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const USAGE =
  "Usage: node scripts/bump-version.mjs [--desktop] <new-version>|--patch|--minor|--major";
const defaultRepoRoot = resolve(dirname(scriptPath), "..");
const bbAppTarget = {
  label: "bb-app",
  path: "packages/bb-app/package.json",
};
const desktopTarget = {
  label: "@bb/desktop",
  path: "apps/desktop/package.json",
};
const defaultFileSystem = {
  readFile,
  rename,
  unlink,
  writeFile,
};

async function readPackageTarget({ fileSystem, repoRoot, target }) {
  const absolutePath = resolve(repoRoot, target.path);
  const content = await fileSystem.readFile(absolutePath, "utf8");
  const packageJson = parsePackageJsonWithVersion({
    content,
    path: target.path,
  });

  return {
    absolutePath,
    content,
    packageJson,
    target,
  };
}

async function readPackageTargets({ fileSystem, repoRoot, targets }) {
  return Promise.all(
    targets.map((target) =>
      readPackageTarget({ fileSystem, repoRoot, target }),
    ),
  );
}

function findMaxCurrentVersion(packageReads) {
  return packageReads.reduce((maxVersion, packageRead) => {
    const currentVersion = packageRead.packageJson.version;

    return compareSemver(currentVersion, maxVersion) > 0
      ? currentVersion
      : maxVersion;
  }, packageReads[0].packageJson.version);
}

function createPackageVersionSummary(packageReads) {
  return packageReads
    .map(
      (packageRead) =>
        `${packageRead.target.label}=${packageRead.packageJson.version}`,
    )
    .join(" ");
}

function parseBumpArgs(args) {
  if (args[0] === "--desktop") {
    if (args.length !== 2) {
      throw new Error(USAGE);
    }

    return { argument: args[1], target: desktopTarget };
  }

  if (args.length !== 1) {
    throw new Error(USAGE);
  }

  return { argument: args[0], target: bbAppTarget };
}

export async function readMaxTargetVersion({
  repoRoot,
  fileSystem = defaultFileSystem,
}) {
  return findMaxCurrentVersion(
    await readPackageTargets({ fileSystem, repoRoot, targets: [bbAppTarget] }),
  );
}

export async function bumpVersion(options) {
  const repoRoot = options.repoRoot;
  const args = options.args;
  const log = options.log;
  const fileSystem = options.fileSystem ?? defaultFileSystem;

  const { argument, target } = parseBumpArgs(args);
  const packageReads = await readPackageTargets({
    fileSystem,
    repoRoot,
    targets: [target],
  });
  const maxCurrentVersion = findMaxCurrentVersion(packageReads);
  const newVersion = resolveVersionArgument({
    argument,
    currentVersion: maxCurrentVersion,
    usage: USAGE,
  });

  if (compareSemver(newVersion, maxCurrentVersion) <= 0) {
    throw new Error(
      `New version ${newVersion} must be greater than current max ${maxCurrentVersion} across ${createPackageVersionSummary(packageReads)}.`,
    );
  }

  const updates = packageReads.map((packageRead) => ({
    ...packageRead,
    nextContent: createUpdatedPackageContent({
      content: packageRead.content,
      packageJson: packageRead.packageJson,
      newVersion,
    }),
  }));

  await writeFilesAtomically({
    fileSystem,
    temporarySuffix: (update) =>
      `${update.target.label.replaceAll("/", "-")}.json`,
    updates,
  });
  log(`Bumped: ${target.label} → ${newVersion}`);
}

async function main() {
  const repoRoot = process.env.BB_BUMP_VERSION_REPO_ROOT ?? defaultRepoRoot;

  await bumpVersion({
    args: process.argv.slice(2),
    log: console.log,
    repoRoot,
  });
}

if (resolve(process.argv[1] ?? "") === scriptPath) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);

    console.error(message);
    process.exitCode = 1;
  });
}
