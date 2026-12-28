// Source-format validation from official 3.0.0 af2176e.
// Keep the original inside the display PNG so one Portrait write commits both.
export const avatarSourceLimit = 2 * 1024 * 1024;
const mimeTypes = ['image/png', 'image/jpeg', 'image/gif'];
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const startsWith = (bytes, prefix) => prefix.every((value, i) => bytes[i] === value);

export function avatarSourceType(bytes) {
    if (startsWith(bytes, pngSignature)) return mimeTypes[0];
    if (startsWith(bytes, [255, 216, 255])) return mimeTypes[1];
    if (startsWith(bytes, [71, 73, 70, 56, 55, 97]) || startsWith(bytes, [71, 73, 70, 56, 57, 97])) return mimeTypes[2];
    return null;
}
