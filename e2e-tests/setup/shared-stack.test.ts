import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { prepareTestStack } from "./global-setup";
import globalTeardown from "./global-teardown";
import { checkSharedStack } from "./shared-stack";
import { trackSetup } from "./state";

const connection = {
    baseUrl: "http://localhost:9091",
    mockApiUrl: "http://localhost:9080",
    mockComposerApiUrl: "http://localhost:9081",
    mockTelemetryApiUrl: "http://localhost:3132",
};

function connectionRefused() {
    return new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
}

test("teardown waits for interrupted startup cleanup", async (context) => {
    context.mock.method(console, "log", () => { });
    context.mock.method(globalThis, "fetch", async () => { throw connectionRefused(); });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-stack-test-"));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const shutdown = new AbortController();
    const interruption = new Error("Local stack interrupted by SIGINT");
    let finishCleanup!: () => void;
    const cleanup = new Promise<void>((resolve) => { finishCleanup = resolve; });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });

    const setup = trackSetup(prepareTestStack(root, async (_root, options) => {
        assert.equal(options?.signal, shutdown.signal);
        markStarted();
        await cleanup;
        shutdown.signal.throwIfAborted();
        throw new Error("Expected stack startup to be interrupted");
    }, path.join(root, "logs"), shutdown.signal, (signal) => checkSharedStack(signal, async () => [])));

    await started;
    shutdown.abort(interruption);

    const setupRejected = assert.rejects(setup, (error) => error === interruption);
    const teardown = globalTeardown();

    try {
        assert.equal(await Promise.race([teardown, setImmediate("pending")]), "pending");
    } finally {
        finishCleanup();
        await Promise.all([setupRejected, teardown]);
    }
});

for (const failure of ["HTTP 503 followed by connection refusals", "timeouts"] as const) {
    test(`refuses to start another stack after ${failure}`, async (context) => {
        context.mock.method(console, "log", () => { });
        context.mock.method(console, "error", () => { });
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-stack-test-"));
        context.after(() => fs.rmSync(root, { recursive: true, force: true }));

        let responded = false;
        context.mock.method(globalThis, "fetch", async (url: string) => {
            if (failure === "timeouts" && url.includes("workflow-oidc.")) {
                throw new DOMException("Health check timed out", "TimeoutError");
            }
            if (failure !== "timeouts" && url.includes("https://workflow.") && !responded) {
                responded = true;
                return new Response(null, { status: 503 });
            }
            throw connectionRefused();
        });

        let started = false;
        await assert.rejects(prepareTestStack(root, async () => {
            started = true;
            return { ...connection, async stop() { } };
        }, path.join(root, "logs")), failure === "timeouts" ? /OIDC: Health check timed out/ : /Workflow: HTTP 503/);

        assert.equal(started, false);
    });
}

test("does not reuse a healthy stack while seeding is pending", async (context) => {
    context.mock.method(globalThis, "fetch", async (url: string) =>
        new Response(null, { status: url.endsWith("/__workflow-e2e/ready") ? 404 : 200 }),
    );
    await assert.rejects(checkSharedStack(), /stack is not ready \(HTTP 404\)/);
});

test("does not report an absent stack when only PostgreSQL remains", async (context) => {
    context.mock.method(globalThis, "fetch", async () => { throw connectionRefused(); });
    await assert.rejects(
        checkSharedStack(undefined, async () => ["/workflow-postgres"]),
        /containers are still running: \/workflow-postgres/,
    );
});
