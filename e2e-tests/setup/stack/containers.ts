import path from "path";
import os from "os";
import {
    ApplicationContainer,
    ChekovContainer,
    LocalAwsContainer,
    MockApiContainer,
    OidcProviderContainer,
    type StackDiagnostics,
} from "@guardian/end-to-end-testing";
import {
    GenericContainer,
    StartedNetwork,
    Wait,
} from "testcontainers";

// LocalStack accepts any credentials by default (signature validation is off);
// the conventional dummy pair keeps the SDKs and awslocal happy.
export const S3_ACCESS_KEY_ID = "test";
export const S3_SECRET_ACCESS_KEY = "test";
const BASE_DOMAIN = "local.dev-gutools.co.uk";
const LOCALSTACK_HOST = "localstack";
const LOCALSTACK_ROUTE_HOST = `${LOCALSTACK_HOST}.${BASE_DOMAIN}`;
const S3_ENDPOINT_HOST = `s3.${LOCALSTACK_ROUTE_HOST}`;
// LocalStack serves every enabled service (S3, DynamoDB, ...) on this one port.
const LOCALSTACK_PORT = 4566;

// Fixed host ports, forwarded by the devcontainer and mapped by host nginx (nginx/nginx-mapping.yml).
export const CONTAINER_FRONTEND_PORT = 9090;
export const APPLICATION_HEALTH_PATH = "/management/healthcheck";
const HOST_FRONTEND_PORT = 9090;
const HOST_OIDC_PORT = 9091;
const FRONTEND_NAME = "workflow-frontend";
const FRONTEND_HOSTNAME = "workflow";
const OIDC_HOSTNAME = "workflow-oidc";
// OidcProviderContainer always serves on this container port.
const OIDC_CONTAINER_PORT = 8080;
export const OIDC_CLIENT_ID = "workflow-e2e-client";
export const OIDC_CLIENT_SECRET = "workflow-e2e-secret";
export const OIDC_DISCOVERY_DOCUMENT_URL =
    `https://${OIDC_HOSTNAME}.${BASE_DOMAIN}/.well-known/openid-configuration`;
const OIDC_USERS_FIXTURE = "fixtures/oidc/users.json";
// Users with `multifactor: true` in the OIDC users fixture are members of this group in the mocked 2FA check API.
export const MOCK_TWO_FACTOR_AUTH_GROUP_ID = "mock-2fa-group@example.invalid";
const MKCERT_ROOT_DIR = path.join(os.homedir(), ".local/share/mkcert");
const CA_ROOT_CERT_FILE = path.join(MKCERT_ROOT_DIR, "rootCA.pem");
const FRONTEND_OAUTH_CALLBACK_URL = `https://${FRONTEND_HOSTNAME}.${BASE_DOMAIN}/oauthCallback`;
const DATASTORE_NAME = "workflow-datastore";
export const DATASTORE_PORT = 9095;
export const CAPI_HOSTNAME = "iam-preview-content";
const PREFERENCES_HOSTNAME = "preferences";
const TAG_MANAGER_HOSTNAME = "tagmanager";
export const COMPOSER_HOSTNAME = "composer";
const HOST_COMPOSER_HTTP_PORT = 9081;
const PRESENCE_HOSTNAME = "presence";
const HOST_PRESENCE_HTTP_PORT = 9070;
export const TELEMETRY_HOSTNAME = "user-telemetry";
const HOST_TELEMETRY_HTTP_PORT = 3132;
// MockApiContainer always serves WireMock on this container port.
const MOCK_API_CONTAINER_PORT = 80;
const CHEKOV_HOSTNAME = "chekov.workflow";

interface ContainerOptions {
    network: StartedNetwork;
}

export function awsContainer({
    network,
}: ContainerOptions): GenericContainer {
    return new LocalAwsContainer({
        name: LOCALSTACK_HOST,
        network,
        hostname: LOCALSTACK_HOST,
        containerPort: LOCALSTACK_PORT,
    })
        .withEnvironment({ SERVICES: "s3,dynamodb,secretsmanager" })
        // Stricter than the default 200 check: wait until S3 and DynamoDB are up.
        .withWaitStrategy(
            Wait.forHttp("/_localstack/health", LOCALSTACK_PORT)
                .forStatusCode(200)
                .forResponsePredicate((response) => {
                    const { services } = JSON.parse(response);
                    return ["s3", "dynamodb"].every((service) =>
                        ["available", "running"].includes(services?.[service]),
                    );
                }),
        );
}

interface MockWiremockConfig {
    /** Container name and log prefix for this mock. */
    name: string;
    /** fixtures/<dir> folder holding this mock's WireMock root (mappings/ + __files/). */
    fixtureDir: string;
    /** Hostname advertised to chekov. */
    hostname: string;
    /** Fixed host port, for mocks accessed directly from the host; random otherwise. */
    hostPort?: number;
    /** Disable WireMock response templating (e.g. presence serves a JS body verbatim). */
    templating?: boolean;
}

export const MOCK_WIREMOCK_CONFIGS: Record<string, MockWiremockConfig> = {
    capi: {
        name: "mock-capi",
        fixtureDir: "capi",
        hostname: CAPI_HOSTNAME,
        templating: true,
    },
    composer: {
        name: "mock-composer",
        fixtureDir: "composer",
        hostname: COMPOSER_HOSTNAME,
        hostPort: HOST_COMPOSER_HTTP_PORT,
        templating: true,
    },
    presence: {
        name: "mock-presence",
        fixtureDir: "presence",
        hostname: PRESENCE_HOSTNAME,
        hostPort: HOST_PRESENCE_HTTP_PORT,
    },
    telemetry: {
        name: "mock-telemetry",
        fixtureDir: "telemetry",
        hostname: TELEMETRY_HOSTNAME,
        hostPort: HOST_TELEMETRY_HTTP_PORT,
        templating: true,
    },
    preferences: {
        name: "mock-preferences",
        fixtureDir: "preferences",
        hostname: PREFERENCES_HOSTNAME,
        templating: true,
    },
    tagmanager: {
        name: "mock-tagmanager",
        fixtureDir: "tagmanager",
        hostname: TAG_MANAGER_HOSTNAME,
        templating: true,
    },
};

export function mockWiremockContainer({
    config,
    e2eRoot,
    network,
}: ContainerOptions & {
    config: MockWiremockConfig;
    e2eRoot: string;
}): GenericContainer {
    const container = new MockApiContainer({
        name: config.name,
        network,
        fixtureDir: path.join(e2eRoot, "fixtures", config.fixtureDir),
        hostnames: [config.hostname],
        templating: config.templating,
    });
    if (config.hostPort) {
        // Overrides the random host binding MockApiContainer gives its port.
        container.withExposedPorts({ container: MOCK_API_CONTAINER_PORT, host: config.hostPort });
    }
    return container;
}

export function dbContainer({
    network,
}: ContainerOptions): GenericContainer {
    return new GenericContainer("postgres:17-alpine")
        .withName("workflow-postgres")
        .withNetwork(network)
        .withNetworkAliases("workflow-db-e2e.local.dev-gutools.co.uk")
        .withEnvironment({
            POSTGRES_USER: "workflow",
            POSTGRES_PASSWORD: "workflow",
            POSTGRES_DB: "workflow",
        })
        .withExposedPorts(5432)
        .withHealthCheck({
            test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U workflow -d workflow"],
            interval: 1000,
            timeout: 3000,
            retries: 60,
        })
        .withWaitStrategy(Wait.forHealthCheck())
        .withStartupTimeout(2 * 60 * 1000);
}

// Resolve the guardian/workflow backend checkout used as the source of the
// datastore build (.tool-versions) and its bind-mounted sources at runtime.
function getBackendDir(e2eRoot: string): string {
    return (
        process.env.WORKFLOW_BACKEND_DIR ??
        path.join(e2eRoot, "target/workflow-backend")
    );
}

export function chekovContainer(
    e2eRoot: string,
    network: StartedNetwork,
    diagnostics: StackDiagnostics,
): GenericContainer {
    const logsDir = diagnostics.createExtraLogDirectory("chekov");
    return new ChekovContainer({
        name: "chekov",
        network,
        baseDomain: BASE_DOMAIN,
        mkcertRootCertDir: MKCERT_ROOT_DIR,
        logsDir,
        hostnames: [CHEKOV_HOSTNAME],
    });
}

export function datastoreContainer({
    e2eRoot,
    network,
}: ContainerOptions & { e2eRoot: string }): GenericContainer {
    return new ApplicationContainer({
        name: DATASTORE_NAME,
        network,
        exposedPorts: [{ port: DATASTORE_PORT, hostNames: [DATASTORE_NAME] }],
        healthCheckPort: DATASTORE_PORT,
        healthCheckPath: APPLICATION_HEALTH_PATH,
        projectHostPath: getBackendDir(e2eRoot),
        projectContainerPath: "/workflow-backend",
        caRootCertFile: CA_ROOT_CERT_FILE,
    })
        .withWaitStrategy(Wait.forAll([]))
        .withCommand([
            "mise", "exec", "--", "sbt",
            "-Dconfig.file=datastore/conf/application.e2e.conf",
            `datastore/run ${DATASTORE_PORT}`,
        ])
        .withEnvironment({ AWS_SDK_LOAD_CONFIG: "1" });
}

export function oidcProviderContainer({
    e2eRoot,
    network,
}: ContainerOptions & { e2eRoot: string }): GenericContainer {
    return new OidcProviderContainer({
        name: OIDC_HOSTNAME,
        network,
        hostname: OIDC_HOSTNAME,
        domain: BASE_DOMAIN,
        userListPath: path.join(e2eRoot, OIDC_USERS_FIXTURE),
        allowedRedirectUris: [FRONTEND_OAUTH_CALLBACK_URL],
        clientId: OIDC_CLIENT_ID,
        clientSecret: OIDC_CLIENT_SECRET,
        twoFactorAuthGroupId: MOCK_TWO_FACTOR_AUTH_GROUP_ID,
        caRootCertFile: CA_ROOT_CERT_FILE,
        caRootKeyFile: path.join(MKCERT_ROOT_DIR, "rootCA-key.pem"),
    })
        // Overrides the random host binding OidcProviderContainer gives its port.
        .withExposedPorts({ container: OIDC_CONTAINER_PORT, host: HOST_OIDC_PORT });
}

export function workflowContainer({
    e2eRoot,
    network,
    mode,
}: ContainerOptions & { e2eRoot: string; mode: "dev" | "prod" }): GenericContainer {
    return new ApplicationContainer({
        name: FRONTEND_NAME,
        network,
        exposedPorts: [{
            port: { container: CONTAINER_FRONTEND_PORT, host: HOST_FRONTEND_PORT },
            hostNames: [FRONTEND_HOSTNAME],
        }],
        healthCheckPort: CONTAINER_FRONTEND_PORT,
        healthCheckPath: APPLICATION_HEALTH_PATH,
        projectHostPath: path.resolve(e2eRoot, ".."),
        projectContainerPath: "/workflow-frontend",
        caRootCertFile: CA_ROOT_CERT_FILE,
        baseDomain: BASE_DOMAIN,
    })
        .withWaitStrategy(Wait.forAll([]))
        .withCommand(["mise", "exec", "--", "bash", "e2e-tests/container-images/start-workflow-frontend", mode])
        .withEnvironment({
            AWS_ENDPOINT_URL_S3: `https://${S3_ENDPOINT_HOST}`,
            AWS_ENDPOINT_URL_DYNAMODB: `https://${LOCALSTACK_ROUTE_HOST}`,
            AWS_ENDPOINT_URL_SECRETS_MANAGER: `https://${LOCALSTACK_ROUTE_HOST}`,
            AWS_ACCESS_KEY_ID: S3_ACCESS_KEY_ID,
            AWS_SECRET_ACCESS_KEY: S3_SECRET_ACCESS_KEY,
            // Keep local mode enabled in case scripts are bypassed in future changes.
            LOCAL: "true",
        });
}
