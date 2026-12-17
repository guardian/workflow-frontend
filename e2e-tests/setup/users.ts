/**
 * Maps test roles to the users that sign in through the OIDC provider.
 *
 * Each email must be listed in `fixtures/oidc/users.json`, where `multifactor` sets the mocked
 * 2FA check result, and have a userId override in `fixtures/permissions/permissions.json`,
 * which grants or denies `workflow_access`.
 */
export const roles = {
    default: "workflow.e2e.test@guardian.co.uk",
    NoWorkflowAccess: "no.workflow@guardian.co.uk",
    NoTwoFactorAuth: "no.2fa@guardian.co.uk",
} as const;

export type Role = keyof typeof roles;
