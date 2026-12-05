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

export function pngChunkChecksum(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

export function retainAvatarSource(portrait, original) {
    const mime = avatarSourceType(original);
    if (!mime || original.byteLength > avatarSourceLimit || !portrait.startsWith('data:image/png;base64,')) {
        throw new Error('Invalid cropped avatar source');
    }
    const png = Uint8Array.from(atob(portrait.slice('data:image/png;base64,'.length)), char => char.charCodeAt(0));
    const end = png.length - 12;
    if (!startsWith(png, pngSignature) || !startsWith(png.subarray(end), [0, 0, 0, 0, 73, 69, 78, 68])) {
        throw new Error('Invalid cropped avatar PNG');
    }

    // foCA is a private PNG ancillary chunk, unsafe to copy upon image edits.
    // Payload v1: one version byte, one MIME index, then the exact original bytes.
    const chunk = new Uint8Array(original.length + 14);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, original.length + 2);
    chunk.set([102, 111, 67, 65, 1, mimeTypes.indexOf(mime)], 4);
    chunk.set(original, 10);
    view.setUint32(chunk.length - 4, pngChunkChecksum(chunk.subarray(4, -4)));
    const combined = new Uint8Array(png.length + chunk.length);
    combined.set(png.subarray(0, end));
    combined.set(chunk, end);
    combined.set(png.subarray(end), end + chunk.length);
    let binary = '';
    for (let offset = 0; offset < combined.length; offset += 32768) {
        binary += String.fromCharCode(...combined.subarray(offset, offset + 32768));
    }
    return 'data:image/png;base64,' + btoa(binary);
}
