# End-to-end tests

This directory contains the browser-based, end-to-end (e2e) test suite for
workflow-frontend. Tests are written as Cucumber/Gherkin `.feature` files and
run with [Playwright](https://playwright.dev/) via
[`playwright-bdd`](https://github.com/vitalets/playwright-bdd).

Tests run locally and in CI against a Docker stack containing Workflow frontend,
the Datastore backend and mocked upstream services.

## Local stack

The local stack uses Testcontainers to build and run the frontend, Datastore,
PostgreSQL, and mocked dependencies in Docker. WireMock serves the upstream
HTTP APIs. LocalStack provides both S3 (PanDomain settings and the permissions
cache) and DynamoDB (seeded editorial support data).

Inside the dev container, `chekov` is the reverse proxy for the
application and mock service hostnames under `*.local.dev-gutools.co.uk`. It
discovers containers through the Docker socket and uses their
`devcontainer.hostname` labels to generate routes. WireMock containers also
advertise their HTTP listener through `devcontainer.application.port`.
The proxy publishes ports 80 and 443, terminates TLS, and forwards requests to
the containers over HTTP. WireMock no longer serves HTTPS itself.

1. **Playwright Chromium -> chekov -> application and mocks.** Tests
   load `https://workflow.local.dev-gutools.co.uk` and call the mock APIs through
   their HTTPS hostnames. Mock admin requests also use the proxy. There are no
   per-mock Chromium `--host-resolver-rules`; hostname resolution must reach the
   proxy. Playwright uses `ignoreHTTPSErrors` for the local certificates.

2. **Frontend -> chekov -> Datastore and upstream APIs.** The
   frontend calls HTTPS service URLs, including
   `https://workflow-datastore.local.dev-gutools.co.uk/api`. A dnsmasq resolver
   inside the container (`baseDomain`) resolves `*.local.dev-gutools.co.uk` to
   `host-gateway`, directing these requests to the proxy's published ports.
   The application containers trust the local CA as described below.
   PostgreSQL and LocalStack remain direct Docker-network dependencies, not
   HTTP services routed through nginx.

3. **Host browser -> host Chekov -> dev container -> chekov.** Host access
   uses a second Chekov instance running on the host (see
   [Prerequisites](#prerequisites)). The dev container publishes its port 80,
   which reaches the stack's chekov, on a host port chosen by Docker. Its
   `chekov.aliases.80` label maps `workflow`, `workflow-oidc`, `composer`,
   `presence`, `user-telemetry` and `chekov.workflow` under
   `*.local.dev-gutools.co.uk` to that port. Host Chekov terminates TLS and
   forwards HTTP to the stack's chekov, which routes to the containers. The
   Playwright UI (9099) and report (9098) ports are also published and
   labelled `playwright-ui.workflow` and `playwright-report.workflow`. No fixed
   host ports are needed.

Sign-in uses a real OAuth flow against an OIDC provider container
(`OidcProviderContainer` from `@guardian/end-to-end-testing`) at
`https://workflow-oidc.local.dev-gutools.co.uk`. It accepts any email in
[fixtures/oidc/users.json](fixtures/oidc/users.json) with any password. The
pan-domain settings seeded into S3 point at it. The pan-domain settings point panda at a throwaway signing key,
[fixtures/pan-domain-settings/mock-2fa-check-signing-key.p12](fixtures/pan-domain-settings/mock-2fa-check-signing-key.p12),
which the mock never verifies.

The diagram shows request paths; service ports inside the Docker stack are
container ports unless an edge explicitly says "forwarded".

```mermaid
flowchart LR
  subgraph host["Host machine"]
    HostBrowser["Host browser"]
    HostChekov["Host Chekov<br/>TLS termination :443<br/>Docker service discovery"]
  end

  subgraph devcontainer["Dev container<br/>published :80 / :9098 / :9099"]
    Chromium["Playwright Chromium"]
    TestRunner["Test runner<br/>Mock admin requests"]
    PlaywrightUI["Playwright UI :9099"]
    PlaywrightReport["Playwright report :9098"]

    subgraph stack["Docker stack"]
      Proxy["chekov<br/>HTTP :80 / HTTPS :443<br/>TLS termination and service discovery"]
      OIDC["workflow-oidc<br/>OIDC provider :8080<br/>Mock Google 2FA check API :443"]
      Frontend["workflow-frontend<br/>hostname: workflow<br/>HTTP :9090"]
      Datastore["workflow-datastore<br/>HTTP :9095"]
      BrowserMocks["WireMock<br/>Composer :9081<br/>Presence :9070<br/>Telemetry :3132"]
      ServiceMocks["WireMock :80<br/>CAPI / Tag Manager / Preferences"]
      Postgres["PostgreSQL :5432"]
      LocalStack["LocalStack :4566<br/>S3 and DynamoDB"]
    end
  end

  HostBrowser -->|"HTTPS *.local.dev-gutools.co.uk"| HostChekov
  HostChekov -->|"HTTP via published :80<br/>workflow, workflow-oidc, composer,<br/>presence, user-telemetry, chekov.workflow"| Proxy
  HostChekov -->|"HTTP via published :9099<br/>playwright-ui.workflow"| PlaywrightUI
  HostChekov -->|"HTTP via published :9098<br/>playwright-report.workflow"| PlaywrightReport

  Chromium -->|"HTTPS service hostnames"| Proxy
  TestRunner -->|"HTTPS mock admin URLs"| Proxy
  Proxy -->|"HTTP :9090"| Frontend
  Proxy -->|"HTTP :8080"| OIDC
  Proxy -->|"HTTP :9095"| Datastore
  Proxy -->|"HTTP"| BrowserMocks
  Proxy -->|"HTTP :80"| ServiceMocks

  Frontend -->|"HTTPS service URLs via host-gateway"| Proxy
  Frontend -->|"Mock Google 2FA check HTTPS :443 via network aliases"| OIDC
  Frontend -->|"Direct HTTP :4566"| LocalStack
  Datastore -->|"Direct PostgreSQL connection"| Postgres

  classDef proxy fill:#0d47a1,stroke:#90caf9,color:#fff;
  classDef mocked fill:#FDDA0D,color:#000;
  class HostChekov,Proxy proxy;
  class OIDC,BrowserMocks,ServiceMocks,LocalStack mocked;
```

## Prerequisites

- **Docker** — must be installed and running. The stack is built and run as
  containers via [testcontainers](https://testcontainers.com/).
- **Git SSH access to `guardian/workflow`** — the Datastore backend is checked
  out and built from the [guardian/workflow](https://github.com/guardian/workflow)
  repository. The test setup clones it automatically into
  `e2e-tests/target/workflow-backend/` (see [setup/checkout-datastore](setup/checkout-datastore)).
- **GHCR access** - Testcontainers pulls the prebuilt Chekov proxy image
  from `ghcr.io/guardian/chekov/nginx` and the OIDC provider image from
  `ghcr.io/guardian/end-to-end-testing/oidc-provider` when they are not cached locally.
  The images are public, so no login, checkout, or image build is needed.
- **Proxy ports and certificates** - the stack runs Chekov via `ChekovContainer`
  from `@guardian/end-to-end-testing`, reserving container name
  `chekov` and host ports 80 and 443. The frontend and OIDC provider always
  bind host ports 9090 and 9091. Remove any existing container
  with that name before starting the stack. Chekov issues its TLS certificates
  from the local CA, mounted read-only from `$HOME/.local/share/mkcert`. Its
  logs are written, without secret redaction, to `extra/chekov/`
  in the run's diagnostics directory. Container configuration is encoded in
  the setup code, not loaded from Compose at runtime.
- **Chekov on the host** (optional) - needed only to open the app running in
  the e2e stack, the Playwright UI or the Playwright report directly from a
  browser on the host. See [guardian/chekov](https://github.com/guardian/chekov).
  Rebuild the dev container after pulling this change so it publishes the
  required ports and labels. On the host:

  1. Stop dev-nginx if it is running, as Chekov needs ports 80 and 443:

     ```bash
     sudo nginx -s stop
     ```

  2. Pull and run Chekov, mounting the mkcert CA directory (the path below is
     the macOS default; run `mkcert -CAROOT` to find yours):

     ```bash
     docker pull ghcr.io/guardian/chekov/nginx:latest

     docker run -d --name chekov --restart unless-stopped \
       -p 80:80 -p 443:443 \
       -v /var/run/docker.sock:/var/run/docker.sock:ro \
       -v "$HOME/Library/Application Support/mkcert:/etc/nginx/mkcert:ro" \
       'ghcr.io/guardian/chekov/nginx:latest'
     ```

  3. Check it is running at `https://chekov.local.dev-gutools.co.uk`. The
     stack's chekov is at `https://chekov.workflow.local.dev-gutools.co.uk`
     while the stack is running.

Workflow Frontend uses `ApplicationContainer` from `@guardian/end-to-end-testing`.
It pulls the package's prebuilt application image from GHCR, bind-mounts this
checkout, and installs the toolchain from `.tool-versions` at startup. The
Datastore runs the same way from the backend checkout in
`e2e-tests/target/workflow-backend/`.

The shared entrypoint runs `mise exec -- mkcert -install` at startup, adding
`$HOME/.local/share/mkcert/rootCA.pem` to each container's mise-selected JDK
truststore. The CA private key is not copied into either container. Recreate
the stack when the CA changes.

The build tools, including mise, are installed when the devcontainer is built.
Its post-create hook runs `mise run setup`, including `setup:e2e`, to install
the e2e dependencies and Playwright Chromium automatically.

## Running the tests

Run `mise run test` from the repository root. The e2e tasks set their working
directory to `e2e-tests/` automatically.

| Command                   | Purpose                                                              |
| ------------------------- | -------------------------------------------------------------------- |
| `mise run dev:local`      | Start a reusable Docker stack and host-browser auth proxy            |
| `mise run dev:local:prod` | Start the same stack with a staged production frontend               |
| `mise run debug`          | Run the suite with detailed stack logs                               |
| `mise run test`           | Generate BDD tests and run Playwright, starting or reusing the stack |
| `mise run test:ci`        | Run the suite with the CI-provisioned Datastore checkout and CA      |
| `mise run test:ui`        | Run the Playwright UI on port 9099                                   |
| `mise run test:report`    | Serve the Playwright HTML report on port 9098                        |
| `mise run help`           | List the e2e package scripts                                         |

The equivalent Yarn commands below remain available.
Run these Yarn commands from the `e2e-tests/` folder.

```bash
yarn test
```

This generates the BDD test files (`bddgen`) from the feature files, ensures
the Datastore backend is
checked out, builds the stack, and runs the test suite in headless mode.

CI calls `yarn test:ci` after checking out Datastore and setting
`NODE_EXTRA_CA_CERTS` to its local CA certificate. Unlike `yarn test`, it does
not update the Datastore checkout or set the certificate path itself.

The standalone e2e package keeps its own Yarn lockfile. GitHub's dependency
graph includes its dependencies separately from the frontend package.

### How the frontend is run

The dependency services (datastore, LocalStack, DynamoDB and the mocked upstream
APIs) all run as containers, and so does the workflow-frontend app itself. The
app is built and run as a container, mounting the sources live so `sbt run` +
`yarn build-dev` (webpack watch) reload edits to Scala or frontend assets
without rebuilding the image.

Use `mise run dev:local:prod` to build production assets and run the staged Play
frontend instead of the watch build. It uses the same local mocks and auth proxy;
restart the stack to pick up source changes.

### Use host's browser to access Playwright UI

Headed mode is not supported in dev container, but you can run this command to
expose a port for a browser to access its Playwright UI.

```bash
yarn test:ui
```

The Playwright UI can be accessed via
`https://playwright-ui.workflow.local.dev-gutools.co.uk` on the host system
(requires [Chekov on the host](#prerequisites)).

The mise equivalent is `mise run test:ui`, which runs independently of
`dev:local`. To reuse a long-running stack, start `mise run dev:local` in a separate
terminal first and wait for the stack to be ready.

### Fast test loop with a shared stack

Building the stack on every run is slow. When iterating on tests,
start a long-running stack once and let subsequent test runs reuse it:

```bash
# Terminal 1 - boot the stack and leave it running
yarn dev:local

# Terminal 2 — run tests repeatedly against the already-running stack
yarn test
```

Setup probes Workflow, OIDC, Datastore, LocalStack, and the WireMock services
through the devcontainer's Chekov. A readiness endpoint registered in the
Composer mock after seeding must also respond through Chekov before a fresh
stack is ready or an existing stack can be reused.
Tests leave a reused stack running afterwards. CI requires a fresh stack.

Setup only starts a stack if all probes refuse connections, including direct
checks on the Workflow and OIDC ports when Chekov is unreachable, and Docker
has no running containers labelled as part of the Workflow e2e stack. If setup
reports an unhealthy or incomplete stack, wait for it to finish starting or
restart it in terminal 1. Press `Ctrl+C` in terminal 1 to stop it; shutdown may
wait for in-flight builds and readiness checks to finish.

Run one test invocation and at most one shared stack per checkout at a time;
stacks use fixed host ports.

### Use host's browser to access Workflow frontend against the stack

After the long-running stack has started, we can access the Workflow frontend directly
from a browser on the host.

In the dev container, run:

```bash
# boot the stack
yarn dev:local
```

On the host, open `https://workflow.local.dev-gutools.co.uk` and sign in on the
OIDC page with any email in [fixtures/oidc/users.json](fixtures/oidc/users.json)
and any password. This requires [Chekov on the host](#prerequisites).

### Viewing the reports

Every test run generates Playwright and Cucumber HTML reports, including any
captured traces, videos and screenshots. Open the Playwright report with:

```bash
yarn test:report
```

Raw artifacts are written to `e2e-tests/target/test-results/`, the Playwright report
to `e2e-tests/target/playwright-report/`, and the Cucumber report to
`e2e-tests/target/cucumber-report/index.html` (all gitignored). Keep each report's
complete directory, including its attachment files. Serve the Cucumber report
over HTTP to use its embedded trace viewer.

Traces and videos are captured on the first retry, and screenshots only on failure;
tests that pass on their first attempt do not have these attachments. See `use` in
[playwright.config.ts](playwright.config.ts).

CI uploads reports, attachments and stack logs together as the `e2e-report`
artifact, retained for 14 days after successful or failed runs, excluding
cancelled runs. Failed jobs include a direct link to it. Stack logs are included
even when setup fails before HTML reports are generated.

With [Chekov on the host](#prerequisites), open the Playwright report at
`https://playwright-report.workflow.local.dev-gutools.co.uk` on the host.

### Stack logs

Logs are saved in `e2e-tests/target/logs/<timestamp>/` locally and in CI, and kept
after the stack stops, including when startup fails:

- `stack.log`: startup and cleanup progress, timings and errors.
- `containers/`: output from each container.
- `extra/chekov/`: Chekov's own file logs, which are not redacted.

The terminal prints progress and the log directory.

| Environment variable | Effect |
| --- | --- |
| `E2E_PROGRESS=plain` | Print line-by-line progress in an interactive terminal. |
| `E2E_DEBUG=1` | Stream detailed stack and container logs. Set by `mise run debug`. |
| `SLOWMO=<ms>` | Slow down each Playwright browser action. |
| `STEP_DELAY=<ms>` | Pause after each Gherkin step. |

To stream logs from a reusable stack, start it with
`E2E_DEBUG=1 mise run dev:local`. A test run that reuses an existing stack does
not change that stack's logging settings.

Workflow defines its startup and cleanup tasks in [setup/stack/index.ts](setup/stack/index.ts).
[`@guardian/end-to-end-testing`](https://github.com/guardian/end-to-end-testing)
runs the tasks, tracks the resources they start, and writes stack diagnostics.

## Folder structure

```
e2e-tests/
├── features/          # Gherkin .feature files (one per behaviour area)
├── steps/             # Step definitions + Playwright fixtures wiring features to code
│   ├── fixtures.ts    # Shared test fixtures (stack connection, signIn, mocks, world)
│   └── shared/        # Network-level mocks (presence, telemetry, composer)
├── setup/             # Stack lifecycle + auth helpers (not test steps)
│   ├── global-setup.ts     # Starts or reuses the stack for Playwright
│   ├── global-teardown.ts  # Stops a stack started by Playwright
│   ├── dev.ts              # Boots a shared stack for `yarn dev:local`
│   ├── shared-stack.ts     # Reuse a long-running stack across runs
│   ├── users.ts            # Test roles and the emails they sign in with
│   ├── pan-domain-keys.ts
│   ├── stack/
│   │   ├── index.ts        # Stack startup and cleanup
│   │   ├── containers.ts   # Container definitions
│   │   └── seed-*.ts       # Data seeding helpers
│   └── checkout-datastore  # Clones/updates guardian/workflow backend
├── container-images/  # Container startup scripts and nginx auth template
├── fixtures/          # Test data and config seeded into the stack
│   ├── conf/          # Workflow frontend Play config for the local stack
│   ├── db/            # Postgres seed CSVs (sections, desks, stubs…)
│   ├── dynamodb/      # DynamoDB seed data (e.g. editorial support)
│   ├── permissions/   # Permission cache fixture (grants/denies workflow_access)
│   ├── pan-domain-settings/  # Pan-domain auth settings
│   ├── oidc/                 # Users accepted by the OIDC provider
│   ├── capi/                 # WireMock stubs for CAPI preview
│   ├── composer/             # WireMock stubs for the Composer API
│   ├── preferences/          # WireMock stubs for the Preferences service
│   ├── presence/             # WireMock stub for the presence client library
│   ├── tagmanager/           # WireMock stubs for Tag Manager
│   ├── telemetry/            # WireMock stubs for user telemetry
├── playwright.config.ts
├── target/            # Generated specs, results, reports, logs and Datastore checkout
└── package.json       # Scripts and dev dependencies
```

## How a test run fits together

1. **`setup/global-setup.ts`** probes the stack and either reuses it or starts a fresh one.
2. **`steps/fixtures.ts`** uses the configured stack URLs and provides a
  `signIn` helper (real OIDC login), a per-scenario `world`
   scratch space, and mock objects (`presence`, `telemetry`, `composerMock`).
3. **`bddgen`** turns the `.feature` files into runnable Playwright tests using
  the step definitions in `steps/` and writes them to `target/.features-gen/`.
4. Playwright runs the scenarios against Chromium.

## Writing tests

- **`.feature` files** follow the workflow-frontend evidence-annotated Gherkin
  conventions. See
  [.github/instructions/feature-files.instructions.md](../.github/instructions/feature-files.instructions.md)
  and the `feature-file-from-templates` skill for authoring guidance.
- **Step definitions** live in `steps/*.steps.ts` and are wired to Playwright
  via `Given`/`When`/`Then` exported from `steps/fixtures.ts`. See the
  [`feature-file-step-definitions`](../.github/skills/feature-file-step-definitions/SKILL.md)
  skill for how to add missing steps.
- **Auth**: use the `signIn` fixture. Roles map to emails in
  `setup/users.ts`, which must match entries in `fixtures/oidc/users.json` and
  `fixtures/permissions/permissions.json`.
- **Mocking**: upstream services inside the stack are seeded via WireMock
  fixtures.
- **Orchestration**: included in root `yarn test` (or `mise run test:unit`). Add
  these checks only for failures that an ordinary stack run and e2e suite would miss.
