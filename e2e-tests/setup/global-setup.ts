import { createStackDiagnostics } from "@guardian/end-to-end-testing";
import path from "node:path";
import { E2E_LOG_ROOT } from "./constants";
import { checkSharedStack, readSharedStackInfo } from "./shared-stack";
import { startLocalStack } from "./stack";
import { trackSetup } from "./state";

export async function prepareTestStack(
    e2eRoot: string,
    startStack = startLocalStack,
    logRoot = E2E_LOG_ROOT,
    signal?: AbortSignal,
): Promise<(() => Promise<void>) | undefined> {
    const diagnostics = createStackDiagnostics(logRoot);

    try {
        const shared = readSharedStackInfo(e2eRoot);
        if (shared) {
            const status = await diagnostics.recordStep("check:shared-stack", () =>
                checkSharedStack(shared.baseUrl),
            );
            if (status === "healthy") {
                diagnostics.log(`Reusing healthy shared stack at ${shared.baseUrl}; it will be left running`);
                return;
            }
            if (status !== "missing") {
                throw new Error(
                    `Shared stack at ${shared.baseUrl} is not healthy and may still hold its ports. ` +
                    "Wait for recompilation or restart it from its dev:local terminal, then retry.",
                );
            }
            diagnostics.log(
                "Shared frontend is no longer listening; starting a new stack. " +
                "If ports are still in use, stop the old dev:local process and retry.",
            );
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
