import { defineConfig, devices } from "@playwright/test";
import { cucumberReporter, defineBddConfig } from "playwright-bdd";

const testDir = defineBddConfig({
    features: "features/**/*.feature",
    steps: "steps/**/*.ts",
    outputDir: "target/.features-gen",
});

export default defineConfig({
    testDir,
    globalSetup: "./setup/global-setup.ts",
    globalTeardown: "./setup/global-teardown.ts",
    outputDir: 'target/test-results',
    fullyParallel: true,
    // All workers share a single local stack (one Workflow-frontend instance). Its
    // destination lookups query each stack with a blocking 3s timeout, so too
    // many concurrent requests can starve its thread pool and make reachable
    // stacks look unavailable. Cap concurrency to keep the load it sees modest.
    workers: 5,
    // Retry once so an occasional load-induced flake (e.g. a destination lookup
    // timing out under contention) doesn't fail the whole run.
    retries: 1,
    // Building the containers happens in global setup; individual tests are quick.
    timeout: 60 * 1000,
    expect: { timeout: 10 * 1000 },
    use: {
        launchOptions: { slowMo: Number(process.env.SLOWMO ?? 0) },
        trace: "on-first-retry",
        video: "on-first-retry",
        screenshot: "only-on-failure",
        // Composer, presence are mocked by WireMock containers (see
        // setup/stack/containers.ts). Route the browser's cross-origin https calls to
        // them and accept their self-signed certificates.
        ignoreHTTPSErrors: true,
    },
    reporter: [
        ["list", { printFailuresInline: true }],
        ...(process.env.CI ? [["github"] as ["github"]] : []),
        ["html", { outputFolder: "target/playwright-report", open: "never" }],
        cucumberReporter("html", {
            outputFile: "target/cucumber-report/index.html",
            externalAttachments: true,
        }),
    ],
    /* Configure projects for major browsers */
    projects: [
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] },
        },
    ],
});
