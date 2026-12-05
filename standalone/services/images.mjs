import { invariant } from './errors.mjs';
/** Browser adapter; the service itself never reaches into document or Image. */
export function createImageConverter({ createImage, createCanvas, createObjectURL, revokeObjectURL, setTimeout: schedule, clearTimeout: cancel }) {
    return (blob, options = {}) => new Promise((resolve, reject) => {
        const url = createObjectURL(blob), image = createImage(); let handle, thumbnailImage;
        const finish = () => { cancel(handle); image.onload = image.onerror = null;
            if(thumbnailImage)thumbnailImage.onload=thumbnailImage.onerror=null;revokeObjectURL(url); };
        handle = schedule(() => { finish(); image.src = ''; reject(new Error('Image decoding timed out')); }, 20000);
        image.onload = async () => {
            try {
                const width = image.naturalWidth, height = image.naturalHeight;
                invariant(width > 0 && height > 0, 'Invalid image dimensions');
                const crop = options.crop;
                if (crop) invariant([crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) &&
                    crop.x >= 0 && crop.y >= 0 && crop.width >= 1 && crop.height >= 1 &&
                    crop.x + crop.width <= width + 1e-8 && crop.y + crop.height <= height + 1e-8, 'Invalid wallpaper crop');
                const sourceWidth = crop?.width ?? width, sourceHeight = crop?.height ?? height;
                const scale = Math.min(1, 1920 / sourceWidth, 1080 / sourceHeight);
                const canvas = createCanvas();
                const size = crop ? Math.floor : Math.round;
                canvas.width = Math.max(1, size(sourceWidth * scale)); canvas.height = Math.max(1, size(sourceHeight * scale));
                const paint = () => canvas.getContext('2d').drawImage(image, crop?.x ?? 0, crop?.y ?? 0,
                    sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
                paint(); const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
                if (crop) {
                    const previewScale = Math.min(1, 240 / canvas.width, 160 / canvas.height);
                    canvas.width = Math.max(1, Math.floor(canvas.width * previewScale));
                    canvas.height = Math.max(1, Math.floor(canvas.height * previewScale));
                    paint();
                } else {
                    let thumbnailSource=image;
                    if(options.thumbnailFromCompressed){
                        thumbnailImage=createImage();
                        thumbnailSource=await new Promise((done,fail)=>{thumbnailImage.onload=()=>done(thumbnailImage);thumbnailImage.onerror=()=>fail(new Error('Thumbnail decoding failed'));thumbnailImage.src=dataUrl;});
                    }
                    canvas.width = 240; canvas.height = 160;
                    canvas.getContext('2d').drawImage(thumbnailSource, 0, 0, 240, 160);
                }
                const thumbnail = canvas.toDataURL('image/jpeg', 0.8); finish(); resolve({ dataUrl, thumbnail });
            } catch (error) { finish(); reject(error); }
        };
        image.onerror = () => { finish(); reject(new Error('Image decoding failed')); }; image.src = url;
    });
}
