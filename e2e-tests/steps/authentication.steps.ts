import type { Page } from "@playwright/test";
import { Given, When, Then, expect } from "./fixtures";

/**
 * Steps for signing in through the OIDC provider as users whose Workflow access and
 * two-factor authentication differ, and for the outcome pan-domain auth gives them.
 *
 * Evidence:
 * - app/controllers/PanDomainAuthActions.scala — validateUser and invalidUserMessage.
 * - app/views/login.scala.html — the login page that shows the denial message.
 * - e2e-tests/fixtures/oidc/users.json — which users the mock reports as having 2FA.
 * - e2e-tests/fixtures/permissions/permissions.json — which users have workflow_access.
 */

const PAN_DOMAIN_COOKIE = "gutoolsAuth-assym";

// Evidence: app/views/login.scala.html
const loginError = (page: Page) => page.locator(".login-page__login-error");

Given("I am a user with Workflow access and two-factor authentication", async ({ world }) => {
    world.role = "default";
});

Given("I am a user without Workflow access", async ({ world }) => {
    world.role = "NoWorkflowAccess";
});

Given("I am a user with Workflow access but without two-factor authentication", async ({ world }) => {
    world.role = "NoTwoFactorAuth";
});

When("I sign in through the OIDC provider", async ({ signIn, world }) => {
    await signIn(world.role);
});

When("I open the workflow dashboard", async ({ page }) => {
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
});

Then("I should see the workflow dashboard", async ({ page }) => {
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.locator("#testing-create-new")).toBeVisible();
});

Then("I should be told I am not valid for use with Workflow", async ({ page }) => {
    await expect(loginError(page)).toContainText("is not valid for use with Workflow");
    await expect(loginError(page)).not.toContainText("two factor authentication");
});

Then("I should be told I need two-factor authentication to use Workflow", async ({ page }) => {
    await expect(loginError(page)).toContainText("you need to have two factor authentication enabled");
});

Then("I should not be signed in to Workflow", async ({ context }) => {
    const cookies = await context.cookies();
    expect(cookies.map(({ name }) => name)).not.toContain(PAN_DOMAIN_COOKIE);
});
