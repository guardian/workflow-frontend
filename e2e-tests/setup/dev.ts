import { createStackDiagnostics } from "@guardian/end-to-end-testing";
import { once } from "node:events";
import { constants } from "node:os";
import { E2E_LOG_ROOT } from "./constants";
import { startLocalStack, type LocalStack } from "./stack";

async function main(): Promise<void> {
    const e2eRoot = process.cwd();
    const diagnostics = createStackDiagnostics(E2E_LOG_ROOT);
    const shutdown = new AbortController();
    let stack: LocalStack | undefined;
    const terminated = once(shutdown.signal, "abort");
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

    function onSignal(signal: NodeJS.Signals): void {
        if (shutdown.signal.aborted) return;
        process.exitCode = 128 + constants.signals[signal];
        shutdown.abort(new Error(`Stack interrupted by ${signal}`));
    }

    for (const signal of signals) process.on(signal, onSignal);

    try {
        stack = await startLocalStack(e2eRoot, {
            exposeHostAuth: true,
            mode: process.env.APP_MODE === "prod" ? "prod" : "dev",
            signal: shutdown.signal,
            diagnostics,
        });
        shutdown.signal.throwIfAborted();
        if (stack.authUrl) {
            console.log(`\nTo authenticate a browser on your host, open: ${stack.authUrl}\nIt sets the auth cookie and redirects to the app.`);
        }
        console.log("Press Ctrl+C to stop.");
        process.stdin.resume();
        await terminated;
    } catch (error) {
        diagnostics.error("local:stack", error);
        process.exitCode ||= 1;
    } finally {
        try {
            process.stdin.pause();
            await stack?.stop();
        } catch (error) {
            diagnostics.error("cleanup:stack", error);
            process.exitCode ||= 1;
        } finally {
            for (const signal of signals) process.off(signal, onSignal);
        }
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode ||= 1;
});
