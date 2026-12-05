import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isValidSemver } from "../../scripts/lib/semver.mjs";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

function readPackageVersion(packagePath) {
  const packageJson = JSON.parse(
    readFileSync(resolve(repoRoot, packagePath), "utf8"),
  );

  if (
    typeof packageJson !== "object" ||
    packageJson === null ||
    Array.isArray(packageJson) ||
    typeof packageJson.version !== "string"
  ) {
    throw new Error(`Missing string version field in ${packagePath}.`);
  }

  return packageJson.version;
}

const bbAppVersion = readPackageVersion("packages/bb-app/package.json");
const desktopVersion = readPackageVersion("apps/desktop/package.json");

const invalid = [
  ["bb-app", bbAppVersion],
  ["@bb/desktop", desktopVersion],
].filter(([, version]) => !isValidSemver(version));

if (invalid.length > 0) {
  for (const [label, version] of invalid) {
    console.error(`Invalid semver for ${label}: ${version}`);
  }
  process.exit(1);
}

console.log(`Versions: bb-app=${bbAppVersion} @bb/desktop=${desktopVersion}`);
