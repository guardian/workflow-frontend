import {
    createCleanupTaskRunner,
    createStackDiagnostics,
    createStackResourceTracker,
    createStartupTaskRunner,
    createTrackedContainerStarter,
    parallel,
    sequence,
    waitForHttpReady,
    withContainerExitWatch,
    type StackDiagnostics,
} from "@guardian/end-to-end-testing";
import { Network, type StartedNetwork, type StartedTestContainer } from "testcontainers";
import { E2E_LOG_ROOT } from "../constants";
import { generatePanDomainKeys } from "../pan-domain-keys";
import { seedDatabase } from "./seed-database";
import { seedS3 } from "./seed-s3";
import { seedSecrets } from "./seed-secrets";
import { seedDynamodb } from "./seed-dynamodb";
import { clearSharedStackInfo, writeSharedStackInfo } from "../shared-stack";
import {
    awsContainer,
    mockWiremockContainer,
    MOCK_WIREMOCK_CONFIGS,
    dbContainer,
    datastoreContainer,
    chekovContainer,
    oidcProviderContainer,
    workflowContainer,
    APPLICATION_HEALTH_PATH,
    CONTAINER_FRONTEND_PORT,
    DATASTORE_PORT,
    CAPI_HOSTNAME,
    COMPOSER_HOSTNAME,
    TELEMETRY_HOSTNAME,
} from "./containers";

type StartupContext = {
    network?: StartedNetwork;
    db?: StartedTestContainer;
    aws?: StartedTestContainer;
    workflow?: StartedTestContainer;
    datastore?: StartedTestContainer;
};

function requireStarted<Resource>(resource: Resource | undefined, name: string): Resource {
    if (resource === undefined) throw new Error(`Stack startup did not start ${name}`);
    return resource;
}

export type LocalStack = {
    baseUrl: string;
    /** Host URL of the CAPI mock, including its WireMock admin API. */
    mockApiUrl: string;
    /** Base URL of the Composer mock's admin API, for querying its request journal. */
    mockComposerApiUrl: string;
    /** Base URL of the telemetry mock's admin API, for querying its request journal. */
    mockTelemetryApiUrl: string;
    stop(): Promise<void>;
};

export interface StartLocalStackOptions {
    signal?: AbortSignal;
    diagnostics?: StackDiagnostics;
    mode?: "dev" | "prod";
}

export async function startLocalStack(
    e2eRoot: string,
    options: StartLocalStackOptions = {},
): Promise<LocalStack> {
    const { mode = "dev", signal } = options;
    const diagnostics = options.diagnostics ?? createStackDiagnostics(E2E_LOG_ROOT);
    const resources = createStackResourceTracker();
    const startup = new AbortController();
    const startContainer = createTrackedContainerStarter(resources, diagnostics, startup.signal);
    const abortStartup = () => startup.abort(signal?.reason);
    const { step, run } = createStartupTaskRunner<StartupContext>(diagnostics, startup);
    let cleanup: Promise<void> | undefined;

    function waitForApplicationReady(container: StartedTestContainer, port: number, name: string) {
        const url = `http://${container.getHost()}:${container.getMappedPort(port)}${APPLICATION_HEALTH_PATH}`;
        return withContainerExitWatch(container, { name, signal: startup.signal }, (readinessSignal) =>
            waitForHttpReady(url, {
                signal: readinessSignal,
                timeoutMs: 10 * 60 * 1_000,
                acceptStatus: (status) => status === 200,
            }));
    }

    function stop(): Promise<void> {
        return cleanup ??= cleanupStack();
    }

    async function cleanupStack(): Promise<void> {
        const cleanupTasks = createCleanupTaskRunner(diagnostics);
        try {
            if (diagnostics.live) console.log();
            const failures = await cleanupTasks.run([sequence("Cleanup", [
                ...cleanupTasks.ownedResourceSteps(resources),
                cleanupTasks.step("remove:metadata", async () => clearSharedStackInfo(e2eRoot, diagnostics.runId)),
            ])], {});
            if (failures > 0) throw new Error(`Stack cleanup failed. See ${diagnostics.directory}/stack.log`);
        } finally {
            diagnostics.flush();
            if (diagnostics.live) console.log();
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
            e2eRoot,
        });
        const baseUrl = "https://workflow.local.dev-gutools.co.uk";
        const connection = {
            baseUrl,
            mockApiUrl: `https://${CAPI_HOSTNAME}.local.dev-gutools.co.uk`,
            mockComposerApiUrl: `https://${COMPOSER_HOSTNAME}.local.dev-gutools.co.uk`,
            mockTelemetryApiUrl: `https://${TELEMETRY_HOSTNAME}.local.dev-gutools.co.uk`,
        };

        if (diagnostics.live) console.log();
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
                sequence("workflow", [
                    step("start:workflow", async (context) => {
                        context.workflow = await startContainer("workflow", workflowContainer({ ...containerOptions(context), mode }));
                    }),
                    step("check:workflow", ({ workflow }) =>
                        waitForApplicationReady(requireStarted(workflow, "workflow"), CONTAINER_FRONTEND_PORT, "workflow")),
                ]),
                step("start:oidc", (context) => startContainer("oidc", oidcProviderContainer(containerOptions(context)))),
                sequence("datastore", [
                    step("start:datastore", async (context) => {
                        context.datastore = await startContainer("datastore", datastoreContainer(containerOptions(context)));
                    }),
                    step("check:datastore", ({ datastore }) =>
                        waitForApplicationReady(requireStarted(datastore, "datastore"), DATASTORE_PORT, "datastore")),
                ]),
                ...Object.values(MOCK_WIREMOCK_CONFIGS).map((config) =>
                    step(`start:${config.name}`, (context) => startContainer(config.name,
                        mockWiremockContainer({ ...containerOptions(context), config }))),
                ),
            ]),
            // Datastore creates the schema during startup, so seed after it is ready.
            step("seed:datastore", ({ db }) => seedDatabase(requireStarted(db, "PostgreSQL"), e2eRoot)),
            step("publish:stack", async () => writeSharedStackInfo(e2eRoot, { ...connection, runId: diagnostics.runId })),
        ])], {}, signal);
        diagnostics.log(`stack ready at ${baseUrl}`);

        return { ...connection, stop };
    } catch (error) {
        await stop().catch((cleanupError) => diagnostics.error("cleanup:stack", cleanupError));
        throw error;
    } finally {
        signal?.removeEventListener("abort", abortStartup);
    }
}
