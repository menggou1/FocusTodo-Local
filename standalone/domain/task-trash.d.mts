import type { Entity } from '../services/core.mjs';
export const trashProjectId: 'id-task-trash';
export const trashProjectType: 7006;
export function trashDestination(project: Entity | undefined): project is Entity;
export function permanentTaskFence(row: unknown): boolean;
export function validTrashMarker(marker: unknown): marker is { version: 1 | 3; id: string; deletedAt: number; children: string[] } | { version: 4; id: string; deletedAt: number; children: string[]; records: string[] };
