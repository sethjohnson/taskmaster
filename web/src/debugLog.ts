import { createDebugLog } from '@seth/pwa-kit/debug-log';

export const TELEMETRY = import.meta.env.DEV || import.meta.env.VITE_TELEMETRY === '1';

const logger = createDebugLog({ enabled: TELEMETRY });

export const { logEvent, setStatus } = logger;
