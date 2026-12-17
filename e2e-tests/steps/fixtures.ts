import path from "path";
import { test as chromaticTest } from '@chromatic-com/playwright';
import { test as base, createBdd } from "playwright-bdd";
import { mergeTests } from '@playwright/test';
import { expect } from "@chromatic-com/playwright";
import { roles, type Role } from "../setup/users";
import { readSharedStackInfo, type SharedStackInfo } from "../setup/shared-stack";
import { installPresenceMock, type PresenceMock, type PresencePerson, type PresenceLocation } from "./shared/presence-mock";
import { mockTelemetry, type TelemetryMock } from "./shared/telemetry-mock";
import { mockComposer, type ComposerMock } from "./shared/composer-api-mock";
import { SCENARIO_HEADER } from "./shared/scenario";
import { randomUUID } from "crypto";

export type PersonWithLocation = { person: PresencePerson; location: PresenceLocation };

export type World = {
    people?: PersonWithLocation[];
    mode?: "list" | "drawer";
    stubId?: string;
    composerId?: string;
    lastTitle?: string;
    newPieceTitle?: string;
    /** Set to true by dialog-intercept steps to verify a browser dialog was shown. */
    dialogSeen?: boolean;
    /** Role to sign in as, chosen by an earlier step. */
    role?: Role;
};

type WorkerFixtures = {
    /** Connection details shared by every test in this worker. */
    stack: SharedStackInfo;
};

type TestFixtures = {
    /** Signs the browser context in through the OIDC provider as the given role. */
    signIn: (role?: Role) => Promise<void>;
    /** Per-scenario scratch space for sharing state between steps. */
    world: World;
    /** Unique id tagged onto every browser request so shared mock journals can be filtered per scenario. */
    scenarioId: string;
    /** Mocked presence client, installed before navigation. */
    presence: PresenceMock;
    /** Captures telemetry events emitted to the WireMock mock for assertions. */
    telemetry: TelemetryMock;
    /** Captures Composer content-create requests from the WireMock mock for assertions. */
    composerMock: ComposerMock;
};

export const test = mergeTests(chromaticTest, base).extend<TestFixtures, WorkerFixtures>({
    stack: [
        async ({ }, use) => {
            const stack = readSharedStackInfo(path.join(__dirname, ".."));
            if (!stack) {
                throw new Error("Stack connection details are missing; global setup must complete before tests run");
            }
            await use(stack);
        },
        { scope: "worker" },
    ],
    world: async ({ }, use) => {
        await use({});
    },
    presence: async ({ page }, use) => {
        await use(await installPresenceMock(page));
    },
    scenarioId: async ({ context }, use) => {
        const id = randomUUID();
        // Tag every request from this context so the shared mock containers'
        // request journals can be filtered to this scenario.
        await context.setExtraHTTPHeaders({ [SCENARIO_HEADER]: id });
        await use(id);
    },
    telemetry: async ({ stack, scenarioId }, use) => {
        await use(mockTelemetry(stack.mockTelemetryApiUrl, scenarioId));
    },
    composerMock: async ({ stack, scenarioId }, use) => {
        await use(mockComposer(stack.mockComposerApiUrl, scenarioId));
    },
    // Point every test at the stack selected by global setup.
    baseURL: async ({ stack }, use) => {
        await use(stack.baseUrl);
    },
    signIn: async ({ page, stack }, use) => {
        await use(async (role: Role = "default") => {
            const appOrigin = new URL(stack.baseUrl).origin;
            await page.goto("/login/status");
            await page.locator('input[name="login"]').fill(roles[role]);
            // The provider accepts any password for a listed user.
            await page.locator('input[name="password"]').fill("e2e");
            await page.getByRole("button", { name: "Sign-in" }).click();
            await page.getByRole("button", { name: "Continue" }).click();
            await page.waitForURL((url) => url.origin === appOrigin);
        });
    },
});

export { expect };
export const { Given, When, Then, Before, AfterStep } = createBdd(test);

const stepDelayMs = Number(process.env.STEP_DELAY ?? 0);
if (stepDelayMs > 0) {
    AfterStep(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, stepDelayMs));
    });
}
