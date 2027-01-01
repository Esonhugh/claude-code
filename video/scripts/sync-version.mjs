import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const videoDir = path.resolve(scriptsDir, "..");
const repoDir = path.resolve(videoDir, "..");

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const expectedArg = args.find((arg) => arg !== "--check");
const expectedVersion = expectedArg ? expectedArg.replace(/^v/, "") : undefined;

const makefilePath = path.join(repoDir, "Makefile");
const makefileText = fs.readFileSync(makefilePath, "utf8");
const versionMatch = makefileText.match(/^VERSION\s*:=\s*(\d+\.\d+\.\d+)\s*$/m);
if (!versionMatch) {
  console.error(`Failed to parse VERSION from ${makefilePath}`);
  process.exit(1);
}

const version = versionMatch[1];
if (expectedVersion && version !== expectedVersion) {
  console.error(
    `Makefile VERSION (${version}) does not match expected version (${expectedVersion})`,
  );
  process.exit(1);
}

const patch = version.split(".")[2];
const releaseId = `Release${patch}`;
const coverId = `Release${patch}Cover`;

const versionTsPath = path.join(videoDir, "src", "version.ts");
const expectedVersionTs =
  `// Synced from ../Makefile VERSION by scripts/sync-version.mjs.\n` +
  `export const RELEASE_VERSION = "${version}";\n` +
  `export const RELEASE_ID = "${releaseId}";\n` +
  `export const RELEASE_COVER_ID = "${coverId}";\n`;

const packageJsonPath = path.join(videoDir, "package.json");
const currentPackageJson = fs.readFileSync(packageJsonPath, "utf8");
const pkg = JSON.parse(currentPackageJson);
pkg.name = `release-${version}-video`;
pkg.description = `v${version} dev branch release promo video`;
pkg.scripts = {
  ...pkg.scripts,
  "sync-version": "bun ./scripts/sync-version.mjs",
  dev: "bun ./scripts/sync-version.mjs && remotion studio",
  build: "bun ./scripts/sync-version.mjs && remotion bundle",
  render: `bun ./scripts/sync-version.mjs && remotion render ${releaseId} out/release-${version}.mp4 --crf=30`,
  "render:cover": `bun ./scripts/sync-version.mjs && remotion still ${coverId} out/cover-${version}.png`,
  lint: "bun ./scripts/sync-version.mjs --check && eslint src && tsc",
};
const expectedPackageJson = `${JSON.stringify(pkg, null, 2)}\n`;

const readmePath = path.join(videoDir, "README.md");
const currentReadme = fs.readFileSync(readmePath, "utf8");
const expectedReadme = currentReadme
  .replace(/^# v\d+\.\d+\.\d+ 宣传视频项目/m, `# v${version} 宣传视频项目`)
  .replace(/（`v\d+\.\d+\.\d+`）/g, `（\`v${version}\`）`)
  .replace(/\bRelease\d+Cover\b/g, coverId)
  .replace(/\bRelease\d+\b/g, releaseId)
  .replace(/out\/cover-\d+\.\d+\.\d+\.png/g, `out/cover-${version}.png`)
  .replace(/out\/release-\d+\.\d+\.\d+\.mp4/g, `out/release-${version}.mp4`);

const targets = [
  { filePath: versionTsPath, label: "video/src/version.ts", expected: expectedVersionTs },
  { filePath: packageJsonPath, label: "video/package.json", expected: expectedPackageJson },
  { filePath: readmePath, label: "video/README.md", expected: expectedReadme },
];

if (checkOnly) {
  const stale = [];
  for (const target of targets) {
    const current = fs.existsSync(target.filePath)
      ? fs.readFileSync(target.filePath, "utf8")
      : "";
    if (current !== target.expected) {
      stale.push(target.label);
    }
  }
  if (stale.length > 0) {
    console.error(
      `video/ version is out of sync with Makefile VERSION=${version}: ${stale.join(", ")}. Run \`bun ./video/scripts/sync-version.mjs\`.`,
    );
    process.exit(1);
  }
  console.log(`video/ version is synced to v${version} (${releaseId}).`);
  process.exit(0);
}

for (const target of targets) {
  fs.writeFileSync(target.filePath, target.expected, "utf8");
}
console.log(`Synced video/ version to v${version} (${releaseId}, ${coverId}).`);
