export function downloadV3(file: Blob, prefix = 'FocusTodo-V3') {
    const link = document.createElement('a');
    const url = URL.createObjectURL(file);
    try {
        link.href = url;
        link.download = prefix + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.ftbackup';
        document.body.append(link);
        link.click();
    } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
}
