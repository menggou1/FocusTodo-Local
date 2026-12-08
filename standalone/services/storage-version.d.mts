export const storageClientVersion: string;
export function versionError(reason: 'newer'|'unsupported'|'unverified'|'busy', requiredVersion?: string): Error;
