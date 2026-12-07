import { createStackDiagnostics } from "@guardian/end-to-end-testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { GenericContainer, Network, type StartedNetwork, type StartedTestContainer } from "testcontainers";
import { readSharedStackInfo, writeSharedStackInfo } from "./sharedStack";
import { startLocalStack } from "./stackContainers";

test("interrupted startup waits for containers and preserves the interruption when cleanup fails", { timeout: 5_000 }, async (context) => {
    context.mock.method(console, "log", () => { });
    const e2eRoot = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-startup-test-"));
    context.after(() => fs.rmSync(e2eRoot, { recursive: true, force: true }));
    const diagnostics = createStackDiagnostics(path.join(e2eRoot, "target", "logs"));
    const otherStackInfo = {
        runId: "other-run",
        baseUrl: "http://localhost:9090",
        panDomainPrivateKey: "test-key",
        mockApiUrl: "http://localhost:9080",
        mockComposerApiUrl: "http://localhost:9081",
        mockTelemetryApiUrl: "http://localhost:3132",
    };
    writeSharedStackInfo(e2eRoot, otherStackInfo);

    const stopped: string[] = [];
    const network = {
        getId: () => "test-network-id",
        getName: () => "test-network",
        async stop() { stopped.push("network"); },
    } as unknown as StartedNetwork;
    context.mock.method(Network.prototype, "start", async () => network);

    let releaseContainerStarts!: () => void;
    const containerStartsReleased = new Promise<void>((resolve) => { releaseContainerStarts = resolve; });
    const expectedInfrastructureStarts = 3;
    let signalAllInfrastructureStartsPending!: () => void;
    const allInfrastructureStartsPending = new Promise<void>((resolve) => { signalAllInfrastructureStartsPending = resolve; });
    let containerStartCount = 0;
    const startContainerMock = context.mock.method(GenericContainer.prototype, "start", async () => {
        const stopShouldFail = ++containerStartCount === 1;
        if (containerStartCount === expectedInfrastructureStarts) signalAllInfrastructureStartsPending();
        await containerStartsReleased;
        return {
            async stop() {
                stopped.push("container");
                if (stopShouldFail) throw new Error("Container stop failed");
            },
        } as unknown as StartedTestContainer;
    });

    const shutdown = new AbortController();
    const interruption = new Error("Stack interrupted");
    const startup = startLocalStack(e2eRoot, { diagnostics, signal: shutdown.signal });
    const startupRejectsWithInterruption = assert.rejects(startup, (error) => error === interruption);

    try {
        await Promise.race([allInfrastructureStartsPending, startup]);
        shutdown.abort(interruption);
        await setImmediate();
        assert.deepEqual(stopped, []);
    } finally {
        shutdown.abort(interruption);
        releaseContainerStarts();
        await startupRejectsWithInterruption;
    }

    assert.deepEqual(stopped, ["container", "container", "container", "network"]);
    assert.equal(startContainerMock.mock.callCount(), expectedInfrastructureStarts);
    assert.deepEqual(readSharedStackInfo(e2eRoot), otherStackInfo);
    assert.match(fs.readFileSync(path.join(diagnostics.directory, "stack.log"), "utf8"), /Container stop failed/);
});