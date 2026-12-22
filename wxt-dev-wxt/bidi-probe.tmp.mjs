import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const PROFILE = join(homedir(), ".fgc-test", "zen-profile");
const ZEN = "C:\\Program Files\\Zen browser\\zen.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const zen = spawn(ZEN, ["-profile", PROFILE, "-no-remote", "--new-instance", "--remote-debugging-port=9333"], { stdio: "ignore" });
console.log("zen pid:", zen.pid);

for (let i = 1; i <= 60; i++) {
    await sleep(2000);
    const statuses = {};
    for (const path of ["/session", "/json/version", "/"]) {
        try {
            const res = await fetch(`http://127.0.0.1:9333${path}`);
            const text = (await res.text()).slice(0, 200);
            statuses[path] = `${res.status} ${text.replace(/\n/g, " ")}`;
        } catch (e) {
            statuses[path] = `ERR ${e.cause?.code ?? e.message.slice(0, 40)}`;
        }
    }
    console.log(`[${i * 2}s]`, JSON.stringify(statuses));
    if (statuses["/session"].startsWith("200")) { console.log("BiDi up at", i * 2, "s"); break; }
}
process.exit(0);
