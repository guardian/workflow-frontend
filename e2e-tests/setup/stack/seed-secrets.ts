import { StartedTestContainer } from "testcontainers";

const REGION = "eu-west-1";
const SECRET_NAME = "/CODE/workflow/datastore/hmacSecret";
const SECRET_VALUE = "test-secret-key"

/**
 * Seed the LocalStack secrets manager mock
 *
 * By default AWS applies the "AWSCURRENT" staging label when creating a new a secret
 *
 * Must be called after the LocalStack container has started and before the
 * frontend container starts, since the app must retrieve the HMAC secret from AWS
 * to sign requests to datastore
 */
export async function seedSecrets(
  s3Container: StartedTestContainer,
): Promise<void> {
  const seedScript = [
    `awslocal secretsmanager create-secret --name ${SECRET_NAME} --description "HMAC secret for datastore CODE" --region=${REGION} --secret-string "${SECRET_VALUE}"`,
  ].join(" && ");

  const result = await s3Container.exec(["sh", "-c", seedScript]);
  if (result.exitCode !== 0) {
    throw new Error(
      `Failed to seed secretsManager (exit code ${result.exitCode}):\n${result.output}`,
    );
  }
}
