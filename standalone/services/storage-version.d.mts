export const storageClientVersion: string;
export const storageProtocol: number;
export function versionError(reason: 'newer'|'unsupported'|'unverified'|'busy', requiredVersion?: string): Error;
