import { createStackDiagnostics } from "@guardian/end-to-end-testing";
import path from "node:path";
import { E2E_LOG_ROOT, STACK_URLS } from "./constants";
import { checkSharedStack } from "./shared-stack";
import { startLocalStack } from "./stack";
import { trackSetup } from "./state";

export async function prepareTestStack(
    e2eRoot: string,
    startStack = startLocalStack,
    logRoot = E2E_LOG_ROOT,
    signal?: AbortSignal,
    probeStack = checkSharedStack,
): Promise<(() => Promise<void>) | undefined> {
    const diagnostics = createStackDiagnostics(logRoot);

    try {
        const status = await diagnostics.recordStep("check:shared-stack", () => probeStack(signal));
        if (status === "healthy") {
            if (process.env.CI) {
                throw new Error("A healthy Workflow stack is already running. CI requires a fresh stack.");
            }
            diagnostics.log(`Reusing healthy shared stack at ${STACK_URLS.baseUrl}; it will be left running`);
            return;
        }

        signal?.throwIfAborted();
        const stack = await startStack(e2eRoot, { diagnostics, signal });
        return () => stack.stop();
    } catch (error) {
        diagnostics.error("setup:stack", error);
        throw error;
    }
}

export default async function globalSetup(): Promise<void> {
    const shutdown = new AbortController();
    const interrupt = (signal: NodeJS.Signals) => shutdown.abort(new Error(`Local stack interrupted by ${signal}`));
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);

    try {
        await trackSetup(prepareTestStack(path.resolve(__dirname, ".."), startLocalStack, E2E_LOG_ROOT, shutdown.signal));
    } finally {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", interrupt);
    }
}
