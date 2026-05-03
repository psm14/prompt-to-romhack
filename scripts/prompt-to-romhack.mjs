#!/usr/bin/env node
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import process from "node:process";

const pluginRoot = resolve(new URL("..", import.meta.url).pathname);
const toolRoot = resolve(pluginRoot, "tools/prompt-to-romhack");
const rgbdsVersion = "1.0.1";
const rgbdsLicenseUrl = `https://raw.githubusercontent.com/gbdev/rgbds/v${rgbdsVersion}/LICENSE`;
const defaultRepos = {
  red: "https://github.com/pret/pokered.git",
  blue: "https://github.com/pret/pokered.git",
  yellow: "https://github.com/pret/pokeyellow.git",
};

function usage(exitCode = 0) {
  console.log(`Usage:
  node scripts/prompt-to-romhack.mjs setup [--game red|blue|yellow] [--repo URL] [--dir PATH] [--branch REF] [--no-rgbds]
  node scripts/prompt-to-romhack.mjs install-tools --workspace PATH [--game red|blue|yellow]
  node scripts/prompt-to-romhack.mjs vendor-rgbds [--workspace PATH] [--force]
  node scripts/prompt-to-romhack.mjs doctor [--workspace PATH]

Examples:
  node scripts/prompt-to-romhack.mjs setup --game red --dir ./pokered
  node scripts/prompt-to-romhack.mjs setup --game yellow --repo https://github.com/pret/pokeyellow.git
  node scripts/prompt-to-romhack.mjs install-tools --workspace ./my-pokered-fork`);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help") usage(0);
  const args = {
    command,
    game: "red",
    repo: null,
    dir: null,
    branch: null,
    workspace: null,
    force: false,
    rgbds: true,
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--game") args.game = rest[++i];
    else if (arg === "--repo") args.repo = rest[++i];
    else if (arg === "--dir") args.dir = rest[++i];
    else if (arg === "--branch") args.branch = rest[++i];
    else if (arg === "--workspace") args.workspace = rest[++i];
    else if (arg === "--force") args.force = true;
    else if (arg === "--no-rgbds") args.rgbds = false;
    else if (arg === "-h" || arg === "--help") usage(0);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!["setup", "install-tools", "vendor-rgbds", "doctor"].includes(args.command)) {
    throw new Error(`Unknown command: ${args.command}`);
  }
  if (!["red", "blue", "yellow"].includes(args.game)) {
    throw new Error(`Unknown game: ${args.game}`);
  }
  return args;
}

function run(command, commandArgs, options = {}) {
  console.log(`$ ${[command, ...commandArgs].join(" ")}`);
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd || process.cwd(),
    env: { ...process.env, ...options.env },
    stdio: options.capture ? "pipe" : "inherit",
    encoding: options.capture ? "utf8" : undefined,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (options.capture) {
      process.stderr.write(result.stderr || result.stdout || "");
    }
    throw new Error(`${command} exited with status ${result.status}`);
  }
  return result;
}

function commandExists(command) {
  const result = spawnSync("which", [command], {
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

function repoDirName(repo) {
  const leaf = basename(repo.replace(/\/$/, "").replace(/\.git$/, ""));
  return leaf || "prompt-to-romhack";
}

function ensureWorkspace(workspace) {
  const root = resolve(workspace);
  if (!existsSync(resolve(root, "Makefile"))) {
    throw new Error(`${root} does not look like a pret disassembly checkout; missing Makefile`);
  }
  return root;
}

function copyDirectory(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, {
    recursive: true,
    force: true,
    errorOnExist: false,
    filter: (file) => !file.includes(`${sep}.DS_Store`) && !file.includes(`${sep}__pycache__${sep}`),
  });
}

function installTools(workspace, game, rgbdsPrefix = null) {
  const root = ensureWorkspace(workspace);
  copyDirectory(resolve(toolRoot, "scripts"), resolve(root, "scripts"));
  copyDirectory(resolve(toolRoot, "web/romhack-preview"), resolve(root, "web/romhack-preview"));
  copyDirectory(resolve(toolRoot, "docs/romhack"), resolve(root, "docs/romhack"));
  copyDirectory(resolve(toolRoot, "docs/prompt-to-romhack.md"), resolve(root, "docs/prompt-to-romhack.md"));
  const skillRoot = resolve(pluginRoot, "skills/prompt-to-romhack");
  copyDirectory(skillRoot, resolve(root, ".codex/skills/prompt-to-romhack"));
  copyDirectory(skillRoot, resolve(root, ".claude/skills/prompt-to-romhack"));

  const configPath = resolve(root, ".prompt-to-romhack/config.json");
  mkdirSync(dirname(configPath), { recursive: true });
  const config = {
    pluginRoot,
    game,
    installedAt: new Date().toISOString(),
    rgbdsPrefix: rgbdsPrefix || findRgbdsPrefix(),
  };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`installed romhack helpers into ${root}`);
  console.log(`workspace config: ${configPath}`);
}

function releaseAsset() {
  if (process.platform === "darwin") return "rgbds-macos.zip";
  if (process.platform === "linux" && process.arch === "x64") return "rgbds-linux-x86_64.tar.xz";
  if (process.platform === "win32" && process.arch === "x64") return "rgbds-win64.zip";
  if (process.platform === "win32" && process.arch === "ia32") return "rgbds-win32.zip";
  return "rgbds-source.tar.gz";
}

function vendorDirForAsset(asset) {
  const platformId = `${process.platform}-${process.arch}`;
  return resolve(pluginRoot, "vendor/rgbds", `v${rgbdsVersion}`, platformId);
}

function findExecutable(root, name) {
  const queue = [root];
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  while (queue.length) {
    const current = queue.shift();
    for (const entry of readdirSync(current)) {
      const full = resolve(current, entry);
      const stats = statSync(full);
      if (stats.isDirectory()) queue.push(full);
      else if (entry === exe || entry === name) return full;
    }
  }
  return null;
}

function findRgbdsPrefix() {
  const asset = releaseAsset();
  const root = vendorDirForAsset(asset);
  const rgbasm = existsSync(root) ? findExecutable(root, "rgbasm") : null;
  return rgbasm ? `${dirname(rgbasm)}${sep}` : null;
}

function ensureRgbdsLicense(dest) {
  const licensePath = resolve(dest, "LICENSE.rgbds");
  if (!existsSync(licensePath)) {
    run("curl", ["-fL", rgbdsLicenseUrl, "-o", licensePath]);
  }
}

function vendorRgbds({ force = false } = {}) {
  const asset = releaseAsset();
  const dest = vendorDirForAsset(asset);
  const existing = findRgbdsPrefix();
  if (existing && !force) {
    ensureRgbdsLicense(dest);
    console.log(`ok: rgbds ${rgbdsVersion} -> ${existing}`);
    return existing;
  }
  if (asset === "rgbds-source.tar.gz") {
    throw new Error(`No prebuilt RGBDS ${rgbdsVersion} asset for ${process.platform}/${process.arch}; build from source and rerun with RGBDS=/path/to/bin/`);
  }
  const url = `https://github.com/gbdev/rgbds/releases/download/v${rgbdsVersion}/${asset}`;
  const temp = mkdtempSync(join(os.tmpdir(), "prompt-to-romhack-rgbds-"));
  const archive = resolve(temp, asset);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  run("curl", ["-fL", url, "-o", archive]);
  if (asset.endsWith(".zip")) run("unzip", ["-q", archive, "-d", dest]);
  else run("tar", ["-xf", archive, "-C", dest]);
  ensureRgbdsLicense(dest);
  rmSync(temp, { recursive: true, force: true });

  const prefix = findRgbdsPrefix();
  if (!prefix) throw new Error(`Downloaded ${asset}, but could not find rgbasm under ${dest}`);
  for (const name of ["rgbasm", "rgbfix", "rgbgfx", "rgblink"]) {
    const executable = findExecutable(dest, name);
    if (executable && process.platform !== "win32") chmodSync(executable, 0o755);
  }
  console.log(`vendored rgbds ${rgbdsVersion}: ${prefix}`);
  return prefix;
}

function updateWorkspaceRgbds(workspace, prefix) {
  if (!workspace) return;
  const root = ensureWorkspace(workspace);
  const configPath = resolve(root, ".prompt-to-romhack/config.json");
  const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {};
  config.pluginRoot = pluginRoot;
  config.rgbdsPrefix = prefix;
  config.updatedAt = new Date().toISOString();
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
}

function setup(args) {
  const repo = args.repo || defaultRepos[args.game];
  const target = resolve(args.dir || repoDirName(repo));
  if (!existsSync(target)) {
    const cloneArgs = ["clone"];
    if (args.branch) cloneArgs.push("--branch", args.branch);
    cloneArgs.push(repo, target);
    run("git", cloneArgs);
  } else {
    console.log(`ok: using existing workspace ${target}`);
  }
  const prefix = args.rgbds ? vendorRgbds() : findRgbdsPrefix();
  installTools(target, args.game, prefix);
  console.log("");
  console.log("Next:");
  console.log(`  cd ${target}`);
  console.log(`  node scripts/prompt_to_romhack.mjs doctor`);
  console.log("  # Generate a custom preview logo first, or use --allow-missing-logo for a mechanical check.");
  const rom = args.game === "yellow" ? "yellow" : args.game;
  console.log(`  node scripts/prompt_to_romhack.mjs preview --rom ${rom} --allow-missing-logo`);
}

function doctor(args) {
  console.log(`plugin: ${pluginRoot}`);
  console.log(`tooling: ${toolRoot}`);
  console.log(`git: ${commandExists("git") || "missing"}`);
  console.log(`node: ${process.version}`);
  console.log(`rgbds: ${findRgbdsPrefix() || "not vendored yet"}`);
  if (args.workspace) {
    const root = ensureWorkspace(args.workspace);
    console.log(`workspace: ${root}`);
    const configPath = resolve(root, ".prompt-to-romhack/config.json");
    console.log(`workspace config: ${existsSync(configPath) ? configPath : "missing"}`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "setup") setup(args);
  else if (args.command === "install-tools") installTools(args.workspace || process.cwd(), args.game);
  else if (args.command === "vendor-rgbds") updateWorkspaceRgbds(args.workspace, vendorRgbds({ force: args.force }));
  else if (args.command === "doctor") doctor(args);
}

main();
