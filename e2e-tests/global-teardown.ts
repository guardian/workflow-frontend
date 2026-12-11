import { takeSetupResult } from "./setup/state";

export default async function globalTeardown(): Promise<void> {
    const stop = await takeSetupResult();
    await stop?.();
}