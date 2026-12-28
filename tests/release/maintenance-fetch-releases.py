"""Prepare immutable published packages for the 2.x compatibility browser tests."""
import hashlib
import pathlib
import time
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
RELEASES = {
    '2.2.1': 'fc42c72146a0f387fa7e941c41d0f7ac3dcb428f0a8e6deeb9b7b4650f95c0c2',
    '3.0.0': '90a0c0cf11b3c9ed880642e2b0653d89effc368b2499016545fc4cbca396b1d9',
}

def digest(file):
    with file.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()

for version, expected in RELEASES.items():
    directory = ROOT / 'dist' / 'acceptance' / '2.99.0' / 'released' / version
    directory.mkdir(parents=True, exist_ok=True)
    archive = directory / f'FocusTodo-{version}.zip'
    if not archive.exists():
        url = f'https://github.com/menggou1/FocusTodo-Local/releases/download/{version}/{archive.name}'
        partial = archive.with_suffix('.part')
        for attempt in range(1, 4):
            try:
                with urllib.request.urlopen(url, timeout=60) as response, partial.open('wb') as out:
                    while block := response.read(1024 * 1024):
                        out.write(block)
                if digest(partial) != expected:
                    raise ValueError(f'Unexpected SHA-256 for {version}')
                partial.replace(archive)
                break
            except (OSError, ValueError) as error:
                print(f'{version}: attempt {attempt} failed: {error}', flush=True)
                if attempt == 3:
                    raise
                time.sleep(attempt)
    if digest(archive) != expected:
        raise ValueError(f'Unexpected SHA-256 for existing {archive}')
    with zipfile.ZipFile(archive) as package:
        package.extractall(directory)
    print(f'Verified and prepared {version} {expected}', flush=True)
