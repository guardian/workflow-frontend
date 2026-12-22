import { setTimeout } from "node:timers/promises";
import { getContainerRuntimeClient } from "testcontainers";
import { BASE_DOMAIN, STACK_URLS } from "./constants";
import {
    DATASTORE_NAME, HOST_COMPOSER_HTTP_PORT, HOST_FRONTEND_PORT, HOST_OIDC_PORT, LOCALSTACK_ROUTE_HOST,
    MOCK_WIREMOCK_CONFIGS, OIDC_DISCOVERY_DOCUMENT_URL,
} from "./stack/containers";

const HEALTHCHECK_ATTEMPTS = 3;
const HEALTHCHECK_TIMEOUT_MS = 2_000;
const STACK_READY_PATH = "/__workflow-e2e/ready";
export const WORKFLOW_STACK_LABEL = "com.gu.workflow.e2e-stack";

async function listStackContainers(): Promise<string[]> {
    const { container } = await getContainerRuntimeClient();
    return (await container.list())
        .filter(({ Labels }) => Labels[WORKFLOW_STACK_LABEL] === "true")
        .flatMap(({ Names }) => Names);
}

export async function publishStackReadiness(signal: AbortSignal): Promise<void> {
    const response = await fetch(`http://localhost:${HOST_COMPOSER_HTTP_PORT}/__admin/mappings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            request: { method: "GET", urlPath: STACK_READY_PATH },
            response: { status: 200 },
        }),
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(HEALTHCHECK_TIMEOUT_MS)]),
    });

    await response.body?.cancel();

    if (!response.ok) {
        throw new Error(`Could not publish Workflow stack readiness: WireMock returned HTTP ${response.status}`);
    }
}

function isConnectionRefused(error: unknown): boolean {
    if (typeof error !== "object" || error === null) {
        return false;
    }

    if (error instanceof AggregateError) {
        return error.errors.length > 0 && error.errors.every(isConnectionRefused);
    }

    if ("code" in error) {
        return error.code === "ECONNREFUSED";
    }

    return "cause" in error && isConnectionRefused(error.cause);
}

async function probeEndpoint(url: string, signal?: AbortSignal, attempts = 1) {
    let failure: string | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
        signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(HEALTHCHECK_TIMEOUT_MS);
        try {
            const response = await fetch(url, {
                redirect: "manual",
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            });
            await response.body?.cancel().catch(() => { });
            signal?.throwIfAborted();

            if (response.status === 200) {
                return { state: "healthy" as const };
            }

            failure = `HTTP ${response.status}`;
        } catch (error) {
            signal?.throwIfAborted();

            if (isConnectionRefused(error)) {
                break;
            }

            const cause = error instanceof Error ? error.cause ?? error : error;
            failure = cause instanceof Error ? cause.message : String(cause);
        }
    }
    return failure === undefined
        ? { state: "refused" as const, failure: "connection refused" }
        : { state: "unavailable" as const, failure };
}

async function checkRoutedStack(signal?: AbortSignal, workflowAttempts = 1): Promise<"healthy" | "missing"> {
    const endpoints: { name: string; url: string; attempts?: number }[] = [
        { name: "Workflow", url: `${STACK_URLS.baseUrl}/management/healthcheck`, attempts: workflowAttempts },
        { name: "OIDC", url: OIDC_DISCOVERY_DOCUMENT_URL },
        { name: "Datastore", url: `https://${DATASTORE_NAME}.${BASE_DOMAIN}/management/healthcheck` },
        { name: "LocalStack", url: `https://${LOCALSTACK_ROUTE_HOST}/_localstack/health` },
        ...Object.values(MOCK_WIREMOCK_CONFIGS).map(({ name, hostname }) => ({
            name, url: `https://${hostname}.${BASE_DOMAIN}/__admin/health`,
        })),
    ];
    const results = await Promise.all(endpoints.map(async ({ name, url, attempts }) => ({
        name, ...await probeEndpoint(url, signal, attempts),
    })));

    if (results.every(({ state }) => state === "healthy")) {
        const readiness = await probeEndpoint(`${STACK_URLS.mockComposerApiUrl}${STACK_READY_PATH}`, signal);
        if (readiness.state === "healthy") return "healthy";
        throw new Error(`The Workflow stack is not ready (${readiness.failure}). Wait for seeding to finish or restart dev:local.`);
    }

    if (results.every(({ state }) => state === "refused")) return "missing";

    const failures = results.flatMap((result) =>
        result.state === "healthy" ? [] : [`${result.name}: ${result.failure}`],
    );

    throw new Error(`Existing Workflow stack is not healthy (${failures.join(", ")}). Wait for it or stop it before retrying.`);
}

export async function checkSharedStack(signal?: AbortSignal, listContainers = listStackContainers): Promise<"healthy" | "missing"> {
    const status = await checkRoutedStack(signal, HEALTHCHECK_ATTEMPTS);

    if (status === "healthy") return status;

    const [frontend, oidc] = await Promise.all([
        probeEndpoint(`http://localhost:${HOST_FRONTEND_PORT}/management/healthcheck`, signal),
        probeEndpoint(`http://localhost:${HOST_OIDC_PORT}/.well-known/openid-configuration`, signal),
    ]);

    if (frontend.state !== "refused" || oidc.state !== "refused") {
        throw new Error("The Workflow stack is not reachable via Chekov, but Workflow or OIDC is still listening. Stop the existing stack or restore Chekov before retrying.");
    }

    signal?.throwIfAborted();
    const containers = await listContainers();
    signal?.throwIfAborted();

    if (containers.length > 0) {
        throw new Error(`The Workflow stack is not reachable via Chekov, but containers are still running: ${containers.join(", ")}. Stop the existing stack before retrying.`);
    }

    return "missing";
}

export async function waitForRoutedStack(signal: AbortSignal): Promise<void> {
    for (let attempt = 1; ; attempt++) {
        try {
            if (await checkRoutedStack(signal) === "healthy") return;
            throw new Error("All Workflow stack routes refused connections via Chekov");
        } catch (error) {
            signal.throwIfAborted();
            if (attempt === HEALTHCHECK_ATTEMPTS) throw error;
        }
        await setTimeout(500, undefined, { signal });
    }
}
