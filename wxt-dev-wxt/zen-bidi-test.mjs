#!/usr/bin/env node
// Installs the MV2 build into Zen via WebDriver BiDi (webExtension.install), waits for the
// user's Fab + Unity sign-ins, triggers "Claim now" from the popup's message path, and
// reports the run from the extension's own storage. The Zen window stays open throughout.
import { spawn } from "node:child_process";
import { mkdirSync, existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ZEN = "C:\\Program Files\\Zen browser\\zen.exe";
const PROFILE = join(homedir(), ".fgc-test", "zen-profile");
const BUILD_DIR = join(process.cwd(), "dist", "firefox-mv2");
const XPI = join(process.cwd(), "dist", "zen-test.xpi");
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(XPI)) { console.error("no xpi at", XPI); process.exit(1); }

// 1. Profile: fresh extension state, signatures off, sideloads auto-enabled.
rmSync(join(PROFILE, "extensions.json"), { force: true });
rmSync(join(PROFILE, "browser-extension-data"), { recursive: true, force: true });
const prefsPath = join(PROFILE, "prefs.js");
const prefs = existsSync(prefsPath) ? readFileSync(prefsPath, "utf8") : "";
const want = [
    'user_pref("xpinstall.signatures.required", false);',
    'user_pref("extensions.autoDisableScopes", 0);',
    'user_pref("extensions.enabledScopes", 15);',
];
const lines = prefs.split("\n").filter((l) => l.startsWith("user_pref") && !want.some((w) => l.startsWith(w.slice(0, 40))));
writeFileSync(prefsPath, [...lines, ...want].join("\n") + "\n");

// 2. Launch Zen with the BiDi remote agent.
const zen = spawn(ZEN, ["-profile", PROFILE, "-no-remote", "--new-instance", `--remote-debugging-port=${PORT}`], { stdio: "ignore" });

// 3. BiDi handshake.
let wsUrl = null;
for (let i = 0; i < 30; i++) {
    await sleep(1000);
    try {
        const res = await fetch(`http://127.0.0.1:${PORT}/session`);
        const body = await res.json();
        wsUrl = body.capabilities?.webSocketUrl ?? `ws://127.0.0.1:${PORT}/session/${body.sessionId}`;
        globalThis.bidiSessionId = body.sessionId;
        break;
    } catch { /* not up yet */ }
}
if (!wsUrl) { console.error("BiDi endpoint never came up"); process.exit(1); }
console.log("bidi session:", wsUrl);

const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error("ws error"));
    setTimeout(() => reject(new Error("ws open timeout")), 15000);
});

let msgId = 0;
const pending = new Map();
const events = [];
ws.onmessage = (ev) => {
    const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
    if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.type === "error") reject(new Error(`${msg.error}: ${msg.message}`));
        else resolve(msg.result);
    } else if (msg.method) events.push(msg);
};
const call = (method, params = {}) => new Promise((resolve, reject) => {
    msgId += 1;
    const id = msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`${method} timed out`)); } }, 45000);
});

await call("session.new", {});
console.log("bidi session established");

// 4. Install the build (temporary; the XPI sits in dist, unsigned is fine).
let installResult;
try {
    installResult = await call("webExtension.install", { path: XPI, temporary: true });
} catch (e) {
    console.error("webExtension.install failed:", e.message);
    console.log("event log:", JSON.stringify(events.slice(0, 3)));
    process.exit(1);
}
console.log("install result:", JSON.stringify(installResult));
const identifier = installResult?.identifier ?? installResult?.extension ?? "";
const popupUrl = (identifier.startsWith("moz-extension://") ? identifier : `moz-extension://${identifier}/`) + "popup.html";
console.log("popup url:", popupUrl);

// 5. Open the popup page as a tab — our driver console for the extension's own APIs.
const tree = await call("browsingContext.getTree", {});
const popupContext = await (async () => {
    const ctx = await call("browsingContext.create", { type: "tab" });
    await call("browsingContext.navigate", { context: ctx.context, url: popupUrl, wait: "complete" });
    return ctx.context;
})();
console.log("popup context:", popupContext);

const evalInPopup = async (expression) => {
    const result = await call("script.evaluate", {
        expression: `(async () => { ${expression} })()`,
        target: { context: popupContext },
        awaitPromise: true,
    });
    if (result.type === "exception") throw new Error(result.exceptionDetails?.text?.slice(0, 200) ?? "page exception");
    return result.result?.value?.value ?? result.result?.value;
};
const readState = () => evalInPopup(`return JSON.stringify(await chrome.storage.local.get(["fabLoggedIn","unityLoggedIn","counter","fabGames","unityGames","fabClaimed","unityClaimed","isClaiming","activityLog"]).then(s => ({
    fabIn: s.fabLoggedIn, unityIn: s.unityLoggedIn,
    fab: (s.fabGames||[]).length, unity: (s.unityGames||[]).length,
    fabClaimed: (s.fabClaimed||[]).length, unityClaimed: (s.unityClaimed||[]).length,
    counter: s.counter, claiming: s.isClaiming,
    tail: (s.activityLog||[]).slice(-3).map(e => e.at.slice(11,19) + " " + e.text.slice(0, 110)),
})))`);

const initial = JSON.parse(await readState());
console.log("state after install:", JSON.stringify(initial));

// 6. Wait for both sign-ins (the user does this in the Zen window), then claim.
console.log("waiting for Fab + Unity sign-ins in the Zen window (up to 30 min)...");
let signedIn = false;
for (let i = 0; i < 300; i++) {
    await sleep(6000);
    try {
        const state = JSON.parse(await readState());
        if (i % 5 === 0 || (state.fabIn === true && state.unityIn === true)) {
            console.log(`[${i * 6}s] fabIn=${state.fabIn} unityIn=${state.unityIn}`);
        }
        if (state.fabIn === true && state.unityIn === true) { signedIn = true; break; }
    } catch (e) { console.log("read:", e.message.slice(0, 140)); }
}
if (!signedIn) { console.log("gave up waiting for both sign-ins."); process.exit(2); }

console.log("both signed in — triggering Claim now");
await evalInPopup(`await chrome.runtime.sendMessage({ target: "background", action: "claim" }); return "sent";`);

const watchStart = Date.now();
for (let i = 0; i < 150; i++) {
    await sleep(6000);
    const state = JSON.parse(await readState());
    const runLine = state.tail.find((t) => t.includes("run ("));
    console.log(`[${Math.round((Date.now() - watchStart) / 1000)}s] claimed=${state.counter} fab=${state.fab}/${state.fabClaimed} unity=${state.unity}/${state.unityClaimed} claiming=${state.claiming}`);
    if (i > 3 && state.claiming === false && runLine) { console.log("run ended:", runLine); break; }
}
const full = JSON.parse(await evalInPopup(`return JSON.stringify(await (async () => {
    const s = await chrome.storage.local.get(["fabClaimed","unityClaimed","fabHealth","unityHealth","activityLog"]);
    return {
        fabClaimed: s.fabClaimed, unityClaimed: s.unityClaimed,
        fabHealth: s.fabHealth, unityHealth: s.unityHealth,
        logs: (s.activityLog||[]).filter(e => /Fab|Unity/.test(e.text)).slice(-12).map(e => e.at.slice(11,19) + " " + e.text.slice(0, 130)),
    };
})())`));
console.log("=== FINAL ===");
console.log(JSON.stringify(full, null, 2));
process.exit(0);
