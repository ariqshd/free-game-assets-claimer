#!/usr/bin/env node
// One-command upstream sync: fetch, merge, install, gates, push.
//   node sync-upstream.mjs          # merge upstream/main into main, verify, push
//   node sync-upstream.mjs --check  # only report what's new, change nothing
// Refuses to push (and tells you) when the merge conflicts or a gate fails. On conflicts,
// resolve them, `git add`, rerun without --check — the script resumes from the merge.
import { execSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CHECK_ONLY = process.argv.includes("--check");
const PROJECT = join(process.cwd(), "wxt-dev-wxt");
const run = (cmd, opts = {}) => execSync(cmd, { stdio: "inherit", ...opts });
const quiet = (cmd) => spawnSync(cmd, { shell: true, encoding: "utf8" });

function sh(cmd) {
    const r = quiet(cmd);
    if (r.status !== 0) {
        process.stdout.write(r.stdout ?? "");
        process.stderr.write(r.stderr ?? "");
        process.exit(r.status ?? 1);
    }
    return (r.stdout ?? "").trim();
}

const log = (...a) => console.log("sync:", ...a);

sh("git fetch upstream");
const behind = sh("git rev-list --count main..upstream/main");
const ahead = sh("git rev-list --count upstream/main..main");
if (behind === "0") {
    log(`already up to date (this fork is ${ahead} commit(s) ahead of upstream)`);
    process.exit(0);
}
log(`${behind} new upstream commit(s):`);
console.log(sh("git log --oneline main..upstream/main"));

if (CHECK_ONLY) {
    log("check only: nothing merged. Run without --check to merge + verify + push.");
    process.exit(0);
}

if (sh("git status --porcelain") !== "") {
    log("working tree is dirty — commit or stash first");
    process.exit(1);
}

// GitHub-push tokens without the `workflow` scope refuse workflow files; this fork carries
// only checks.yml + its own sync workflow and drops the rest of upstream's CI. If a merge
// brings .github paths back: checks.yml takes upstream's update, everything else stays deleted.
const mergeStatus = quiet("git merge upstream/main --no-edit");
const unmerged = sh("git diff --name-only --diff-filter=U").split("\n").filter(Boolean);
for (const file of unmerged) {
    if (file.startsWith(".github/") && file.replace(/\\/g, "/").endsWith("checks.yml")) {
        sh(`git checkout --theirs "${file}"`);
        sh(`git add "${file}"`);
    } else {
        sh(`git rm -f "${file}"`);
    }
}
const remaining = sh("git diff --name-only --diff-filter=U").split("\n").filter(Boolean);
if (remaining.length > 0 || mergeStatus.status !== 0) {
    log("merge conflicts (workflow files were auto-deleted):");
    for (const file of remaining) console.log("  ", file);
    log("resolve them, `git add` the files, then rerun this script to continue with the gates.");
    process.exit(1);
}

// Upstream bumps dependencies often (its lockfile is the only one): refresh when it moved.
if (existsSync(join(PROJECT, "node_modules"))) {
    const lockChanged = sh("git diff --name-only HEAD~1 HEAD -- wxt-dev-wxt/package-lock.json") !== "" ||
        sh("git diff --name-only HEAD -- wxt-dev-wxt/package-lock.json") !== "";
    if (lockChanged) {
        log("lockfile changed — running npm install");
        run("npm install", { cwd: PROJECT });
    }
}

log("gate 1/3: type-check");
run("npm run compile", { cwd: PROJECT });
log("gate 2/3: tests");
run("npm test", { cwd: PROJECT });
log("gate 3/3: builds (chrome + firefox)");
run("npm run build", { cwd: PROJECT });
run("npm run build:firefox", { cwd: PROJECT });

const version = JSON.parse(readFileSync(join(PROJECT, "dist/chrome-mv3/manifest.json"), "utf8")).version;
sh("git push origin main");
log(`merged upstream, ${version} gates green, pushed. Live-testing? Purge`);
log("  ~/.fgc-test/chrome-profile/Default/Service Worker  (browser closed) first —");
log("Chromium otherwise keeps running the previous build from its worker cache.");
