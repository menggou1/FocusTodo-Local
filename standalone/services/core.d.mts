import type {SettingPreset, PresetCategory, PresetValue} from './preset-model.mjs';
import type { SnapshotSource } from '../app/contracts';

export type StoreName = 'Project' | 'Task' | 'Subtask' | 'Pomodoro' | 'Schedule' | 'Group' | 'GroupUser' | 'Message' | 'TimerSession' | 'LocalMeta';
export type CompatibleRecord = { [key: string]: unknown };
export interface TimerConfig {
    interval: number; shortBreak: number; longBreak: number; longEvery: number;
    autoWork: boolean; autoBreak: boolean; banBreak: boolean;
}
export interface Recovery {
    from: number; to: number; priorState: 'work' | 'rest'; detectedAt: number;
    clockChanged?: boolean; source?: 'import';
}
export interface TimerSession {
    id: 'active'; sessionId: string; revision: number;
    state: 'initial' | 'work' | 'rest' | 'pause' | 'waitingForRest' | 'recovery';
    mode: 'countup' | 'countdown'; taskId: string; subtaskId: string; config: Readonly<TimerConfig>;
    cursorAt: number; observedAt: number; phaseElapsed: number; totalSeconds: number; recordedSeconds: number;
    spans: readonly { start: number; end: number }[]; sequence: number; blockSequence: number;
    completed: number; pendingRecovery: Readonly<Recovery> | null; pausedFrom?: 'rest';
}
export interface TimerAction {
    type: 'start' | 'pause' | 'resume' | 'rest' | 'stop' | 'mode' | 'switchTask' | 'detach' | 'configure' | 'flush' | 'resolve' | 'tick';
    sessionId?: string; expectedSession?: string; mode?: 'countup' | 'countdown';
    taskId?: string; subtaskId?: string; config?: Partial<TimerConfig>; completed?: number;
    gapMs?: number; cutoff?: number; continue?: boolean; paused?: boolean;
}
export interface TimerResult {
    session: TimerSession; records: CompatibleRecord[];
    events: { type: 'work' | 'break'; at: number }[]; recovered: boolean;
}
export interface BackupSnapshot {
    meta: { app: 'FocusTodo'; exportVersion: 1 | 2; dbVersion: number; dbName?: string;
        exportDate?: string; patch?: string; scope?: 'full' | 'without-wallpapers' };
    indexedDB: Partial<Record<StoreName, CompatibleRecord[]>>;
    localStorage: Record<string, string>;
}
export interface BackupOptions { format?: 'json' | 'gzip'; includeWallpapers?: boolean }
export interface BackupInspection {
    data: BackupSnapshot; format: 'json' | 'gzip'; scope: 'full' | 'without-wallpapers'; decodedBytes: number;
}
export type BackupRecovery = { kind: 'defaults' } | {
    kind: 'recovered'; defaulted: number; linked: number; removedInvalid: number;
    missingTables: string[]; omitted: Record<string, number>; ignoredSettings: number; unknownSections?: number; orphaned: number;
    details: { kind: 'default' | 'link' | 'repeat' | 'conflict' | 'selectedConflict' | 'omittedConflict' | 'mergedConflict' | 'invalid' | 'invalidField' | 'orphan' | 'missing' | 'ignored'; position: string; source?: string; selected?: string }[];
    detailCount: number; conflicts: number; preserveForest: boolean; rewardExcluded?: number;
};
export interface LegacyImportInspection extends BackupInspection { recovery?: BackupRecovery }
export interface V3BackupSummary {
    created: string; counts: Readonly<Record<string, number>>; settings: number; images: number; bytes: number; presets:number;
    resources: Readonly<{avatars: number; backgrounds: number; originals: number; thumbnails: number}>;
    forest: Readonly<{entries: number; pending: number}>;
}
export type V3ChunkedExport = {file: Blob; compressed: boolean; fallback: boolean};
export type EmergencySettingField='workInterval'|'shortBreakInterval'|'longBreakInterval'|'longBreakPomodoros'|'isDarkMode'|
    'autoWorkEnabled'|'autoBreakEnabled'|'banBreakEnabled'|'isCountdown'|'portrait'|
    'completeSoundEnabled'|'workAlarm'|'breakAlarm'|'bgMusic'|'ringtoneVolume'|'whiteNoiseVolume';
export type EmergencySettingValue=number|boolean|string;
export type EmergencySettingsSummary={created:string;values:Partial<Record<EmergencySettingField,EmergencySettingValue>>;missing:EmergencySettingField[]};
export type EmergencySettingsExport={supported:boolean;exportSettings(signal?:AbortSignal):Promise<{file:Blob;summary:EmergencySettingsSummary}>};
export type EmergencyWallpaperSummary={name:string;original:boolean;thumbnail:boolean};
export type EmergencyFocusSummary = {first:string;last:string;start:number;end:number;zone:string;created:string;records:number;deleted:number;taskRefs:number;subtaskRefs:number};
export type EmergencyFocusSelectionSummary = {batches:readonly EmergencyFocusSummary[];records:number;deleted:number};
export type EmergencyListSummary = {name:string; created:string; lists:number; tasks:number; subtasks:number; folder?:string; schedules?:number; focusRecords?:number; tags?:number};
export type V3ExportPhase = 'snapshot'|'encoding'|'validating'|'checksumming';
export type V3InspectionPhase = 'reading'|'checksumming'|'validating';
export interface V3Inspection { readonly summary: V3BackupSummary; take(): Promise<BackupSnapshot>; discard(): void }
export interface V3BackupPreview { readonly summary: V3BackupSummary; restore(): Promise<void>; discard(): void }
export interface EncodedBackup {
    data: BackupSnapshot; bytes: Uint8Array; rawBytes: number; size: number;
    format: 'json' | 'gzip'; fallback: boolean; extension: '.json' | '.json.gz';
    scope: 'full' | 'without-wallpapers'; mime: 'application/gzip' | 'application/json';
}
export type TransactionBody<T> = (tx: IDBTransaction, done: (value: T) => void, fail: (error: Error) => void) => void;
/** Repository is for other services. Components consume domain commands/snapshots. */
export interface DataRepository {
    readonly DB_NAME: 'PomodoroDB6'; readonly DB_VERSION: 3;
    readonly BASE: readonly StoreName[]; readonly DATA: readonly StoreName[]; readonly ALL: readonly StoreName[];
    readonly maintenance: boolean;
    initialize(): Promise<void>;
    changed(type: string): void;
    read<T>(stores: StoreName[], body: TransactionBody<T>): Promise<T>;
    write<T>(stores: StoreName[], body: TransactionBody<T>): Promise<T>;
    defaultProjects(now?: number): CompatibleRecord[];
    validate(input: unknown): BackupSnapshot;
    snapshot(): Promise<BackupSnapshot>;
    publishStorageVersion(signal?: AbortSignal): Promise<void>;
    replace(input: unknown, options?: { backup?: boolean }): Promise<BackupSnapshot>;
    reset(): Promise<BackupSnapshot>;
    timerAction(action: TimerAction, now: number): Promise<TimerResult>;
    session(): Promise<TimerSession | null>;
    putPomodoro(record: CompatibleRecord): Promise<CompatibleRecord>;
    createCalendarTask(input: { name: string; count: number; interval: number; startTime: number;
        projectId: string; shortBreak?: number; addToTop?: boolean }): Promise<{ task: CompatibleRecord; schedules: CompatibleRecord[] }>;
    putSchedule(record: CompatibleRecord, expected?: CompatibleRecord): Promise<CompatibleRecord>;
    themeStorageOperation<T>(body: () => T | Promise<T>): Promise<T>;
    dispose(): void;
}
export type ThemeState = { themes: string | null; active: string | null; theme: string | null };
export interface Entity extends CompatibleRecord { id: string; name?: string; state?: number; order?: number }
export interface BusinessSnapshot {
    projects: readonly Readonly<Entity>[]; tasks: readonly Readonly<Entity>[]; subtasks: readonly Readonly<Entity>[];
    schedules: readonly Readonly<Entity>[]; records: readonly Readonly<Entity>[]; sessions: readonly Readonly<TimerSession>[];
}
export type BusinessCommand =
    | { type: 'restoreSchedules' | 'purgeSchedules'; rows: readonly Entity[] }
    | { type: 'restoreFocusRecords' | 'purgeFocusRecords'; rows: readonly Entity[]; rewardReview?: readonly {id:string;restored:number;forfeited:number}[] }
    | { type: 'restoreSubtasks' | 'purgeSubtasks'; rows: readonly Entity[] }
    | { type: 'addProject' | 'addSubtask' | 'addSchedule' | 'addRecord'; values: CompatibleRecord }
    | { type: 'addTask'; values: CompatibleRecord; folderId?: string }
    | { type: 'updateTask' | 'updateSubtask' | 'updateSchedule' | 'updateRecord'; id: string; changes: CompatibleRecord; expected?: CompatibleRecord }
    | { type: 'updateProject'; id: string; changes: CompatibleRecord; expected?: CompatibleRecord; orderContext?: Entity[] }
    | { type: 'removeProject' | 'removeSubtask' | 'removeSchedule' | 'removeRecord' | 'completeTask' | 'uncompleteTask' | 'toggleSubtask'; id: string; expected?: CompatibleRecord }
    | { type: 'removeTask'; id: string; preserveHistory?: boolean; repeat?: 'current'; expected?: CompatibleRecord }
    | { type: 'setProjectHidden'; id: string; hidden: boolean; expected?: CompatibleRecord }
    | { type: 'reorderProjects'; snapshot: {id: string; order: number}[]; from: string; to: string }
    | { type: 'reorderTasks'; snapshot: Entity[]; from: string; to: string; after: boolean }
    | { type: 'trashTask'; id: string; expected: CompatibleRecord }
    | { type: 'restoreTask'; id: string; projectId?: string; expected: CompatibleRecord }
    | { type: 'dropTaskOnSidebar'; id: string; projectId: string; expected: CompatibleRecord }
    | { type: 'restoreProjectOrder' };
export interface Report { time: number; count: number; byTask: Record<string, number>; byProject: Record<string, number> }
export interface PreferenceState {
    workInterval: number; shortBreakInterval: number; longBreakInterval: number; longBreakPomodoros: number;
    autoWorkEnabled: boolean; autoBreakEnabled: boolean; banBreakEnabled: boolean; completeSoundEnabled: boolean;
    newTaskOnTop: boolean; isCountdown: boolean; showFinishedTasksInToday: boolean; forestEnabled: boolean;
    workAlarm: string; breakAlarm: string; bgMusic: string; ringtoneVolume: number; whiteNoiseVolume: number;
    projectRegionWidth: number; language: 'auto' | 'en' | 'zh-CN'; externalNetwork: boolean; isDarkMode: boolean | null; defaultDeadline: number;
    forestScene: import('../domain/forest.mjs').ForestScene;
    forestStage: import('../domain/forest.mjs').ForestStageMode;
    widgetOrder: readonly number[]; visibleWidgets: readonly number[]; widgetExpanded: boolean;
    groupEnabled: false; rankingListEnabled: false;
}
export type WritablePreference = Exclude<keyof PreferenceState, 'groupEnabled' | 'rankingListEnabled'>;
export interface AudioService {
    update(): void; setTimerState(state: string): void; effect(file: string, volume?: number): void;
    audition(file: string, volume?: number): void; auditionVolume(value: number): void; volumeTip(value: number): void; stopAudition(): void;
    previewWhiteNoiseVolume(value: number | null): void;
    suspend(): void; resume(): void; dispose(): void;
}
export type LocalImageKind = 'avatar'|'avatarOriginal'|'wallpaper'|'wallpaperOriginal'|'thumbnail';
export type LocalImageReference = {kind: LocalImageKind; themeId: string|null};
export type ImageResourceHealth={revision:number;resources:number;references:number;orphanIds:string[];orphanBytes:number;unverifiedOrphans:number};
export type ImageStageHealth =
    | {state: 'empty'|'unavailable'|'damaged'|'limited'}
    | {state: 'checked'; unlinked: number; results: (LocalImageReference & {
        state: 'matching'|'changed'|'missingSource'|'unknownSource'|'sourceOnly'|'missingCopy'|'damagedCopy';
    })[]};
export interface CoreServices {
    readonly presets: {
        subscribe(listener: () => void): () => void;
        getSnapshot(): string | null;
        list():readonly SettingPreset[];
        activeId():string | null;
        save(id:string,expected:string):Promise<void>;
        create(name:string,categories:PresetCategory[]):Promise<void>;
        rename(id:string,name:string,expected:string):Promise<void>;
        copy(id:string,name:string):Promise<void>;
        remove(id:string,expected:string,expectedActive?:string|null):Promise<void>;
        prepareApply(id:string,categories:PresetCategory[]):Promise<{
            readonly changes:readonly {field:string;from:PresetValue;to:PresetValue}[];
            apply():Promise<void>;
        }>;
    };
    clearImageStage(signal: AbortSignal): Promise<'cleared'|'empty'>;
    prepareImageStage(signal: AbortSignal): Promise<{
        preview: {refs:number; unique:number; bytes:number; reserve:number; skipped:number; excluded:number; libraryUnknown:boolean; missingActive:boolean};
        commit(signal: AbortSignal, available: number | null): Promise<'created'|'reused'>;
    }>;
    prepareResourceImport(signal: AbortSignal): Promise<{
        preview: {state:'blocked'|'empty'|'needs-stage'|'ready'|'prepared';candidateState:'none'|'verified'|'stale'|'unknown';clientVersion:string;schemaVersion:number;
            refs:number;resources:number;bytes:number;skipped:number;excluded:number;libraryUnknown:boolean;missingActive:boolean;cachedBing:boolean;
            sourceDigest?:string;rows:(LocalImageReference & {state:'readable'|'damaged'|'unclassified'|'absent';resourceId:string|null;
                stageState?:'matching'|'changed'|'missingSource'|'unknownSource'|'sourceOnly'|'missingCopy'|'damagedCopy'|null})[]};
        commit?(signal:AbortSignal,available:number|null):Promise<'prepared'|'reused'>;
        saveCandidate?(signal:AbortSignal,available:number|null):Promise<'saved'|'reused'>;
        rehearse?(signal:AbortSignal,available:number|null):Promise<{resources:number;references:number;bytes:number;sourceDigest:string}>;
    }>;
    revokeResourceCandidate(signal:AbortSignal):Promise<'revoked'|'empty'>;
    isImageHealthStorageKey(key: string|null): boolean;
    inspectImageResources():Promise<ImageResourceHealth>;
    clearImageOrphans(expected:ImageResourceHealth):Promise<{count:number;bytes:number}>;
    subscribeImageHealth(listener: () => void): () => void;
    inspectStoredImages(signal: AbortSignal): Promise<{
        bytes: {avatar: number | null; wallpapers: number | null};
        counts: Record<LocalImageKind,
            {readable:number;damaged:number;unclassified:number}>;
        libraryState: 'readable'|'damaged'|'unclassified';
        activeState: 'builtin'|'present'|'missing'|'damaged'|'unclassified';
        excludedEntries: number;
        unscannedEntries: number;
        duplicateGroups: number;
        duplicateEntries: number;
        duplicateDetails: { members: (LocalImageReference & {themeName?:string})[]; bytesPerImage:number; duplicateBytes:number }[];
        stage: ImageStageHealth;
        stageSpace: {state:'unavailable'}|{state:'reported';unknownKeys:number;
            staged: {state:'absent'|'measured'|'unknown'|'limited';bytes:number|null;entries:number|null};
            candidate: {state:'absent'|'measured'|'unknown'|'limited';bytes:number|null;entries:number|null}};
    }>;
    inspectLocalRecords(): Promise<{schema:number;counts:Record<'Project'|'Task'|'Subtask'|'Schedule'|'Pomodoro',number>}>;
    readonly repository: DataRepository;
    readonly timer: SnapshotSource<Readonly<TimerSession> | null> & {
        refresh(): Promise<Readonly<TimerSession> | null>;
        recover(): Promise<Readonly<TimerSession> | null>;
        command(action: TimerAction): Promise<TimerResult>;
        view(): { state: string; interval: number; elapse: number; startTime: number; breakpoint: number } | null;
        dispose(): void;
    };
    readonly themes: { read(): ThemeState; commit(changes: Partial<ThemeState>): Promise<ThemeState> };
    readonly settings: SnapshotSource<Readonly<PreferenceState>> & {
        refresh(): Readonly<PreferenceState>; set<K extends WritablePreference>(field: K, value: PreferenceState[K]): Promise<Readonly<PreferenceState>>;
        setWidgetLayout(order: readonly number[], visible: readonly number[]): Promise<Readonly<PreferenceState>>;
        goals(): readonly {time: number; type: string; value: number; [key: string]: unknown}[]; setGoal(minutes: number): Promise<void>;
        timerConfig(task?: CompatibleRecord): TimerConfig; profile(): {name: string; avatar: string; account: string};
        subscribeProfile(listener: () => void): () => void;
        initializeIdentity(localName: string): Promise<void>; saveProfile(field: 'name' | 'avatar', value: string, original?: Uint8Array): Promise<{name: string; avatar: string; account: string}>;
        dispose(): void;
    };
    readonly business: SnapshotSource<Readonly<BusinessSnapshot>> & {
        prepareTaskDeletion(id: string): Promise<Readonly<{
            name?: string;
            trashing: boolean;
            repeating: boolean;
            history: boolean;
            confirm(repeat?: 'current', preserveHistory?:boolean): Promise<unknown>;
        }>>;
        inspectTrashDeletion(id: string): Promise<Readonly<{
            name: string; groupChildren: number|null; olderChildren: number;
            focus: number; schedules: number; timers: number; repeating: boolean;
        }>>;
        preparePermanentDeletion(id:string):Promise<Readonly<{
            name:string;groupChildren:number|null;olderChildren:number;focus:number;schedules:number;timers:number;repeating:boolean;
            originalList:Entity|null;reason:'relations'|'unsupported'|'unverified-rewards'|'pending-rewards'|null;
            pendingSunlight:number|null;confirm?:()=>Promise<unknown>;
        }>>;
        preparePermanentBatchDeletion(ids:readonly string[]):Promise<Readonly<{
            entries:readonly Readonly<{id:string;name:string;groupChildren:number|null;originalList:Entity|null;pendingSunlight:number|null;
                reason:'gone'|'legacy'|'relations'|'unsupported'|'unverified-rewards'|'pending-rewards'|null}>[];
            children:number;overLimit:boolean;confirm?:()=>Promise<unknown>;
        }>>;
        prepareEmptyTrash(selection?:Readonly<{tasks:readonly string[];lists:readonly string[]}>):Promise<Readonly<{
            counts:Readonly<{tasks:number;subtasks:number;schedules:number;focus:number;lists:number}>;
            total:number;reason:'empty'|'limit'|'gone'|'legacy'|'relations'|'unsupported'|'unverified-rewards'|'pending-rewards'|null;
            forfeitedSunlight:number;
            detachedRecords:number;
            updatedLists:number;
            names:readonly string[];
            confirm?:()=>Promise<number>;
        }>>;
        prepareTrashRestore(ids: readonly string[]): Promise<Readonly<{
            entries: readonly Readonly<{id: string; name: string; reason: 'gone'|'legacy'|'unsupported'|'list-owned'|null; original: Entity|null}>[];
            destinations: readonly Entity[];
            needsDestination: boolean;
            focusRewards: readonly Readonly<{id:string;restored:number;forfeited:number;endDate:number}>[];
            confirm(fallback: string, acceptExcluded: boolean): Promise<unknown>;
        }>>;
        prepareProjectTrashRestore(id:string):Promise<Readonly<{
            name:string;tasks:number;edges:number;relocated:boolean;
            focusRewards:readonly Readonly<{id:string;restored:number;forfeited:number}>[];
            confirm():Promise<unknown>;
        }>>;
        batch(commands: BusinessCommand[]): Promise<CompatibleRecord[]>;
        refresh(): Promise<Readonly<BusinessSnapshot>>;
        command(input: BusinessCommand, committed?: (result: CompatibleRecord | CompatibleRecord[]) => void): Promise<CompatibleRecord | CompatibleRecord[]>;
        search(keyword: string): readonly Entity[]; report(start: number, end: number): Report;
        tasksInView(view: {id: string; type: number}, finished?: boolean): readonly Entity[];
        history(filter?: {start?: number; end?: number; taskId?: string; subtaskId?: string}): readonly Entity[];
        progress(taskId: string): number[];
        buckets(start: number, end: number, unit?: 'day' | 'week' | 'month' | 'year'): (Report & {start: number; end: number})[];
        reminders(read?: string[]): {due: readonly Entity[]; unread: readonly Entity[]; next: number}; dispose(): void;
    };
    readonly language: { readonly locale: string; text<T>(value: T): T | string; lookup(key: string, value?: string): string;
        legacyText(key: string, ...args: unknown[]): string; update(entry: CompatibleRecord): CompatibleRecord;
        accountName(value: string): string; setPreference(value: 'auto' | 'en' | 'zh-CN'): Promise<Readonly<PreferenceState>> };
    readonly network: {
        request(input: string, type?: 'json' | 'blob' | 'text', options?: {signal?: AbortSignal; timeout?: number}): Promise<unknown>;
        permits(input: string): boolean; cancel(): void; dispose(): void;
    };
    readonly wallpaper: { read(): Record<string, CompatibleRecord>; fresh(value: CompatibleRecord): boolean; cancel(): void;
        subscribe(listener: () => void): () => void; getSnapshot(): Readonly<{ loading: boolean; version: number }>;
        add(blob: Blob, name?: string, crop?: {x:number;y:number;width:number;height:number}): Promise<string>; select(id: string): Promise<void>; classic(id: string): Promise<void>;
        remove(id: string): Promise<void>; bing(): Promise<CompatibleRecord>; dispose(): void };
    readonly audio: AudioService | undefined;
    readonly forest: { dailyLaunch(): Promise<void>; rewards(): Promise<{itemType: 0 | 1 | 2 | 3; id: string; date: number; powerValue: number}[]>; read(): CompatibleRecord; get(field: string): string | number; set(field: string, value: string | number): Promise<void>;
        purchase(kind:'badge'):Promise<boolean>;
        buyMakeupCard():Promise<boolean>; redeemMakeup(date:string):Promise<'redeemed'|'no-card'|'unavailable'>;
        subscribe(listener:()=>void):()=>void; getSnapshot():string|null;
        collectAll(items:{itemType:number;id:string;date:number;powerValue:number}[]):Promise<{amount:number;totalPoints:number}>;
        collect(item: {itemType: 0 | 1 | 2 | 3; id: string; date: number; powerValue: number}): Promise<CompatibleRecord>;
        syncAchievements(): Promise<{metrics: {seconds: number; tasks: number; days: number; login:number}; earned: Record<string, number>; reward: number; unlocked: string[]}> };
    readonly calendar: {
        layoutEvents(events: readonly {id: string; start: number; end: number}[], start: number, end: number, minuteHeight: number): CompatibleRecord[];
        deadlineInSevenDays(now?: number): number;
        events(start: number, end: number): {id: string; type: string; start: number; end: number; record: CompatibleRecord}[];
        createTask(input: Parameters<DataRepository['createCalendarTask']>[0]): ReturnType<DataRepository['createCalendarTask']>;
        put(record: CompatibleRecord, expected?: CompatibleRecord): Promise<CompatibleRecord>;
    };
    readonly notifications: SnapshotSource<NotificationPermission | 'unavailable'> & { refresh(): NotificationPermission | 'unavailable';
        requestPermission(): Promise<NotificationPermission | 'unavailable'>; show(title: string, body: string): boolean; dispose(): void };
    readonly reminders: SnapshotSource<{due: readonly Entity[]; unread: readonly Entity[]; next: number}> & {
        refresh(notify?: boolean): {due: readonly Entity[]; unread: readonly Entity[]; next: number} | undefined;
        markRead(): Promise<{due: readonly Entity[]; unread: readonly Entity[]; next: number}>; dispose(): void };
    readonly release: { readonly metadata: {version: string; sourceVersion: string; author: string; date: string; schemaVersion: 3; updates: readonly CompatibleRecord[]};
        hasUnread(): boolean; entries(): CompatibleRecord[]; markRead(version: string): Promise<void>;
        identify(value: string): {kind: 'legacy-local' | 'independent'; version: string; parts: readonly number[]} | null };
    refresh(): Promise<void>; suspend(): void; resume(): void;
    startForTask(taskId: string, subtaskId?: string, mode?: 'countup' | 'countdown'): Promise<TimerResult>;
    readonly emergencySettings:{
        readonly supported:boolean;readonly maxBytes:number;
        prepare(file:Blob,signal?:AbortSignal):Promise<{summary:EmergencySettingsSummary;changes:readonly {field:EmergencySettingField;from:EmergencySettingValue|null;to:EmergencySettingValue}[];restore():Promise<EmergencySettingsSummary>}>;
    };
    readonly emergencyAppearance:CoreServices['emergencySettings'];
    readonly emergencyTimerBehavior:CoreServices['emergencySettings'];
    readonly emergencySound:CoreServices['emergencySettings'];
    readonly emergencyAvatar:CoreServices['emergencySettings'];
    readonly emergencyWallpaper:{
        readonly supported:boolean;
        prepare(file:Blob,signal?:AbortSignal):Promise<{summary:EmergencyWallpaperSummary;restore():Promise<unknown>}>;
    };
    readonly emergencyFocus: {
        readonly supported:boolean; readonly maxBytes:number;
        exportRange(first:string,last:string,signal?:AbortSignal):Promise<{file:Blob;summary:EmergencyFocusSummary}>;
        prepare(file:Blob,signal?:AbortSignal):Promise<{summary:EmergencyFocusSummary;restore():Promise<EmergencyFocusSummary>}>;
        prepareMany(files:Blob[],signal?:AbortSignal):Promise<{summary:EmergencyFocusSelectionSummary;restore():Promise<EmergencyFocusSelectionSummary>}>;
    };
    readonly emergencyList: {
        readonly supported: boolean; readonly maxBytes: number;
        exportList(projectId: string, signal?: AbortSignal): Promise<{file: Blob; summary: EmergencyListSummary}>;
        prepare(file: Blob, signal?: AbortSignal): Promise<{summary: EmergencyListSummary; restore(): Promise<EmergencyListSummary>}>;
    };
    readonly backupV3: {
        readonly supported: boolean; readonly maxBytes: number;
        readonly confirmedSave: {
            getSnapshot(): { confirmedAt: number; version: 3 } | 'unavailable' | null | undefined;
            subscribe(listener: () => void): () => void;
            confirm(): Promise<void>;
        };
        export(signal?: AbortSignal, phase?: (value: V3ExportPhase) => void): Promise<Blob>;
        exportChunked(compressRecords: boolean, signal?: AbortSignal, phase?: (value: V3ExportPhase) => void): Promise<V3ChunkedExport>;
        inspect(file: Blob): Promise<V3BackupSummary>;
        prepareRestore(file: Blob, signal?: AbortSignal, phase?: (value: V3InspectionPhase) => void): Promise<V3BackupPreview>;
    };
    readonly backup: {
        readonly maxBytes: number;
        export(options?: BackupOptions): Promise<EncodedBackup>;
        prepareCompatibilityExport(): Promise<{ file: Blob; summary: {
            counts: Record<'Project'|'Task'|'Subtask'|'Schedule'|'Pomodoro', number>;
            settings: number; images: number; omittedRows: number; omittedImages: number;
            invalidFields: number; adjustedLinks: number; omittedSettings: number; defaultedTheme: boolean;
        } }>;
        inspect(input: string | Blob | ArrayBuffer | ArrayBufferView): Promise<BackupInspection>;
        inspectImport(input: string | Blob | ArrayBuffer | ArrayBufferView): Promise<LegacyImportInspection>;
        restoreImport(input: string | Blob | ArrayBuffer | ArrayBufferView, onProgress?: (written:number,total:number)=>void): Promise<BackupSnapshot>;
        reset(): Promise<BackupSnapshot>;
        restore(input: string | Blob | ArrayBuffer | ArrayBufferView, options?: { backup?: boolean }): Promise<BackupSnapshot>;
    };
    dispose(): void;
}
export interface CoreCapabilities {
    exportV3InWorker?(snapshot: BackupSnapshot, compressRecords: boolean, signal?: AbortSignal, phase?: (value: V3ExportPhase) => void): Promise<V3ChunkedExport>;
    inspectV3InWorker?(file: Blob, signal?: AbortSignal, phase?: (value: V3InspectionPhase) => void): Promise<V3Inspection>;
    decodeStoredImage?(bytes: Uint8Array<ArrayBuffer>, mime: string, signal: AbortSignal): Promise<'readable'|'damaged'|'unclassified'>;
    storage: Storage; indexedDB: IDBFactory; now(): number; randomUUID(): string; random(): number;
    databaseName?: string; storagePrefix?: string; storageVersion?: string; startupSignal?: AbortSignal;
    appVersion?: string; encodeBase64(value: string): string;
    releaseConfig?: {localVersion: string; officialVersion: string; date: string; updates: CompatibleRecord[]; [key: string]: unknown};
    decodeBase64?(value: string): string; languages?: readonly string[];
    origin?: string; fetch?: typeof fetch; createAudio?(file: string): HTMLAudioElement;
    image?(blob: Blob, options?: {thumbnailFromCompressed?: boolean}): Promise<{dataUrl: string; thumbnail: string}>; notification?: typeof Notification; notificationIcon?: string;
    visible?(): boolean; focus?(): void;
    setTimeout?(callback: () => void, delay: number): unknown; clearTimeout?(handle: unknown): void;
    observe?(handlers: {refresh(): void; suspend(): void; resume(): void; visibility(): void; interaction(): void}): () => void;
    backupCrypto?: Crypto; keyRange?: typeof IDBKeyRange;
    compression?: { CompressionStream?: typeof CompressionStream; DecompressionStream?: typeof DecompressionStream };
    locks?: LockManager | null; channel?: BroadcastChannel | null;
    saveBackup?(file: Blob, prefix: string, compressionFallback: boolean): Promise<void>;
    translate?(value: string): string;
    onEvent?(type: string, detail?: unknown): void; onError?(error: unknown): void;
    /** Test-only failure injection; never mutate the supplied transaction. */
    fault?(point: string, detail?: unknown): void;
}
export function createCoreServices(capabilities: CoreCapabilities): Promise<CoreServices>;
/** Frozen contract v1 for D: components never receive repository transactions. */
export type ApplicationServices = Omit<CoreServices, 'repository'>;
