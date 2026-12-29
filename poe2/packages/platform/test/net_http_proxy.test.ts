// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { createNodeHttpTransport } from "@pob4agents/platform";
import { listenLoopback } from "./loopback.js";

/** A forward proxy that records each request, answers plain HTTP itself and refuses CONNECT. */
async function startRecordingProxy(): Promise<{
  readonly url: string;
  readonly seen: string[];
  close(): Promise<void>;
}> {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(
      `${req.method ?? ""} ${req.url ?? ""} auth=${req.headers["proxy-authorization"] ?? ""}`,
    );
    res.end(`proxied ${req.url ?? ""}`);
  });
  server.on("connect", (req, socket) => {
    seen.push(`CONNECT ${req.url ?? ""} auth=${req.headers["proxy-authorization"] ?? ""}`);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  const port = await listenLoopback(server);
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

it("reports a proxy bind failure and removes the temporary listeners", async (t) => {
  const server = http.createServer();
  const expected = new Error("loopback binding denied");
  const errorListeners = server.listenerCount("error");
  const listeningListeners = server.listenerCount("listening");
  t.mock.method(server, "listen", () => {
    queueMicrotask(() => server.emit("error", expected));
    return server;
  });
  await assert.rejects(listenLoopback(server), (error: unknown) => error === expected);
  assert.equal(server.listenerCount("error"), errorListeners);
  assert.equal(server.listenerCount("listening"), listeningListeners);
});

describe("@pob4agents/platform HTTP transport proxy", () => {
  it("sends HTTP through the proxy with its credentials and tunnels HTTPS", async (t) => {
    const proxy = await startRecordingProxy();
    t.after(() => proxy.close());
    const transport = createNodeHttpTransport(
      proxy.url.replace("http://", "http://u%40x:p%3Aw@"),
      {},
    );
    const resp = await transport({ url: "http://upstream.invalid/a?b=1", method: "GET" });
    assert.equal(Buffer.from(resp.body).toString("utf8"), "proxied http://upstream.invalid/a?b=1");
    await assert.rejects(
      transport({ url: "https://upstream.invalid/x", method: "GET", timeoutMs: 5_000 }),
    );
    const basic = `Basic ${Buffer.from("u@x:p:w").toString("base64")}`;
    assert.deepEqual(proxy.seen, [
      `GET http://upstream.invalid/a?b=1 auth=${basic}`,
      `CONNECT upstream.invalid:443 auth=${basic}`,
    ]);
  });

  it("goes direct for NO_PROXY hosts", async (t) => {
    const proxy = await startRecordingProxy();
    t.after(() => proxy.close());
    const transport = createNodeHttpTransport(proxy.url, { NO_PROXY: "upstream.invalid" });
    await transport({ url: "http://upstream.invalid/x", method: "GET", timeoutMs: 5_000 }).catch(
      () => null,
    );
    assert.deepEqual(proxy.seen, []);
  });

  it("fails at the deadline and closes the tunnel when the proxy accepts CONNECT and stalls", async () => {
    const tunnels: import("node:stream").Duplex[] = [];
    const tunnelClosed: Promise<void>[] = [];
    const stalling = http.createServer();
    stalling.on("connect", (_req, socket) => {
      tunnels.push(socket);
      // A client reset instead of a clean close must fail the test, not crash the run.
      socket.on("error", () => {});
      // The server side is half-open, so the client's hang-up arrives as an end of stream.
      tunnelClosed.push(
        new Promise((resolve) => {
          socket.once("end", () => resolve());
          socket.once("close", () => resolve());
        }),
      );
      // Read the client's TLS hello so the end of stream is seen.
      socket.resume();
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    });
    const port = await listenLoopback(stalling);
    try {
      const transport = createNodeHttpTransport(`http://127.0.0.1:${port}`, {});
      const started = Date.now();
      await assert.rejects(
        transport({ url: "https://upstream.invalid/x", method: "GET", timeoutMs: 300 }),
        /timed out after 300ms/,
      );
      assert.ok(Date.now() - started < 5_000);
      // A tunnel left open would keep the CLI process alive until the proxy hangs up.
      assert.equal(tunnelClosed.length, 1);
      await Promise.race([
        Promise.all(tunnelClosed),
        new Promise((_, reject) => setTimeout(() => reject(new Error("tunnel left open")), 2_000)),
      ]);
    } finally {
      for (const socket of tunnels) {
        socket.destroy();
      }
      await new Promise((resolve) => stalling.close(resolve));
    }
  });

  it("lets a body that keeps arriving run past the deadline", async () => {
    const origin = http.createServer((_req, res) => {
      res.writeHead(200);
      let sent = 0;
      const tick = setInterval(() => {
        res.write("x");
        sent += 1;
        if (sent === 6) {
          clearInterval(tick);
          res.end();
        }
      }, 100);
    });
    const port = await listenLoopback(origin);
    try {
      const resp = await createNodeHttpTransport(
        null,
        {},
      )({
        url: `http://127.0.0.1:${port}/`,
        method: "GET",
        timeoutMs: 300,
      });
      assert.equal(Buffer.from(resp.body).toString("utf8"), "xxxxxx");
    } finally {
      await new Promise((resolve) => origin.close(resolve));
    }
  });

  it("leaves no deadline behind when the request cannot even be built", async () => {
    const transport = createNodeHttpTransport(null, {});
    await assert.rejects(
      transport({
        url: "http://127.0.0.1:9/",
        method: "GET",
        headers: { "X-Probe": "a\nb" },
        timeoutMs: 50,
      }),
      { code: "ERR_INVALID_CHAR" },
    );
    // A leftover deadline would throw from its timer here and fail the run.
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
});
