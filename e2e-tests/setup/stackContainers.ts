import {
    createCleanupTaskRunner,
    createStackDiagnostics,
    createStackResourceTracker,
    createStartupTaskRunner,
    parallel,
    sequence,
    type StackDiagnostics,
} from "@guardian/end-to-end-testing";
import { randomUUID } from "node:crypto";
import { getContainerRuntimeClient, Network, type GenericContainer, type StartedNetwork, type StartedTestContainer } from "testcontainers";
import { E2E_LOG_ROOT } from "./constants";
import { generatePanDomainKeys } from "./panDomainKeys";
import { createPanDomainCookie } from "./panDomainCookie";
import { seedDatabase } from "./stack/seedDatabase";
import { seedS3 } from "./stack/seedS3";
import { seedSecrets } from "./stack/seedSecrets";
import { seedDynamodb } from "./stack/seedDynamodb";
import { clearSharedStackInfo, writeSharedStackInfo } from "./sharedStack";
import {
    awsContainer,
    mockWiremockContainer,
    MOCK_WIREMOCK_CONFIGS,
    dbContainer,
    datastoreContainer,
    chekovContainer,
    authRedirectContainer,
    workflowContainer,
    NGINX_PORT,
    CAPI_HOSTNAME,
    COMPOSER_HOSTNAME,
    TELEMETRY_HOSTNAME,
} from "./stack/containers";

const START_ATTEMPT_LABEL = "uk.co.guardian.workflow.e2e.start-attempt";

type StartupContext = {
    network?: StartedNetwork;
    db?: StartedTestContainer;
    aws?: StartedTestContainer;
    auth?: StartedTestContainer;
};

function requireStarted<Resource>(resource: Resource | undefined, name: string): Resource {
    if (resource === undefined) throw new Error(`Stack startup did not start ${name}`);
    return resource;
}

async function removeFailedStart(attempt: string): Promise<void> {
    const { dockerode } = (await getContainerRuntimeClient()).container;
    const matches = await dockerode.listContainers({
        all: true,
        filters: { label: [`${START_ATTEMPT_LABEL}=${attempt}`] },
    });
    for (const { Id } of matches) {
        await dockerode.getContainer(Id).remove({ force: true, v: true }).catch((error: unknown) => {
            if (!(error instanceof Error && "statusCode" in error && error.statusCode === 404)) throw error;
        });
    }
}

export type LocalStack = {
    baseUrl: string;
    panDomainPrivateKey: string;
    /** Host URL of the CAPI mock, including its WireMock admin API. */
    mockApiUrl: string;
    /** Host URL that sets the auth cookie and redirects to the app. */
    authUrl?: string;
    /** Base URL of the Composer mock's admin API, for querying its request journal. */
    mockComposerApiUrl: string;
    /** Base URL of the telemetry mock's admin API, for querying its request journal. */
    mockTelemetryApiUrl: string;
    stop(): Promise<void>;
};

export interface StartLocalStackOptions {
    signal?: AbortSignal;
    diagnostics?: StackDiagnostics;
    /**
     * Front the stack with a container that sets the pan-domain auth cookie on
     * /cookie and proxies all other paths to the frontend container, so
     * the stack can be used from a browser on the host without the real OAuth
     * flow. Off by default so automated test runs don't bind the fixed host port.
     */
    exposeHostAuth?: boolean;
}

export async function startLocalStack(
    e2eRoot: string,
    options: StartLocalStackOptions = {},
): Promise<LocalStack> {
    const { exposeHostAuth = false, signal } = options;
    const diagnostics = options.diagnostics ?? createStackDiagnostics(E2E_LOG_ROOT);
    const resources = createStackResourceTracker();
    const startup = new AbortController();
    const abortStartup = () => startup.abort(signal?.reason);
    const { step, run } = createStartupTaskRunner<StartupContext>(diagnostics, startup);
    let cleanup: Promise<void> | undefined;

    function stop(): Promise<void> {
        return cleanup ??= cleanupStack();
    }

    function startContainer(name: string, container: GenericContainer): Promise<StartedTestContainer> {
        const attempt = randomUUID();
        return resources.startContainer(
            name,
            () => container.withLabels({ [START_ATTEMPT_LABEL]: attempt }).start(),
            () => removeFailedStart(attempt),
        );
    }

    async function cleanupStack(): Promise<void> {
        const { containers, network } = resources.getOwnedResources();
        const cleanupTasks = createCleanupTaskRunner(diagnostics);
        try {
            const failures = await cleanupTasks.run([sequence("Cleanup", [
                {
                    ...parallel("Stop containers", containers.map(({ name, stop }) => cleanupTasks.step(`stop:${name}`, stop))),
                    enabled: containers.length > 0,
                },
                { ...cleanupTasks.step("remove:network", async () => network?.stop()), enabled: network !== undefined },
                cleanupTasks.step("remove:metadata", async () => clearSharedStackInfo(e2eRoot, diagnostics.runId)),
            ])], {});
            if (failures > 0) throw new Error(`Stack cleanup failed. See ${diagnostics.directory}/stack.log`);
        } finally {
            diagnostics.flush();
            diagnostics.log(`diagnostics retained: ${diagnostics.directory}`);
        }
    }

    if (signal?.aborted) abortStartup();
    else signal?.addEventListener("abort", abortStartup, { once: true });

    try {
        startup.signal.throwIfAborted();
        const panDomainKeys = generatePanDomainKeys();
        diagnostics.addSecrets([panDomainKeys.privateKeyPem]);
        const containerOptions = (context: StartupContext) => ({
            network: requireStarted(context.network, "network"),
            diagnostics,
            e2eRoot,
        });
        const baseUrl = "https://workflow.local.dev-gutools.co.uk";
        const connection = {
            baseUrl,
            panDomainPrivateKey: panDomainKeys.privateKeyPem,
            mockApiUrl: `https://${CAPI_HOSTNAME}.local.dev-gutools.co.uk`,
            mockComposerApiUrl: `https://${COMPOSER_HOSTNAME}.local.dev-gutools.co.uk`,
            mockTelemetryApiUrl: `https://${TELEMETRY_HOSTNAME}.local.dev-gutools.co.uk`,
        };

        await run([sequence("Startup", [
            step("create:network", async (context) => {
                context.network = await resources.startNetwork(() => new Network().start());
            }),
            parallel("Infrastructure", [
                step("start:postgres", async (context) => {
                    context.db = await startContainer("postgres", dbContainer(containerOptions(context)));
                }),
                step("start:chekov", (context) => startContainer("chekov",
                    chekovContainer(e2eRoot, containerOptions(context).network, diagnostics))),
                sequence("LocalStack", [
                    step("start:localstack", async (context) => {
                        context.aws = await startContainer("localstack", awsContainer(containerOptions(context)));
                    }),
                    parallel("Seed AWS services", [
                        step("seed:s3", ({ aws }) => seedS3(requireStarted(aws, "LocalStack"), e2eRoot, panDomainKeys)),
                        step("seed:dynamodb", ({ aws }) => seedDynamodb(requireStarted(aws, "LocalStack"), e2eRoot)),
                        step("seed:secretsmanager", ({ aws }) => seedSecrets(requireStarted(aws, "LocalStack"))),
                    ]),
                ]),
            ]),
            parallel("Applications and mocks", [
                step("start:workflow", (context) => startContainer("workflow", workflowContainer(containerOptions(context)))),
                step("start:datastore", (context) => startContainer("datastore", datastoreContainer(containerOptions(context)))),
                ...Object.values(MOCK_WIREMOCK_CONFIGS).map((config) =>
                    step(`start:${config.name}`, (context) => startContainer(config.name,
                        mockWiremockContainer({ ...containerOptions(context), config }))),
                ),
            ]),
            // Datastore creates the schema during startup, so seed after it is ready.
            step("seed:datastore", ({ db }) => seedDatabase(requireStarted(db, "PostgreSQL"), e2eRoot)),
            {
                ...sequence("Host browser authentication", [
                    step("start:auth-redirect", async (context) => {
                        const cookieValue = createPanDomainCookie(
                            panDomainKeys.privateKeyPem, "default", 12 * 60 * 60 * 1000,
                        );
                        diagnostics.addSecrets([cookieValue]);
                        context.auth = await startContainer("auth-redirect",
                            authRedirectContainer({ ...containerOptions(context), cookieValue }));
                    }),
                    step("check:cookie", async ({ auth }) => {
                        const container = requireStarted(auth, "auth redirect");
                        const cookieUrl = `http://${container.getHost()}:${container.getMappedPort(NGINX_PORT)}/cookie`;
                        const response = await fetch(cookieUrl, {
                            redirect: "manual",
                            signal: AbortSignal.any([startup.signal, AbortSignal.timeout(10_000)]),
                        });
                        await response.body?.cancel();

                        if (response.status !== 302 || !response.headers.get("set-cookie")?.includes("gutoolsAuth-assym=")) {
                            throw new Error("Auth proxy cookie endpoint must set a pan-domain authentication cookie and return HTTP 302");
                        }
                    }),
                ]),
                enabled: exposeHostAuth,
            },
            step("publish:stack", async () => writeSharedStackInfo(e2eRoot, { ...connection, runId: diagnostics.runId })),
        ])], {}, signal);
        diagnostics.log(`stack ready at ${baseUrl}`);

        const authUrl = exposeHostAuth ? `${baseUrl}/cookie` : undefined;
        return { ...connection, authUrl, stop };
    } catch (error) {
        await stop().catch((cleanupError) => diagnostics.error("cleanup:stack", cleanupError));
        throw error;
    } finally {
        signal?.removeEventListener("abort", abortStartup);
    }
}
