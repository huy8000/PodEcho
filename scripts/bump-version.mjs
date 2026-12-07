#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const rawVersion = args.find((arg) => !arg.startsWith("-"));

if (!rawVersion) {
  console.error("Usage: node scripts/bump-version.mjs <version> [--dry-run]");
  process.exit(1);
}

const version = rawVersion.replace(/^v/, "").trim();
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Invalid semver version: "${rawVersion}"`);
  process.exit(1);
}

function updatePackageJson() {
  const filePath = path.join(rootDir, "package.json");
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw);
  const prev = parsed.version;
  parsed.version = version;
  if (!dryRun) {
    fs.writeFileSync(filePath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  }
  return { file: "package.json", prev, next: version };
}

function updateTauriConf() {
  const filePath = path.join(rootDir, "src-tauri", "tauri.conf.json");
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw);
  const prev = parsed.version;
  parsed.version = version;
  if (!dryRun) {
    fs.writeFileSync(filePath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  }
  return { file: "src-tauri/tauri.conf.json", prev, next: version };
}

function updateCargoToml(relPath) {
  const filePath = path.join(rootDir, relPath);
  const raw = fs.readFileSync(filePath, "utf8");
  const packageSectionMatch = raw.match(
    /^(\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
  );
  if (!packageSectionMatch) {
    throw new Error(`Could not locate [package] version in ${relPath}`);
  }
  const prev = packageSectionMatch[2];
  const updated = raw.replace(
    /^(\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
    `$1${version}$3`,
  );
  if (!dryRun) {
    fs.writeFileSync(filePath, updated, "utf8");
  }
  return { file: relPath, prev, next: version };
}

const results = [
  updatePackageJson(),
  updateTauriConf(),
  updateCargoToml("src-tauri/Cargo.toml"),
  updateCargoToml("crates/podecho-core/Cargo.toml"),
];

console.log(dryRun ? "[dry-run] Planned version updates:" : "Updated versions:");
for (const item of results) {
  console.log(`  - ${item.file}: ${item.prev} -> ${item.next}`);
}
console.log(`\nNext step when ready to release:\n  git tag v${version} && git push origin v${version}`);
