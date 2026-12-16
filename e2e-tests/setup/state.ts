type StopStack = () => Promise<void>;
type Setup = Promise<StopStack | undefined>;

let pendingSetup: Setup | undefined;

export function trackSetup(setup: Setup): Setup {
    pendingSetup = setup;
    return setup;
}

export async function takeSetupResult(): Promise<StopStack | undefined> {
    const setup = pendingSetup;
    pendingSetup = undefined;
    return setup?.catch(() => undefined);
}