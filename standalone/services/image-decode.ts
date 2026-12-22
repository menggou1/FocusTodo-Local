export function decodeStoredImage(bytes: Uint8Array<ArrayBuffer>, mime: string, signal: AbortSignal): Promise<'readable'|'damaged'|'unclassified'> {
    if (typeof Image.prototype.decode !== 'function') return Promise.resolve('unclassified');
    return new Promise<'readable'|'damaged'|'unclassified'>(resolve => {
        const image = new Image();
        const url = URL.createObjectURL(new Blob([bytes], {type: mime}));
        let finished = false;
        const stop = () => finish('unclassified');
        const timeout = window.setTimeout(stop, 1500);
        function finish(result: 'readable'|'damaged'|'unclassified') {
            if(finished)return;
            finished=true;
            window.clearTimeout(timeout);
            signal.removeEventListener('abort', stop);
            image.removeAttribute('src');
            URL.revokeObjectURL(url);
            resolve(result);
        }
        if (signal.aborted) { stop(); return; }
        signal.addEventListener('abort', stop, {once:true});
        image.src = url;
        void image.decode().then(() => finish('readable'), () => finish('damaged'));
    });
}
