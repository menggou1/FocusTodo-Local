import { identifyVersion } from '../domain/release.mjs';
import { ServiceError } from './errors.mjs';
import release from '../../release.json' with { type: 'json' };

// The 3.0.0 work branch still ships the published 2.2.1 release metadata
// until release preparation. Later releases use their own local version.
export const storageClientVersion = release.localVersion === '2.2.1' ? '3.0.0' : release.localVersion;
export const siteVersionKey = 'storage-version';
export const protocolKey = 'client-protocol';
const family = 'FocusTodoStandalone';
export const storageProtocol = 2;

export function versionRecord(id, appVersion, schemaVersion) {
    return { id, protocol: storageProtocol, family, appVersion, schemaVersion };
}

export function versionError(reason, requiredVersion) {
    const error = new ServiceError('incompatible-client', 'Local data version check failed (' + reason + ')');
    error.versionReason = reason;
    error.requiredVersion = requiredVersion;
    return error;
}

export function checkProtocol(record) {
    if (record !== undefined && (![1,storageProtocol].includes(record?.protocol) || record.family !== family)) throw versionError('unsupported');
}

export function checkStoredVersion(marker, current, schemaVersion, required = false) {
    if (marker === undefined && !required) return;
    checkProtocol(marker);
    const saved = identifyVersion(marker?.appVersion), client = identifyVersion(current);
    if (!saved || !client || !Number.isInteger(marker.schemaVersion) || marker.schemaVersion < 1 ||
        marker.schemaVersion > schemaVersion) throw versionError('unverified');
    const firstDifference = saved.parts.findIndex((part, index) => part !== client.parts[index]);
    if (firstDifference >= 0 && saved.parts[firstDifference] > client.parts[firstDifference])
        throw versionError('newer', saved.version);
}

export function readVersionRecords(store, consume) {
    const protocol = store.get(protocolKey), version = store.get(siteVersionKey);
    version.onsuccess = () => consume(protocol.result, version.result);
}
