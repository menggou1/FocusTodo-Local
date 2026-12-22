export type PersistenceScope = Readonly<{ storagePrefix: string; databaseName: string }>;

export class IsolationError extends Error {
  constructor(reason: string) {
    super(`${reason} Use a fresh browser context and the isolated preview server. Existing data was not changed.`);
    this.name = 'IsolationError';
  }
}

/** Fail closed before constructing adapters. Never opens a legacy database. */
export async function verifyIsolation(signal: AbortSignal, scope: PersistenceScope): Promise<void> {
  if (!['127.0.0.1', 'localhost'].includes(location.hostname) || location.protocol !== 'http:' || location.port === '5500') {
    throw new IsolationError('Open the HTTP loopback URL printed by the preview script.');
  }
  const response = await fetch(new URL('__prototype/session.json', document.baseURI), {
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
  });
  if (!response.ok) throw new IsolationError(`The preview session endpoint returned HTTP ${response.status}.`);
  const session: unknown = await response.json();
  if (!session || typeof session !== 'object' || !('kind' in session) || session.kind !== 'isolated-prototype'
    || !('origin' in session) || session.origin !== location.origin) throw new IsolationError('The server did not prove that this origin is isolated.');
  if (scope.storagePrefix !== 'FocusTodoStandalone.data.' || scope.databaseName !== 'FocusTodoStandalone.PomodoroDB6') {
    throw new IsolationError('The configured persistence namespace is not reserved for preview data.');
  }
  // If storage cannot be inspected, we cannot establish the isolation contract.
  if (!indexedDB.databases) throw new IsolationError('This browser cannot verify the database namespace.');
  const databases = await indexedDB.databases();
  // Version zero can describe a concurrent first creation. The following
  // checkDataVersion preflight opens it read-only and checks the committed schema.
  if (databases.some(database =>
    (database.name === scope.databaseName && ![0, 1, 2, 3, 4].includes(database.version ?? -1)) ||
    (database.name === scope.databaseName + '-maintenance-lock' && ![0, 1].includes(database.version ?? -1)))) {
    throw new IsolationError('An existing preview database or maintenance database has an incompatible schema version.');
  }
}
