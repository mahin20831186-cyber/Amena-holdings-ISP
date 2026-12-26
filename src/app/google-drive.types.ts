export const GOOGLE_DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.activity',
  'https://www.googleapis.com/auth/drive.activity.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.apps.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/drive.meet.readonly',
  'https://www.googleapis.com/auth/drive.metadata',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/drive.photos.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.scripts',
] as const;

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';
export const GOOGLE_SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
export const GOOGLE_SLIDE_MIME = 'application/vnd.google-apps.presentation';

export type DriveSection =
  | 'my-drive'
  | 'starred'
  | 'shared'
  | 'backups'
  | 'activity'
  | 'trash';

export type DriveFilterType =
  | 'all'
  | 'folder'
  | 'document'
  | 'spreadsheet'
  | 'data'
  | 'image';

export type DriveSortKey = 'name' | 'modifiedTime' | 'size';

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  createdTime?: string;
  starred?: boolean;
  trashed?: boolean;
  shared?: boolean;
  parents?: string[];
  webViewLink?: string;
  iconLink?: string;
  owners?: { displayName?: string; emailAddress?: string }[];
  description?: string;
}

export interface DriveStorageQuota {
  limit?: string;
  usage?: string;
  usageInDrive?: string;
  usageInDriveTrash?: string;
}

export interface DriveBreadcrumb {
  id: string;
  name: string;
}

export interface DriveActivityEntry {
  id: string;
  timestamp: string;
  actionLabel: string;
  targetName: string;
  actorLabel: string;
}

export interface DriveQueryOptions {
  section: DriveSection;
  folderId?: string;
  search?: string;
  filterType?: DriveFilterType;
}

export function isFolderMime(mimeType: string): boolean {
  return mimeType === DRIVE_FOLDER_MIME;
}

export function escapeDriveQueryString(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function buildDriveQuery(options: DriveQueryOptions): string {
  const parts: string[] = [];
  const search = (options.search ?? '').trim();

  if (options.section === 'trash') {
    parts.push('trashed = true');
  } else {
    parts.push('trashed = false');
  }

  if (options.section === 'starred') {
    parts.push('starred = true');
  } else if (options.section === 'shared') {
    parts.push('sharedWithMe = true');
  } else if (options.section === 'my-drive' && !search) {
    const parent = options.folderId && options.folderId !== 'root' ? options.folderId : 'root';
    parts.push(`'${escapeDriveQueryString(parent)}' in parents`);
  }

  if (search) {
    parts.push(`name contains '${escapeDriveQueryString(search)}'`);
  }

  switch (options.filterType) {
    case 'folder':
      parts.push(`mimeType = '${DRIVE_FOLDER_MIME}'`);
      break;
    case 'document':
      parts.push(
        `(mimeType = '${GOOGLE_DOC_MIME}' or mimeType = 'application/pdf' or mimeType = 'text/plain' or mimeType = 'text/markdown')`,
      );
      break;
    case 'spreadsheet':
      parts.push(
        `(mimeType = '${GOOGLE_SHEET_MIME}' or mimeType = 'text/csv' or mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')`,
      );
      break;
    case 'data':
      parts.push(
        `(mimeType = 'application/json' or mimeType = 'text/csv' or mimeType = 'text/plain' or mimeType = 'application/xml')`,
      );
      break;
    case 'image':
      parts.push(`mimeType contains 'image/'`);
      break;
    default:
      break;
  }

  return parts.join(' and ');
}

export function formatBytes(raw?: string | number | null): string {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) {
    return '—';
  }
  if (n === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const decimals = idx === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function classifyDriveMime(mimeType: string): {
  label: string;
  icon: string;
  tone: 'folder' | 'doc' | 'sheet' | 'slide' | 'data' | 'image' | 'file';
} {
  switch (mimeType) {
    case DRIVE_FOLDER_MIME:
      return { label: 'Folder', icon: 'folder', tone: 'folder' };
    case GOOGLE_DOC_MIME:
      return { label: 'Google Doc', icon: 'description', tone: 'doc' };
    case GOOGLE_SHEET_MIME:
      return { label: 'Google Sheet', icon: 'table_chart', tone: 'sheet' };
    case GOOGLE_SLIDE_MIME:
      return { label: 'Google Slides', icon: 'slideshow', tone: 'slide' };
    case 'application/pdf':
      return { label: 'PDF', icon: 'picture_as_pdf', tone: 'doc' };
    case 'application/json':
      return { label: 'JSON', icon: 'data_object', tone: 'data' };
    case 'text/csv':
      return { label: 'CSV', icon: 'grid_on', tone: 'sheet' };
    case 'text/plain':
    case 'text/markdown':
      return { label: 'Text', icon: 'article', tone: 'doc' };
    default:
      if (mimeType.startsWith('image/')) {
        return { label: 'Image', icon: 'image', tone: 'image' };
      }
      if (mimeType.startsWith('video/')) {
        return { label: 'Video', icon: 'movie', tone: 'file' };
      }
      if (mimeType.startsWith('audio/')) {
        return { label: 'Audio', icon: 'audio_file', tone: 'file' };
      }
      if (mimeType.includes('zip') || mimeType.includes('tar') || mimeType.includes('gzip')) {
        return { label: 'Archive', icon: 'folder_zip', tone: 'file' };
      }
      return { label: 'File', icon: 'insert_drive_file', tone: 'file' };
  }
}

export function isEditableTextMime(mimeType: string): boolean {
  return (
    mimeType === 'text/plain' ||
    mimeType === 'text/csv' ||
    mimeType === 'text/markdown' ||
    mimeType === 'application/json' ||
    mimeType === 'application/xml' ||
    mimeType === 'text/xml'
  );
}

export function isGoogleWorkspaceExportable(mimeType: string): {
  exportMime: string;
  extension: string;
} | null {
  switch (mimeType) {
    case GOOGLE_DOC_MIME:
      return { exportMime: 'text/plain', extension: '.txt' };
    case GOOGLE_SHEET_MIME:
      return { exportMime: 'text/csv', extension: '.csv' };
    case GOOGLE_SLIDE_MIME:
      return { exportMime: 'text/plain', extension: '.txt' };
    default:
      return null;
  }
}

export function sortDriveFiles(
  files: readonly DriveFileItem[],
  sortBy: DriveSortKey,
  direction: 'asc' | 'desc' = 'asc',
): DriveFileItem[] {
  const dir = direction === 'asc' ? 1 : -1;
  return [...files].sort((a, b) => {
    const aFolder = isFolderMime(a.mimeType) ? 0 : 1;
    const bFolder = isFolderMime(b.mimeType) ? 0 : 1;
    if (aFolder !== bFolder) return aFolder - bFolder;

    if (sortBy === 'size') {
      const sa = Number(a.size ?? 0);
      const sb = Number(b.size ?? 0);
      return (sa - sb) * dir;
    }
    if (sortBy === 'modifiedTime') {
      const ta = a.modifiedTime ? Date.parse(a.modifiedTime) : 0;
      const tb = b.modifiedTime ? Date.parse(b.modifiedTime) : 0;
      return (ta - tb) * dir;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * dir;
  });
}

export function computeStoragePercent(quota: DriveStorageQuota | null | undefined): number {
  if (!quota?.limit || !quota?.usage) return 0;
  const limit = Number(quota.limit);
  const usage = Number(quota.usage);
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(usage) || usage < 0) {
    return 0;
  }
  return Math.min(100, Math.round((usage / limit) * 1000) / 10);
}

export function sanitizeDriveFileName(raw: string, fallback = 'untitled.txt'): string {
  const cleaned = raw.trim().replace(/[/\\:*?"<>|]/g, '_').slice(0, 180);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function formatDriveApiError(status: number, bodyMessage?: string): string {
  if (status === 401) {
    return 'Your Google Drive session has expired. Please sign in with Google again.';
  }
  if (status === 403) {
    return bodyMessage?.trim() || 'Access to this Google Drive resource was denied. Check your permissions and try again.';
  }
  if (status === 404) {
    return 'The requested file or folder was not found in Google Drive.';
  }
  if (status === 429) {
    return 'Google Drive rate limit reached. Please wait a moment and retry.';
  }
  return bodyMessage?.trim() || `Google Drive request failed (HTTP ${status}).`;
}
