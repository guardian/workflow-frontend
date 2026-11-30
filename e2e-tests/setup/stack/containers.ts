import path from "path";
import fs from "fs";
import os from "os";
import { setTimeout as delay } from "timers/promises";
import {
    GenericContainer,
    StartedNetwork,
    StartedTestContainer,
    Wait,
} from "testcontainers";
import { buildImage } from "./dockerHelpers";
import type { StackDiagnostics } from "../stackDiagnostics";

// LocalStack accepts any credentials by default (signature validation is off);
// the conventional dummy pair keeps the SDKs and awslocal happy.
export const S3_ACCESS_KEY_ID = "test";
export const S3_SECRET_ACCESS_KEY = "test";
const LOCALSTACK_HOST = "localstack";
const LOCALSTACK_ROUTE_HOST = `${LOCALSTACK_HOST}.local.dev-gutools.co.uk`;
const S3_ENDPOINT_HOST = `s3.${LOCALSTACK_ROUTE_HOST}`;
const S3_ROUTE_ALIASES = [
    S3_ENDPOINT_HOST,
    `permissions-cache.${S3_ENDPOINT_HOST}`,
    `pan-domain-auth-settings.${S3_ENDPOINT_HOST}`,
];
// LocalStack serves every enabled service (S3, DynamoDB, ...) on this one port.
const LOCALSTACK_PORT = 4566;
// Stock LocalStack image; the buckets/objects and DynamoDB table the app reads
// are seeded from the host after start, so no custom image build is needed.
const LOCALSTACK_IMAGE = "localstack/localstack:4";

// All mocks share one WireMock image; each container only bind-mounts a
// different fixture root (mappings/ + __files/) and tweaks its command flags.
const WIREMOCK_IMAGE = "wiremock/wiremock:3.13.2";
// The auth-redirect container is stock nginx with a bind-mounted config template.
const AUTH_REDIRECT_IMAGE = "nginx:alpine";
const CHEKOV_IMAGE = "ghcr.io/guardian/chekov/nginx:sha-4841ed355fb10451dc697ef164a59fba01f7dfbc";
// WireMock is told to read its stubs from this bind-mounted dir rather than the
// image default (/home/wiremock), so nothing in the base image is shadowed.
const WIREMOCK_ROOT_DIR = "/wiremock-root";

export const WIREMOCK_HTTP_PORT = 80;
// Fixed host port for the optional host-browser auth-cookie endpoint. Kept
// stable (and forwarded in the devcontainer) so it can be bookmarked.
export const NGINX_PORT = 80;
const HOST_AUTH_PORT = 9090;
export const CONTAINER_FRONTEND_PORT = 9090;
// Container name and upstream the auth-redirect container proxies non-login
// traffic to; resolved inside the Docker network at request time.
const FRONTEND_NAME = "workflow-frontend";
const FRONTEND_HOSTNAME = "workflow";
const FRONTEND_UPSTREAM = `${FRONTEND_NAME}:${CONTAINER_FRONTEND_PORT}`;
const DATASTORE_NAME = "workflow-datastore";
export const CAPI_HOSTNAME = "iam-preview-content";
const PREFERENCES_HOSTNAME = "preferences";
const TAG_MANAGER_HOSTNAME = "tagmanager";
export const COMPOSER_HOSTNAME = "composer";
const HOST_COMPOSER_HTTP_PORT = 9081;
const PRESENCE_HOSTNAME = "presence";
const HOST_PRESENCE_HTTP_PORT = 9070;
export const TELEMETRY_HOSTNAME = "user-telemetry";
const HOST_TELEMETRY_HTTP_PORT = 3132;

interface ContainerOptions {
    network: StartedNetwork;
    diagnostics: StackDiagnostics;
}

interface AppContainerOptions extends ContainerOptions {
    e2eRoot: string;
    image: GenericContainer;
}

interface ImageOptions {
    e2eRoot: string;
    buildContext: string;
    diagnostics: StackDiagnostics;
}

export async function startAws({
    network,
    diagnostics,
}: ContainerOptions): Promise<StartedTestContainer> {
    return new GenericContainer(LOCALSTACK_IMAGE)
        .withName(LOCALSTACK_HOST)
        .withLabels({
            "devcontainer.hostname": LOCALSTACK_HOST,
            "devcontainer.application.port": String(LOCALSTACK_PORT),
        })
        .withNetwork(network)
        .withEnvironment({
            SERVICES: "s3,dynamodb,secretsmanager",
            AWS_DEFAULT_REGION: "eu-west-1",
        })
        .withLogConsumer((stream) => diagnostics.capture("containers", "localstack", stream))
        .withExposedPorts(LOCALSTACK_PORT)
        .withWaitStrategy(
            Wait.forHttp("/_localstack/health", LOCALSTACK_PORT)
                .forStatusCode(200)
                .forResponsePredicate((response) => {
                    const { services } = JSON.parse(response);
                    return ["s3", "dynamodb"].every((service) =>
                        ["available", "running"].includes(services?.[service]),
                    );
                }),
        )
        .withStartupTimeout(5 * 60 * 1000)
        .start();
}

export async function registerAwsAliases(
    chekovContainer: StartedTestContainer,
): Promise<void> {
    for (const alias of S3_ROUTE_ALIASES) {
        const deadline = Date.now() + 30_000;
        while (true) {
            const result = await chekovContainer.exec([
                "curl",
                "--fail-with-body",
                "--silent",
                "--show-error",
                "--max-time", "10",
                "--data",
                new URLSearchParams({ sourceHostname: LOCALSTACK_ROUTE_HOST, alias }).toString(),
                "http://127.0.0.1:18080/api/aliases",
            ]);
            if (result.exitCode === 0) {
                break;
            }
            if (Date.now() >= deadline) {
                throw new Error(`Failed to register Chekov alias ${alias}: ${result.output}`);
            }
            await delay(1000);
        }
    }
}

type MockPortMapping = number | { container: number; host: number };

interface MockWiremockConfig {
    /** Container name and log prefix for this mock. */
    name: string;
    /** fixtures/<dir> folder holding this mock's WireMock root (mappings/ + __files/). */
    fixtureDir: string;
    /** Hostname advertised to devcontainer-nginx. */
    hostname: string;
    /** Port to expose; a fixed host port is used only where one is required. */
    port: MockPortMapping;
    /** Disable WireMock response templating (e.g. presence serves a JS body verbatim). */
    templating?: boolean;
}

export const MOCK_WIREMOCK_CONFIGS: Record<string, MockWiremockConfig> = {
    capi: {
        name: "mock-capi",
        fixtureDir: "capi",
        hostname: CAPI_HOSTNAME,
        port: WIREMOCK_HTTP_PORT,
        templating: true,
    },
    composer: {
        name: "mock-composer",
        fixtureDir: "composer",
        hostname: COMPOSER_HOSTNAME,
        port: { container: HOST_COMPOSER_HTTP_PORT, host: HOST_COMPOSER_HTTP_PORT },
        templating: true,
    },
    presence: {
        name: "mock-presence",
        fixtureDir: "presence",
        hostname: PRESENCE_HOSTNAME,
        port: { container: HOST_PRESENCE_HTTP_PORT, host: HOST_PRESENCE_HTTP_PORT },
    },
    telemetry: {
        name: "mock-telemetry",
        fixtureDir: "telemetry",
        hostname: TELEMETRY_HOSTNAME,
        port: { container: HOST_TELEMETRY_HTTP_PORT, host: HOST_TELEMETRY_HTTP_PORT },
        templating: true,
    },
    preferences: {
        name: "mock-preferences",
        fixtureDir: "preferences",
        hostname: PREFERENCES_HOSTNAME,
        port: WIREMOCK_HTTP_PORT,
        templating: true,
    },
    tagmanager: {
        name: "mock-tagmanager",
        fixtureDir: "tagmanager",
        hostname: TAG_MANAGER_HOSTNAME,
        port: WIREMOCK_HTTP_PORT,
        templating: true,
    },
};

// Start one WireMock mock from the shared image, bind-mounting fixtures/<name>
// as its stub root. Runs as root so WireMock can bind the privileged port 80.
export async function startMockWiremock({
    config,
    e2eRoot,
    network,
    diagnostics,
}: ContainerOptions & {
    config: MockWiremockConfig;
    e2eRoot: string;
}): Promise<StartedTestContainer> {
    const containerPort = typeof config.port === "number" ? config.port : config.port.container;
    const command = [
        "--root-dir",
        WIREMOCK_ROOT_DIR,
        "--port",
        String(containerPort),
        "--verbose",
        ...(config.templating ? ["--local-response-templating"] : []),
    ];
    return new GenericContainer(WIREMOCK_IMAGE)
        .withName(config.name)
        .withLabels({ 
            "devcontainer.hostname": config.hostname,
            "devcontainer.application.port": String(containerPort),
        })
        .withUser("root")
        .withNetwork(network)
        .withBindMounts([
            {
                source: path.join(e2eRoot, "fixtures", config.fixtureDir),
                target: WIREMOCK_ROOT_DIR,
                mode: "ro",
            },
        ])
        .withCommand(command)
        .withLogConsumer((stream) => diagnostics.capture("containers", config.name, stream))
        .withExposedPorts(config.port)
        .withWaitStrategy(
            Wait.forHttp("/__admin/health", containerPort).forStatusCode(
                200,
            ),
        )
        .withStartupTimeout(2 * 60 * 1000)
        .start();
}

export async function startDb({
    network,
    diagnostics,
}: ContainerOptions): Promise<StartedTestContainer> {
    return new GenericContainer("postgres:17-alpine")
        .withName("workflow-postgres")
        .withNetwork(network)
        .withNetworkAliases("workflow-db-e2e.local.dev-gutools.co.uk")
        .withEnvironment({
            POSTGRES_USER: "workflow",
            POSTGRES_PASSWORD: "workflow",
            POSTGRES_DB: "workflow",
        })
        .withLogConsumer((stream) => diagnostics.capture("containers", "postgres", stream))
        .withExposedPorts(5432)
        .withHealthCheck({
            test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U workflow -d workflow"],
            interval: 1000,
            timeout: 3000,
            retries: 60,
        })
        .withWaitStrategy(Wait.forHealthCheck())
        .withStartupTimeout(2 * 60 * 1000)
        .start();
}

// Resolve the guardian/workflow backend checkout used as the source of the
// datastore build (.tool-versions) and its bind-mounted sources at runtime.
function getBackendDir(e2eRoot: string): string {
    return (
        process.env.WORKFLOW_BACKEND_DIR ??
        path.join(e2eRoot, "target/workflow-backend")
    );
}

// Bind-mount the devcontainer's persistent coursier/ivy cache volumes (see
// .devcontainer/*/devcontainer.json) into sbt containers as their dependency
// caches, so `sbt update`/`run` reuse artifacts already fetched from Maven
// Central across container/image rebuilds instead of re-downloading them.
// Falls back to no extra mounts when run outside that devcontainer.
function sbtCacheBindMounts(): { source: string; target: string; mode: "rw" }[] {
    const coursierCacheDir = process.env.DEVENV_COURSIER_CACHE_MOUNT_DIR;
    const ivyCacheDir = process.env.DEVENV_IVY_CACHE_MOUNT_DIR;
    const mounts: { source: string; target: string; mode: "rw" }[] = [];
    if (coursierCacheDir) {
        mounts.push({ source: coursierCacheDir, target: "/root/.cache/coursier", mode: "rw" });
    }
    if (ivyCacheDir) {
        mounts.push({ source: ivyCacheDir, target: "/root/.ivy2", mode: "rw" });
    }
    return mounts;
}

export function buildDatastoreImage({
    e2eRoot,
    buildContext,
    diagnostics,
}: ImageOptions): Promise<GenericContainer> {
    const backendDir = getBackendDir(e2eRoot);

    fs.mkdirSync(buildContext, { recursive: true });
    fs.copyFileSync(
        path.join(backendDir, ".tool-versions"),
        path.join(buildContext, ".tool-versions"),
    );
    fs.copyFileSync(
        path.join(e2eRoot, "images/datastore.Dockerfile"),
        path.join(buildContext, "datastore.Dockerfile"),
    );
    fs.copyFileSync(
        path.join(os.homedir(), ".local/share/mkcert/rootCA.pem"),
        path.join(buildContext, "rootCA.pem"),
    );
    return buildImage({
        context: buildContext,
        dockerfile: "datastore.Dockerfile",
        tag: `workflow-datastore-e2e:${diagnostics.runId}`,
        name: "datastore",
        diagnostics,
    });
}


export async function startDevcontainerNginx(
    e2eRoot: string,
    network: StartedNetwork,
    diagnostics: StackDiagnostics,
): Promise<StartedTestContainer> {
    const nginxDir = path.resolve(e2eRoot, "target/chekov");
    const certsDir = path.resolve(nginxDir, process.env.CERTS_DIR || "certs");
    const logsDir = path.join(nginxDir, "logs");
    fs.mkdirSync(certsDir, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });
    return new GenericContainer(CHEKOV_IMAGE)
        .withName("devcontainer-nginx")
        .withNetwork(network)
        .withBindMounts([
            { source: "/var/run/docker.sock", target: "/var/run/docker.sock", mode: "ro" },
            { source: certsDir, target: "/etc/nginx/certs", mode: "ro" },
            {
                source: path.join(os.homedir(), ".local/share/mkcert"),
                target: "/etc/nginx/mkcert",
                mode: "ro",
            },
            { source: logsDir, target: "/var/log/nginx", mode: "rw" },
            { source: logsDir, target: "/var/log/devcontainer-nginx", mode: "rw" },
        ])
        .withEnvironment({
            BASE_DOMAIN: "local.dev-gutools.co.uk",
            DOCKER_SOCKET: "/var/run/docker.sock",
            NGINX_CONFIG_PATH: "/etc/nginx/conf.d/generated.conf",
            TLS_CERT: "/etc/nginx/certs/wildcard.crt",
            TLS_KEY: "/etc/nginx/certs/wildcard.key",
            LOCAL_CA_CERT: "/etc/nginx/mkcert/rootCA.pem",
            LOCAL_CA_KEY: "/etc/nginx/mkcert/rootCA-key.pem",
            DEBOUNCE_MS: "500",
        })
        .withLogConsumer((stream) => diagnostics.capture("containers", "devcontainer-nginx", stream))
        .withExposedPorts(
            { container: 80, host: 80 },
            { container: 443, host: 443 },
        )
        .withWaitStrategy(Wait.forHealthCheck())
        .withStartupTimeout(2 * 60 * 1000)
        .start();
}

export async function startDatastore({
    e2eRoot,
    image,
    network,
    diagnostics,
}: AppContainerOptions): Promise<StartedTestContainer> {
    const backendDir = getBackendDir(e2eRoot);

    return image
        .withName(DATASTORE_NAME)
        .withLabels({ "devcontainer.hostname": DATASTORE_NAME })
        .withNetwork(network)
        // Mount the whole backend checkout so sbt runs from source without
        // baking it into the image. Read-write because sbt writes target/ dirs.
        .withBindMounts([
            { source: backendDir, target: "/workflow-backend", mode: "rw" },
            ...sbtCacheBindMounts(),
        ])
        .withLogConsumer((stream) => diagnostics.capture("containers", "datastore", stream))
        .withExposedPorts(9095)
        .withStartupTimeout(10 * 60 * 1000)
        .withWaitStrategy(
            Wait.forHttp("/management/healthcheck", 9095).forStatusCode(200)
        )
        .start();
}

export async function startAuthRedirect({
    e2eRoot,
    network,
    cookieValue,
    diagnostics,
}: ContainerOptions & {
    e2eRoot: string;
    cookieValue: string;
}): Promise<StartedTestContainer> {
    // nginx:alpine's entrypoint runs envsubst over /etc/nginx/templates/*.template
    // at startup, so bind-mounting the config template needs no image build.
    return new GenericContainer(AUTH_REDIRECT_IMAGE)
        // "nginx" in the name stops chekov treating this as a dev container and probing it.
        .withName("auth-redirect-nginx")
        .withNetwork(network)
        .withBindMounts([
            {
                source: path.join(
                    e2eRoot,
                    "fixtures/auth-redirect/auth-redirect.conf.template",
                ),
                target: "/etc/nginx/templates/default.conf.template",
                mode: "ro",
            },
        ])
        .withEnvironment({
            AUTH_COOKIE_NAME: "gutoolsAuth-assym",
            AUTH_COOKIE_VALUE: cookieValue,
            FRONTEND_UPSTREAM,
        })
        .withLogConsumer((stream) => diagnostics.capture("containers", "auth-redirect", stream))
        .withExposedPorts({ container: NGINX_PORT, host: HOST_AUTH_PORT })
        .withWaitStrategy(
            Wait.forHttp("/management/healthcheck", NGINX_PORT).forStatusCode(200),
        )
        .withStartupTimeout(2 * 60 * 1000)
        .start();
}

export function buildWorkflowImage({
    e2eRoot,
    buildContext,
    diagnostics,
}: ImageOptions): Promise<GenericContainer> {
    const repoRoot = path.resolve(e2eRoot, "..");

    fs.mkdirSync(buildContext, { recursive: true });
    fs.copyFileSync(
        path.join(repoRoot, ".tool-versions"),
        path.join(buildContext, ".tool-versions"),
    );
    fs.copyFileSync(
        path.join(e2eRoot, "images/workflow-frontend.Dockerfile"),
        path.join(buildContext, "workflow-frontend.Dockerfile"),
    );
    fs.copyFileSync(
        path.join(os.homedir(), ".local/share/mkcert/rootCA.pem"),
        path.join(buildContext, "rootCA.pem"),
    );
    return buildImage({
        context: buildContext,
        dockerfile: "workflow-frontend.Dockerfile",
        tag: `workflow-frontend-app-e2e:${diagnostics.runId}`,
        name: "workflow",
        diagnostics,
    });
}

export async function startWorkflow({
    e2eRoot,
    image,
    network,
    diagnostics,
}: AppContainerOptions): Promise<StartedTestContainer> {
    const repoRoot = path.resolve(e2eRoot, "..");

    return image
        .withName(FRONTEND_NAME)
        .withLabels({ "devcontainer.hostname": FRONTEND_HOSTNAME })
        .withNetwork(network)
        .withExtraHosts([
            { host: "composer.local.dev-gutools.co.uk", ipAddress: "host-gateway" },
            { host: "workflow-datastore.local.dev-gutools.co.uk", ipAddress: "host-gateway" },
            { host: "user-telemetry.local.dev-gutools.co.uk", ipAddress: "host-gateway" },
            { host: "iam-preview-content.local.dev-gutools.co.uk", ipAddress: "host-gateway" },
            { host: "tagmanager.local.dev-gutools.co.uk", ipAddress: "host-gateway" },
            ...[LOCALSTACK_ROUTE_HOST, ...S3_ROUTE_ALIASES].map(host => ({
                host,
                ipAddress: "host-gateway",
            })),
        ])
        // Mount the whole repo so webpack (build-dev watch) and Play dev-mode
        // run from source without an image rebuild. Read-write because sbt and
        // webpack write target/ and public/build into it.
        .withBindMounts([
            { source: repoRoot, target: "/workflow-frontend", mode: "rw" },
            ...sbtCacheBindMounts(),
        ])
        .withEnvironment({
            AWS_ENDPOINT_URL_S3: `https://${S3_ENDPOINT_HOST}`,
            AWS_ENDPOINT_URL_DYNAMODB: `https://${LOCALSTACK_ROUTE_HOST}`,
            AWS_ACCESS_KEY_ID: S3_ACCESS_KEY_ID,
            AWS_SECRET_ACCESS_KEY: S3_SECRET_ACCESS_KEY,
            // Keep local mode enabled in case scripts are bypassed in future changes.
            LOCAL: "true",
        })
        .withLogConsumer((stream) => diagnostics.capture("containers", "workflow", stream))
        // A fixed host port differing from the container port makes chekov prefix the route (9091.workflow...).
        .withExposedPorts(CONTAINER_FRONTEND_PORT)
        .withStartupTimeout(10 * 60 * 1000)
        .withWaitStrategy(
            Wait.forHttp("/management/healthcheck", CONTAINER_FRONTEND_PORT).forStatusCode(200)
        )
        .start();
}
