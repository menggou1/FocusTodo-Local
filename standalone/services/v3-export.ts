import type { BackupSnapshot, V3ExportPhase, V3ChunkedExport } from './core.mjs';

export function exportV3InWorker(snapshot: BackupSnapshot, compressRecords: boolean, signal?: AbortSignal,
    phase?: (value: V3ExportPhase) => void): Promise<V3ChunkedExport> {
    signal?.throwIfAborted();
    const worker = new Worker(new URL('./v3-inspection.worker.mjs', import.meta.url), {type:'module'});
    return new Promise((resolve, reject) => {
        let closed = false;
        function dispose() {
            closed = true;
            signal?.removeEventListener('abort', abort);
            worker.terminate();
        }
        function fail(error: unknown) {
            if (closed) return;
            dispose();
            reject(error);
        }
        function abort() { fail(signal?.reason); }
        signal?.addEventListener('abort', abort, {once:true});
        worker.onerror = event => { event.preventDefault(); fail(new Error('V3 export worker failed')); };
        worker.onmessageerror = () => fail(new Error('V3 export result could not be read'));
        worker.onmessage = ({data}) => {
            if (closed) return;
            if (data.type === 'phase') phase?.(data.phase);
            else if (data.type === 'exported') { dispose(); resolve({file:data.file,compressed:data.compressed,fallback:data.fallback}); }
            else if (data.type === 'error') fail(Object.assign(new Error('V3 export failed'), {code:data.code,field:data.field,workerStack:data.workerStack}));
        };
        try { worker.postMessage({type:'export',snapshot,compressRecords}); }
        catch (error) { fail(error); }
    });
}
