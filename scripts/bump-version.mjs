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

function planJsonVersion(file, update = () => {}) {
  const raw = fs.readFileSync(path.join(rootDir, file), "utf8");
  const json = JSON.parse(raw);
  const prev = json.version;
  json.version = version;
  update(json);
  return { file, prev, contents: `${JSON.stringify(json, null, 2)}\n` };
}

function planCargoManifest(file) {
  const raw = fs.readFileSync(path.join(rootDir, file), "utf8");
  const pattern = /^(\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m;
  const match = raw.match(pattern);
  if (!match) {
    throw new Error(`Could not locate [package] version in ${file}`);
  }
  const contents = raw.replace(
    pattern,
    (_, prefix, previous, suffix) => `${prefix}${version}${suffix}`,
  );
  return { file, prev: match[2], contents };
}

function planCargoLock() {
  const file = "Cargo.lock";
  const raw = fs.readFileSync(path.join(rootDir, file), "utf8");
  const pattern =
    /^(\[\[package\]\]\r?\nname = "(podecho|podecho-core)"\r?\nversion = ")([^"]+)(")(?!\r?\nsource = )/gm;
  const workspace = new Map();
  const contents = raw.replace(pattern, (_, prefix, name, previous, suffix) => {
    if (workspace.has(name))
      throw new Error(`Duplicate workspace entry for ${name} in ${file}`);
    workspace.set(name, previous);
    return `${prefix}${version}${suffix}`;
  });
  if (workspace.size !== 2) {
    throw new Error(
      `Could not locate both PodEcho workspace entries in ${file}`,
    );
  }
  return { file, prev: [...new Set(workspace.values())].join(", "), contents };
}

const results = [
  planJsonVersion("package.json"),
  planJsonVersion("package-lock.json", (lock) => {
    const rootPackage = lock.packages?.[""];
    if (!rootPackage)
      throw new Error("Could not locate the root package in package-lock.json");
    rootPackage.version = version;
  }),
  planJsonVersion("src-tauri/tauri.conf.json"),
  planCargoManifest("src-tauri/Cargo.toml"),
  planCargoManifest("crates/podecho-core/Cargo.toml"),
  planCargoLock(),
];

if (!dryRun) {
  for (const { file, contents } of results) {
    fs.writeFileSync(path.join(rootDir, file), contents, "utf8");
  }
}

console.log(dryRun ? "[dry-run] Planned version updates:" : "Updated versions:");
for (const item of results) {
  console.log(`  - ${item.file}: ${item.prev} -> ${version}`);
}
console.log(`\nNext step when ready to release:\n  git tag v${version} && git push origin v${version}`);
