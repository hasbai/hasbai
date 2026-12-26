export const MAX_SYNC_BYTES = 96 * 1024 * 1024;
export type CloudVersion = { etag: string; uploaded: string };
export type Backup = { id: string; uploaded: string; title: string; size: number };
export type BackupPage = { items: Backup[]; cursor?: string };
