export const avatarSourceLimit: number;
export function avatarSourceType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | null;
export function retainAvatarSource(portrait: string, original: Uint8Array): string;
