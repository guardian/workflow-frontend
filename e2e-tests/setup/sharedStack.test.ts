import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { prepareTestStack } from "../global-setup";
import globalTeardown from "../global-teardown";
import { readSharedStackInfo, writeSharedStackInfo } from "./sharedStack";
import { trackSetup } from "./state";

const connection = {
    baseUrl: "http://localhost:9091",
    panDomainPrivateKey: "test-key",
    mockApiUrl: "http://localhost:9080",
    mockComposerApiUrl: "http://localhost:9081",
    mockTelemetryApiUrl: "http://localhost:3132",
};

test("teardown waits for interrupted startup to clean up and log the error", async (context) => {
    context.mock.method(console, "log", () => { });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-stack-test-"));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const logRoot = path.join(root, "logs");
    const shutdown = new AbortController();
    const interruption = new Error("Local stack interrupted by SIGINT");
    let finishCleanup!: () => void;
    const cleanup = new Promise<void>((resolve) => { finishCleanup = resolve; });
    const setup = assert.rejects(trackSetup(prepareTestStack(root, async (_root, options) => {
        assert.equal(options?.signal, shutdown.signal);
        await cleanup;
        shutdown.signal.throwIfAborted();
        throw new Error("Expected stack startup to be interrupted");
    }, logRoot, shutdown.signal)), (error) => error === interruption);

    shutdown.abort(interruption);
    let teardownFinished = false;
    const teardown = globalTeardown().then(() => { teardownFinished = true; });
    try {
        await setImmediate();
        assert.equal(teardownFinished, false);
    } finally {
        finishCleanup();
        await Promise.all([setup, teardown]);
    }

    const [runId] = fs.readdirSync(logRoot);
    const log = fs.readFileSync(path.join(logRoot, runId, "stack.log"), "utf8");
    assert.match(log, /setup:stack\s+FAILED/);
    assert.match(log, /Local stack interrupted by SIGINT/);
});

for (const failure of ["HTTP 503 followed by connection refusals", "timeouts"] as const) {
    test(`refuses to start another stack after ${failure}`, async (context) => {
        context.mock.method(console, "log", () => { });
        context.mock.method(console, "error", () => { });
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-stack-test-"));
        context.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const shared = { ...connection, runId: "shared" };
        writeSharedStackInfo(root, shared);

        let responded = false;
        context.mock.method(globalThis, "fetch", async () => {
            if (failure === "timeouts") {
                throw new DOMException("Health check timed out", "TimeoutError");
            }
            if (!responded) {
                responded = true;
                return new Response(null, { status: 503 });
            }
            throw new TypeError("fetch failed", {
                cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
            });
        });

        let started = false;
        await assert.rejects(prepareTestStack(root, async () => {
            started = true;
            return { ...connection, async stop() { } };
        }, path.join(root, "logs")), /Shared stack at .* is not healthy/);

        assert.equal(started, false);
        assert.deepEqual(readSharedStackInfo(root), shared);
    });
}
