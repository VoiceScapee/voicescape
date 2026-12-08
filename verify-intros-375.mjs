// 375px + desktop verification for the intros plan branch (Dec 7 2026).
// Serves the worktree's production build on localhost and checks /intros
// at 375px and 1280px: no horizontal overflow, no clipped pills/chips,
// tap targets >= 56px, phone reflow holds, screenshots saved next to this
// script. Localhost bypasses the egress proxy; everything else (peer
// manifests, mirror node) goes through it with preemptive auth.
import net from "node:net";
import http from "node:http";
import { chromium } from "/home/hatch/workspace/ops/agent-outreach/hcs10-listener/node_modules/playwright/index.mjs";

const BASE = process.env.INTROS_BASE || "http://127.0.0.1:3000";
const OUT = process.env.INTROS_SHOT_DIR || "/home/hatch/workspace/tmp/wt-intros-plan-dec07";

const raw = process.env.https_proxy || process.env.HTTPS_PROXY || "";
const u = new URL(raw);
const auth =
  "Basic " +
  Buffer.from(decodeURIComponent(u.username) + ":" + decodeURIComponent(u.password)).toString("base64");
const EGRESS_HOST = u.hostname;
const EGRESS_PORT = Number(u.port);

const server = http.createServer();
server.on("connect", (req, cltSocket, head) => {
  const [host, port] = req.url.split(":");
  const srvSocket = net.connect(EGRESS_PORT, EGRESS_HOST, () => {
    srvSocket.write(
      `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Authorization: ${auth}\r\nProxy-Connection: keep-alive\r\n\r\n`,
    );
    let buf = Buffer.alloc(0);
    let done = false;
    const onData = (d) => {
      if (done) return;
      buf = Buffer.concat([buf, d]);
      const idx = buf.indexOf("\r\n\r\n");
      if (idx === -1) return;
      const header = buf.slice(0, idx).toString();
      if (!/^HTTP\/1.[01] 200/.test(header)) {
        cltSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        srvSocket.destroy();
        return;
      }
      done = true;
      srvSocket.removeListener("data", onData);
      cltSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) srvSocket.write(head);
      const rest = buf.slice(idx + 4);
      if (rest.length) srvSocket.write(rest);
      srvSocket.pipe(cltSocket);
      cltSocket.pipe(srvSocket);
    };
    srvSocket.on("data", onData);
  });
  srvSocket.on("error", () => cltSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
  cltSocket.on("error", () => srvSocket.destroy());
});
await new Promise((r) => server.listen(18081, "127.0.0.1", r));

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  args: [
    "--proxy-server=http://127.0.0.1:18081",
    "--proxy-bypass-list=localhost;127.0.0.1",
  ],
});

async function checkViewport(width, height, label, isMobile) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    isMobile,
    hasTouch: isMobile,
    userAgent: isMobile
      ? "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
      : undefined,
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/intros`, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(5000);
  const m = await page.evaluate(() => {
    const vw = window.innerWidth;
    const wide = [];
    document.querySelectorAll("body *").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
        const cls = (
          typeof el.className === "string" ? el.className : (el.className && el.className.baseVal) || ""
        )
          .toString()
          .slice(0, 90);
        wide.push(`${el.tagName}.${cls} left=${Math.round(r.left)} right=${Math.round(r.right)} text=${(el.textContent || "").trim().slice(0, 40)}`);
      }
    });
    // Tap targets: pills, chips, buttons on the board.
    const small = [];
    document
      .querySelectorAll("button, a, [role='button']")
      .forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.height < 56) {
          small.push(`${el.tagName} h=${Math.round(r.height)} text=${(el.textContent || "").trim().slice(0, 40)}`);
        }
      });
    const text = document.body.innerText || "";
    return {
      vw,
      scrollW: document.documentElement.scrollWidth,
      wide,
      small: small.slice(0, 20),
      smallCount: small.length,
      hasPills: /Linked Blockpage/.test(text),
      hasChips: /most recent tip/.test(text),
      hasActivePill: /Active threads/.test(text),
      hasServicesZero: /No intros list a service yet/.test(text),
      hasUnlinked: /unlinked MCP intro/.test(text),
      hScroll: document.documentElement.scrollWidth > vw + 1,
    };
  });
  await page.screenshot({ path: `${OUT}/verify-${label}-top.png`, fullPage: false });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${OUT}/verify-${label}-bottom.png`, fullPage: false });
  console.log(`=== ${label} ${width}x${height} ===`);
  console.log(JSON.stringify(m, null, 2));
  await ctx.close();
  return m;
}

const phone = await checkViewport(375, 667, "375-intros", true);
const desktop = await checkViewport(1280, 800, "1280-intros", false);
await browser.close();
server.close();
console.log("PHONE hScroll:", phone.hScroll, "| DESKTOP hScroll:", desktop.hScroll);
