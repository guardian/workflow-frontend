import path from "node:path";

export const E2E_LOG_ROOT = path.resolve(__dirname, "..", "target", "logs");

export const BASE_DOMAIN = "local.dev-gutools.co.uk";
export const FRONTEND_HOSTNAME = "workflow";
export const CAPI_HOSTNAME = "iam-preview-content";
export const COMPOSER_HOSTNAME = "composer";
export const TELEMETRY_HOSTNAME = "user-telemetry";

export const STACK_URLS = {
	baseUrl: `https://${FRONTEND_HOSTNAME}.${BASE_DOMAIN}`,
	mockApiUrl: `https://${CAPI_HOSTNAME}.${BASE_DOMAIN}`,
	mockComposerApiUrl: `https://${COMPOSER_HOSTNAME}.${BASE_DOMAIN}`,
	mockTelemetryApiUrl: `https://${TELEMETRY_HOSTNAME}.${BASE_DOMAIN}`,
};