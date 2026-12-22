import { avatarSourceLimit, avatarSourceType, pngChunkChecksum } from './avatar-source.mjs';

const encodedLimit = 4 * 1024 * 1024;
const entryLimit = 64;
const libraryEntryLimit = 128;
const pixelLimit = 16 * 1024 * 1024;
export const imageKinds = ['avatar', 'avatarOriginal', 'wallpaper', 'wallpaperOriginal', 'thumbnail'];
export const customImageThemeId = id => /^custom_[\w-]+$/.test(id);
const bingId = '__bing_daily__';
const classic = new Set(['Leaf','Ocean','Sea','Trees','StarrySky','Desert','Forest','Mountain','Beach','City','Lake']);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const variants = { wallpaper: 'dataUrl', wallpaperOriginal: 'originalDataUrl', thumbnail: 'thumbnail' };

function themeLabel(row) {
    for (const value of [row?.originalName, row?.name]) {
        if (typeof value !== 'string') continue;
        const label = value.slice(0, 120).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim();
        if (label) return label;
    }
}

export function captureImageSettings(get, keys, journalKey, unavailable) {
    const read = () => ({
        journal: get(journalKey), portrait: get('Portrait'), library: get(keys.themes),
        active: get(keys.active), theme: get(keys.theme),
    });
    if (unavailable()) throw Error('Image inventory unavailable during data maintenance');
    const first = read();
    const second = read();
    if (first.journal !== null || second.journal !== null || unavailable() ||
        Object.keys(first).some(key => first[key] !== second[key])) throw Error('Image settings changed during capture');
    return first;
}

function binaryString(bytes) {
    let value = '';
    for (let i = 0; i < bytes.length; i += 32768) value += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return value;
}

function dimensions(bytes, mime) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (offset, count) => binaryString(bytes.subarray(offset, offset + count));
    if (mime === 'image/png') {
        if (bytes.length >= 33 && view.getUint32(8) === 13 && tag(12, 4) === 'IHDR')
            return [view.getUint32(16), view.getUint32(20)];
    } else if (mime === 'image/gif') {
        if (bytes.length >= 13) return [view.getUint16(6, true), view.getUint16(8, true)];
    } else if (mime === 'image/jpeg') {
        for (let offset = 2, count = 0; offset + 3 < bytes.length && count < 1024; count++) {
            if (bytes[offset++] !== 255) break;
            while (bytes[offset] === 255) offset++;
            const marker = bytes[offset++];
            if (offset + 2 > bytes.length) break;
            const size = view.getUint16(offset);
            if (size < 2 || offset + size > bytes.length) break;
            if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker) && size >= 8)
                return [view.getUint16(offset + 5), view.getUint16(offset + 3)];
            if (marker === 218 || marker === 217) break;
            offset += size;
        }
    } else if (bytes.length >= 30 && tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') {
        switch (tag(12, 4)) {
        case 'VP8X': return [1 + (view.getUint32(23, true) >>> 8), 1 + (view.getUint32(26, true) >>> 8)];
        case 'VP8 ':
            if (tag(23, 3) === '\x9d\x01\x2a') return [view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383];
            break;
        case 'VP8L':
            if (bytes[20] === 47) {
                const word = view.getUint32(21, true);
                return [1 + (word & 16383), 1 + ((word >>> 14) & 16383)];
            }
        }
    }
    return null;
}

// The cropped avatar stores its source in an optional foCA chunk in Portrait.
export function avatarOriginal(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let original = null;
    for (let offset = 8, chunks = 0; offset + 12 <= bytes.length; chunks++) {
        if (chunks >= 4096) return { state: 'unclassified' };
        const size = view.getUint32(offset), start = offset + 8, end = start + size;
        if (end + 4 > bytes.length) break;
        const type = view.getUint32(offset + 4);
        if (type === 0x666f4341) {
            if (original || size < 2) return { state: 'damaged' };
            if (size > avatarSourceLimit + 2 || bytes[start] !== 1) return { state: 'unclassified' };
            const source = bytes.subarray(start + 2, end);
            const mime = avatarSourceType(source);
            if (!mime || mime !== ['image/png', 'image/jpeg', 'image/gif'][bytes[start + 1]] ||
                pngChunkChecksum(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) return { state: 'damaged' };
            original = { bytes: source, mime };
        }
        if (type === 0x49454e44 && size === 0) return original;
        offset = end + 4;
    }
    return { state: 'unclassified' };
}

export function parseImage(value) {
    if (typeof value !== 'string' || !value) return { state: 'damaged' };
    if (value.length > encodedLimit) return { state: 'unclassified' };
    if (!/^data:/i.test(value)) return { state: /^(?:[a-z][\w+.-]*:|\.?\.?\/)/i.test(value) ? 'unclassified' : 'damaged' };
    const parts = /^data:(image\/[\w.+-]+);base64,/i.exec(value);
    if (!parts) return { state: /^data:image\/(png|jpe?g|gif|webp)(?:[;,]|$)/i.test(value) ? 'damaged' : 'unclassified' };
    const mime = parts[1].toLowerCase().replace('image/jpg','image/jpeg');
    if (!['image/png','image/jpeg','image/gif','image/webp'].includes(mime)) return { state: 'unclassified' };
    try {
        const key = atob(value.slice(parts[0].length));
        const bytes = new Uint8Array(key.length);
        for (let i = 0; i < key.length; i++) bytes[i] = key.charCodeAt(i);
        return { bytes, key, mime };
    } catch { return { state: 'damaged' }; }
}

async function checkRaster(image, decode, signal) {
    if (image.state) return image.state;
    const { bytes, mime } = image;
    if (mime !== 'image/webp' && avatarSourceType(bytes) !== mime) return 'damaged';
    const size = dimensions(bytes, mime);
    if (!size) {
        // A recognized container can use an uncommon header the bounded parser does not cover.
        if (mime === 'image/jpeg' && bytes.length >= 8 || mime === 'image/webp' &&
            bytes.length >= 20 && binaryString(bytes.subarray(0, 4)) === 'RIFF' &&
            binaryString(bytes.subarray(8, 12)) === 'WEBP') return 'unclassified';
        return 'damaged';
    }
    if (size.some(value => value === 0)) return 'damaged';
    if (size.some(value => value > 8192) || size[0] * size[1] > pixelLimit || !decode) return 'unclassified';
    return decode(bytes, mime, signal);
}

export async function inspectLocalImages(snapshot, { decode, signal, yieldTurn = () => Promise.resolve(), clock = () => performance.now(), onReadable } = {}) {
    const counts = Object.fromEntries(imageKinds.map(kind => [kind, { readable: 0, damaged: 0, unclassified: 0 }]));
    const bytes = { avatar: 0, wallpapers: 0 };
    const shared = new Map(), references = [], knownThemes = [];
    let library = snapshot.library === null ? {} : null, libraryState = 'readable', excludedEntries = 0;
    const active = snapshot.active || snapshot.theme;
    if (snapshot.library?.length > encodedLimit) libraryState = 'unclassified';
    else if (snapshot.library !== null) {
        try { library = JSON.parse(snapshot.library); } catch { /* Invalid JSON. */ }
        if (!record(library)) { library = null; libraryState = 'damaged'; }
    }
    let checked = 0, unscannedEntries = 0;
    const deadline = clock() + 8000;
    const note = (kind, themeId, state) => { references.push({kind, themeId, state}); };
    async function check(kind, image, themeId = null, eligible = true, themeName) {
        signal?.throwIfAborted();
        if (++checked > entryLimit || clock() >= deadline) {
            counts[kind].unclassified++;
            if (eligible) note(kind, themeId, 'unclassified');
            return;
        }
        await yieldTurn();
        signal?.throwIfAborted();
        const state = await checkRaster(image, decode, signal);
        signal?.throwIfAborted();
        counts[kind][state]++;
        if (eligible) note(kind, themeId, state);
        if (eligible && state === 'readable') {
            const key = image.key ?? binaryString(image.bytes);
            const members = shared.get(key) ?? [];
            members.push(themeName ? {kind, themeId, themeName} : {kind, themeId});
            shared.set(key, members);
            if (onReadable) await onReadable({kind, themeId, bytes: image.bytes, mime: image.mime});
        }
    }
    const measure = (value, previous) => {
        if (previous === null || typeof value !== 'string' || value.length > encodedLimit || !/^data:image\//i.test(value)) return null;
        return previous + new TextEncoder().encode(value).byteLength;
    };
    if (snapshot.portrait && snapshot.portrait !== 'img/header-portrait.png') {
        bytes.avatar = measure(snapshot.portrait, 0);
        const portrait = parseImage(snapshot.portrait);
        await check('avatar', portrait);
        if (portrait.mime === 'image/png' && counts.avatar.readable) {
            const source = avatarOriginal(portrait.bytes);
            if (source) await check('avatarOriginal', source);
            else note('avatarOriginal', null, 'absent');
        } else note('avatarOriginal', null, counts.avatar.readable ? 'absent' : 'unclassified');
    } else {
        note('avatar', null, 'absent');
        note('avatarOriginal', null, 'absent');
    }
    const recognizedActive = active && (customImageThemeId(active) || active === bingId);
    let activeState = !active || classic.has(active) ? 'builtin' : 'unclassified';
    if (recognizedActive && library) {
        const row = library[active];
        if (!Object.hasOwn(library, active) || record(row) && !Object.hasOwn(row, 'dataUrl')) activeState = 'missing';
        else activeState = record(row) && typeof row.dataUrl === 'string' && row.dataUrl.length ? 'present' : 'damaged';
    }
    if (library) {
        const ids = Object.keys(library);
        unscannedEntries = Math.max(0, ids.length - libraryEntryLimit);
        for (const id of ids.slice(0, libraryEntryLimit)) {
            if (!customImageThemeId(id) && id !== bingId) { excludedEntries++; continue; }
            const row = library[id], eligible = id !== bingId && record(row) && row.type !== 'bing' && id.length <= 256;
            if (id !== bingId) knownThemes.push(id);
            const name = eligible ? themeLabel(row) : undefined;
            for (const [kind, field] of Object.entries(variants)) {
                const value = record(row) ? row[field] : undefined;
                if (value === undefined && field !== 'dataUrl') {
                    if (eligible) note(kind, id, 'absent');
                    continue;
                }
                bytes.wallpapers = measure(value, bytes.wallpapers);
                if (id === bingId) continue;
                if (checked >= entryLimit) {
                    counts[kind].unclassified++;
                    if (eligible) note(kind, id, 'unclassified');
                } else await check(kind, parseImage(value), id, eligible, name);
            }
        }
    }
    if (activeState === 'present' && active !== bingId && recognizedActive) {
        const checkedActive = references.find(ref => ref.kind === 'wallpaper' && ref.themeId === active);
        if (checkedActive?.state === 'damaged') activeState = 'damaged';
        else if (checkedActive?.state !== 'readable') activeState = 'unclassified';
    }
    if (!library || unscannedEntries) bytes.wallpapers = null;
    const duplicates = [];
    for (const [contents, members] of shared) {
        if (members.length < 2) continue;
        const bytesPerImage = contents.length;
        // The avatar source already lives inside Portrait. Count it as a
        // matching reference, without charging it as another stored field.
        const copies = members.filter(ref => ref.kind !== 'avatarOriginal').length;
        duplicates.push({ members, bytesPerImage, duplicateBytes: Math.max(0, copies - 1) * bytesPerImage });
    }
    return { bytes, counts, libraryState, activeState, excludedEntries, unscannedEntries,
        cachedBing: !!library && Object.hasOwn(library, bingId),
        duplicateGroups: duplicates.length, duplicateEntries: duplicates.reduce((total, group) => total + group.members.length, 0),
        duplicateDetails: duplicates, references, knownThemes };
}
