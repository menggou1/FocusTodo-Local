import { createV3InputReader } from './reader.mjs';
import { inspectContent } from './inspect.mjs';
import { validateBackup } from './source-validation.mjs';
import { convertV3 } from './convert.mjs';

export function createCompatibilityImport({ crypto, compression, timerCore, codec, now, translate, validateBackupImage }) {
    const reader = createV3InputReader({ crypto, compression });
    async function v3File(input) {
        let prefix;
        if (input instanceof Blob) prefix = new Uint8Array(await input.slice(0,8).arrayBuffer());
        else if (input instanceof ArrayBuffer) prefix = new Uint8Array(input,0,Math.min(8,input.byteLength));
        else if (ArrayBuffer.isView(input)) prefix = new Uint8Array(input.buffer,input.byteOffset,Math.min(8,input.byteLength));
        else return null;
        if (new TextDecoder().decode(prefix) !== 'FTBACKUP') return null;
        return input instanceof Blob ? input : new Blob([input]);
    }
    return async input => {
        const file = await v3File(input);
        if (!file) return codec.decode(input);
        const {payload,format,fingerprint} = await reader.open(file);
        const inspected = inspectContent(payload, (data, options) =>
            validateBackup(data, { timerCore, validateScope: codec.validateScope, translate }, options), true);
        if (validateBackupImage) {
            const source = inspected.data.localStorage;
            const themes = JSON.parse(source['lexible-custom-themes'] ?? '{}');
            const images = new Set();
            if (/^data:/i.test(source.Portrait ?? '')) images.add(source.Portrait);
            for (const theme of Object.values(themes)) for (const name of ['dataUrl','thumbnail','originalDataUrl'])
                if (theme[name] !== undefined) images.add(theme[name]);
            for (const image of images) await validateBackupImage(image);
        }
        const { data, losses, forest } = convertV3(inspected.data, now());
        return { data, format: 'json', scope: 'full', decodedBytes: new TextEncoder().encode(JSON.stringify(data)).length,
            compatibility: { format, fingerprint, created: inspected.summary.created, losses, forest } };
    };
}
