import fs from "fs";
import path from "path";
import type { PanDomainKeys } from "../pan-domain-keys";
import { StartedTestContainer } from "testcontainers";
import { OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_DISCOVERY_DOCUMENT_URL, TWO_FACTOR_AUTH_GROUP_ID } from "./containers";

// S3 objects the app reads on startup: the permissions cache and the pan-domain
// auth settings. Bucket/key names must match what the frontend requests. Buckets
// are created in eu-west-1 to match the app's S3 client region.
const REGION = "eu-west-1";

const PERMISSIONS_BUCKET = "permissions-cache";
const PERMISSIONS_OBJECT_KEY = "CODE/permissions.json";
const PERMISSIONS_FIXTURE = "permissions/permissions.json";

const PAN_DOMAIN_BUCKET = "pan-domain-auth-settings";
const PAN_DOMAIN_SETTINGS_OBJECT_KEY = "local.dev-gutools.co.uk.settings";
const PAN_DOMAIN_SETTINGS_PUBLIC_OBJECT_KEY =
    "local.dev-gutools.co.uk.settings.public";
const PAN_DOMAIN_SETTINGS_FIXTURE =
    "pan-domain-settings/local.dev-gutools.co.uk.settings";
const PAN_DOMAIN_SETTINGS_PUBLIC_FIXTURE =
    "pan-domain-settings/local.dev-gutools.co.uk.settings.public";
// Throwaway key panda signs its token request with; the OIDC container's Google mock never checks it.
const GOOGLE_SERVICE_ACCOUNT_CERT_OBJECT_KEY = "local.dev-gutools.co.uk.google-service-account.p12";
const GOOGLE_SERVICE_ACCOUNT_CERT_FIXTURE = "pan-domain-settings/google-service-account.p12";

const S3_SEED_FIXTURES_DIR = "fixtures";

/**
 * Seed the LocalStack S3 mock with the pan-domain settings and permissions
 * cache the app reads.
 *
 * Must be called after the LocalStack container has started and before the
 * frontend container starts, since the app loads pan-domain settings and the
 * permissions cache from S3 on startup. The per-run pan-domain signing keys are
 * appended to the settings fixtures before upload. awslocal inherits the
 * container's eu-west-1 region.
 */
export async function seedS3(
    s3Container: StartedTestContainer,
    projectRoot: string,
    panDomainKeys: PanDomainKeys,
): Promise<void> {
    const fixturePath = (file: string) =>
        path.join(projectRoot, S3_SEED_FIXTURES_DIR, file);

    // The pan-domain library expects the signing keys and OAuth client inside the settings files.
    const settings =
        fs.readFileSync(fixturePath(PAN_DOMAIN_SETTINGS_FIXTURE), "utf8") +
        `clientId=${OIDC_CLIENT_ID}\n` +
        `clientSecret=${OIDC_CLIENT_SECRET}\n` +
        `discoveryDocumentUrl=${OIDC_DISCOVERY_DOCUMENT_URL}\n` +
        `googleServiceAccountId=workflow-e2e-2fa-check@example.iam.gserviceaccount.com\n` +
        `googleServiceAccountCert=${GOOGLE_SERVICE_ACCOUNT_CERT_OBJECT_KEY}\n` +
        `google2faUser=workflow-e2e-2fa-admin@guardian.co.uk\n` +
        `multifactorGroupId=${TWO_FACTOR_AUTH_GROUP_ID}\n` +
        `publicKey=${panDomainKeys.publicKeyBase64}\n` +
        `privateKey=${panDomainKeys.privateKeyBase64}\n`;
    const settingsPublic =
        fs.readFileSync(fixturePath(PAN_DOMAIN_SETTINGS_PUBLIC_FIXTURE), "utf8") +
        `publicKey=${panDomainKeys.publicKeyBase64}\n`;

    await s3Container.copyFilesToContainer([
        { source: fixturePath(PERMISSIONS_FIXTURE), target: "/tmp/permissions.json" },
        { source: fixturePath(GOOGLE_SERVICE_ACCOUNT_CERT_FIXTURE), target: "/tmp/google-service-account.p12" },
    ]);
    await s3Container.copyContentToContainer([
        { content: settings, target: "/tmp/pan-domain.settings" },
        { content: settingsPublic, target: "/tmp/pan-domain.settings.public" },
    ]);

    const seedScript = [
        `awslocal s3api create-bucket --bucket ${PERMISSIONS_BUCKET} --create-bucket-configuration LocationConstraint=${REGION}`,
        `awslocal s3api create-bucket --bucket ${PAN_DOMAIN_BUCKET} --create-bucket-configuration LocationConstraint=${REGION}`,
        `awslocal s3 cp /tmp/permissions.json s3://${PERMISSIONS_BUCKET}/${PERMISSIONS_OBJECT_KEY}`,
        `awslocal s3 cp /tmp/pan-domain.settings s3://${PAN_DOMAIN_BUCKET}/${PAN_DOMAIN_SETTINGS_OBJECT_KEY}`,
        `awslocal s3 cp /tmp/pan-domain.settings.public s3://${PAN_DOMAIN_BUCKET}/${PAN_DOMAIN_SETTINGS_PUBLIC_OBJECT_KEY}`,
        `awslocal s3 cp /tmp/google-service-account.p12 s3://${PAN_DOMAIN_BUCKET}/${GOOGLE_SERVICE_ACCOUNT_CERT_OBJECT_KEY}`,
    ].join(" && ");

    const result = await s3Container.exec(["sh", "-c", seedScript]);
    if (result.exitCode !== 0) {
        throw new Error(
            `Failed to seed S3 (exit code ${result.exitCode}):\n${result.output}`,
        );
    }
}
