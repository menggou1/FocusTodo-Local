import type { BackupSnapshot, V3BackupSummary, V3Inspection, V3InspectionPhase } from './core.mjs';

export function inspectV3InWorker(file:Blob,signal?:AbortSignal,
    phase?:(value:V3InspectionPhase)=>void):Promise<V3Inspection> {
    signal?.throwIfAborted();
    const worker=new Worker(new URL('./v3-inspection.worker.mjs',import.meta.url),{type:'module'});
    return new Promise((resolve,reject)=>{
        let requestRestore:((data:BackupSnapshot)=>void)|undefined;
        let rejectRestore:((error:unknown)=>void)|undefined;
        let closed=false;
        function dispose() {
            if(closed)return;
            closed=true;
            signal?.removeEventListener('abort',abort);
            worker.terminate();
        }
        function fail(error:unknown) {
            dispose();
            reject(error);
            rejectRestore?.(error);
        }
        function abort(){fail(signal?.reason)}
        signal?.addEventListener('abort',abort,{once:true});
        worker.onerror=event=>{event.preventDefault();fail(new Error('V3 inspection worker failed'))};
        worker.onmessageerror=()=>fail(new Error('V3 inspection result could not be read'));
        worker.onmessage=({data})=>{
            if(closed)return;
            switch(data.type) {
            case 'phase':
                phase?.(data.phase as V3InspectionPhase);
                break;
            case 'preview':
                resolve({
                    summary:data.summary as V3BackupSummary,
                    discard:()=>fail(new DOMException('V3 inspection discarded','AbortError')),
                    take:()=>{
                        if(closed||requestRestore)return Promise.reject(new Error('V3 preview no longer available'));
                        return new Promise<BackupSnapshot>((next,failed)=>{
                            requestRestore=next;rejectRestore=failed;
                            try{worker.postMessage({type:'restore'})}catch(error){fail(error)}
                        });
                    },
                });
                break;
            case 'candidate':
                dispose();
                requestRestore?.(data.data);
                break;
            case 'error':
                fail(Object.assign(new Error('V3 inspection failed'),{code:data.code,field:data.field,workerStack:data.workerStack}));
                break;
            }
        };
        try { worker.postMessage({type:'inspect',file}); }
        catch(error){fail(error)}
    });
}
