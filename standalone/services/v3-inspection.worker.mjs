import { createTimerCore } from '../domain/timer-core.mjs';
import { createBackupCodec } from './backup-codec.mjs';
import { createV3Backup } from './backup-v3.mjs';
import { validateBackup } from './backup-validation.mjs';

const timerCore = createTimerCore();
const {validateScope} = createBackupCodec();
const backup = createV3Backup({crypto:globalThis.crypto, validate:(input,options)=>validateBackup(input,{timerCore,validateScope},options)});
let started=false, candidate;

self.onmessage = async ({data}) => {
    if (data.type==='restore' && candidate) {
        self.postMessage({type:'candidate',data:candidate});
        candidate=undefined;
        self.close();
    } else if (data.type==='export' && !started) {
        started=true;
        try {
            const result=await backup.encodeChunked(data.snapshot,data.compressRecords,undefined,phase=>self.postMessage({type:'phase',phase}));
            self.postMessage({type:'exported',...result});
        } catch(error) {
            self.postMessage({type:'error',code:error?.code||'failed',field:error?.field,workerStack:error?.stack});
        } finally {
            self.close();
        }
    } else if (data.type==='inspect' && !started) {
        started=true;
        try {
            const result=await backup.open(data.file,undefined,phase=>self.postMessage({type:'phase',phase}));
            candidate=result.data;
            self.postMessage({type:'preview',summary:result.summary});
        } catch(error) {
            self.postMessage({type:'error',code:error?.code||'failed',field:error?.field,workerStack:error?.stack});
            self.close();
        }
    }
};
