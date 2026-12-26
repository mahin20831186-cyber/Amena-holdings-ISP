import { Injectable, inject } from '@angular/core';
import { AuthenticationService } from './authentication.service';
import {
  DRIVE_FOLDER_MIME,
  DriveActivityEntry,
  DriveFileItem,
  DriveFilterType,
  DriveSection,
  DriveStorageQuota,
  buildDriveQuery,
  formatDriveApiError,
  isGoogleWorkspaceExportable,
  sanitizeDriveFileName,
} from './google-drive.types';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_ACTIVITY_URL = 'https://driveactivity.googleapis.com/v2/activity:query';
const FILE_FIELDS =
  'id,name,mimeType,size,modifiedTime,createdTime,starred,trashed,shared,parents,webViewLink,iconLink,owners(displayName,emailAddress),description';

export class DriveUnauthorizedError extends Error {
  constructor(message = 'Your Google Drive session has expired. Please sign in again.') {
    super(message);
    this.name = 'DriveUnauthorizedError';
  }
}

export interface DriveListResult {
  files: DriveFileItem[];
  nextPageToken?: string;
}

export interface DriveAboutResult {
  user?: {
    displayName?: string;
    emailAddress?: string;
    photoLink?: string;
  };
  storageQuota?: DriveStorageQuota;
}

@Injectable({
  providedIn: 'root',
})
export class GoogleDriveService {
  private readonly auth = inject(AuthenticationService);

  private requireToken(): string {
    const token = this.auth.getAccessToken();
    if (!token) {
      throw new DriveUnauthorizedError(
        'Connect your Google account to grant access to Google Drive.',
      );
    }
    return token;
  }

  private async request(
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const token = this.requireToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);

    const response = await fetch(url, {
      ...init,
      headers,
    });

    if (!response.ok) {
      let bodyMsg = '';
      try {
        const errJson = (await response.json()) as {
          error?: { message?: string };
        };
        bodyMsg = errJson?.error?.message ?? '';
      } catch {
        // Ignore non-JSON error body
      }
      if (response.status === 401) {
        this.auth.clearAccessToken();
        throw new DriveUnauthorizedError(formatDriveApiError(401, bodyMsg));
      }
      throw new Error(formatDriveApiError(response.status, bodyMsg));
    }

    return response;
  }

  async getAbout(): Promise<DriveAboutResult> {
    const res = await this.request(
      `${DRIVE_API_BASE}/about?fields=user(displayName,emailAddress,photoLink),storageQuota`,
    );
    return (await res.json()) as DriveAboutResult;
  }

  async listFiles(options: {
    section: DriveSection;
    folderId?: string;
    search?: string;
    filterType?: DriveFilterType;
    pageSize?: number;
    pageToken?: string;
  }): Promise<DriveListResult> {
    const params = new URLSearchParams({
      pageSize: String(options.pageSize ?? 50),
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      orderBy: 'folder,modifiedTime desc',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });

    if (options.section === 'backups') {
      params.set('spaces', 'appDataFolder');
      const search = (options.search ?? '').trim();
      params.set(
        'q',
        search
          ? `trashed = false and name contains '${search.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
          : 'trashed = false',
      );
    } else {
      params.set('spaces', 'drive');
      params.set(
        'q',
        buildDriveQuery({
          section: options.section,
          folderId: options.folderId,
          search: options.search,
          filterType: options.filterType,
        }),
      );
    }

    if (options.pageToken) {
      params.set('pageToken', options.pageToken);
    }

    const res = await this.request(`${DRIVE_API_BASE}/files?${params.toString()}`);
    const data = (await res.json()) as {
      files?: DriveFileItem[];
      nextPageToken?: string;
    };
    return {
      files: Array.isArray(data.files) ? data.files : [],
      nextPageToken: data.nextPageToken,
    };
  }

  async createFolder(name: string, parentId = 'root'): Promise<DriveFileItem> {
    const safeName = sanitizeDriveFileName(name, 'New Folder');
    const body = {
      name: safeName,
      mimeType: DRIVE_FOLDER_MIME,
      parents: [parentId && parentId !== 'root' ? parentId : 'root'],
    };
    const res = await this.request(
      `${DRIVE_API_BASE}/files?fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    return (await res.json()) as DriveFileItem;
  }

  async uploadFile(file: File, parentId = 'root'): Promise<DriveFileItem> {
    const metadata = {
      name: sanitizeDriveFileName(file.name, 'upload.bin'),
      parents: [parentId && parentId !== 'root' ? parentId : 'root'],
    };
    const form = new FormData();
    form.append(
      'metadata',
      new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
    );
    form.append('file', file);

    const res = await this.request(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'POST',
        body: form,
      },
    );
    return (await res.json()) as DriveFileItem;
  }

  async createTextFile(
    name: string,
    content: string,
    mimeType = 'application/json',
    parentId?: string,
    inAppData = false,
    description?: string,
  ): Promise<DriveFileItem> {
    const safeName = sanitizeDriveFileName(name, 'olt-backup.json');
    const metadata: Record<string, unknown> = {
      name: safeName,
      mimeType,
      parents: inAppData
        ? ['appDataFolder']
        : [parentId && parentId !== 'root' ? parentId : 'root'],
    };
    if (description) {
      metadata['description'] = description.slice(0, 500);
    }

    const form = new FormData();
    form.append(
      'metadata',
      new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
    );
    form.append('file', new Blob([content], { type: mimeType }));

    const res = await this.request(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'POST',
        body: form,
      },
    );
    return (await res.json()) as DriveFileItem;
  }

  async getFileTextContent(file: DriveFileItem): Promise<string> {
    const exportInfo = isGoogleWorkspaceExportable(file.mimeType);
    const url = exportInfo
      ? `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(exportInfo.exportMime)}`
      : `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?alt=media`;
    const res = await this.request(url);
    return res.text();
  }

  async updateFileContent(
    fileId: string,
    content: string,
    mimeType = 'text/plain',
  ): Promise<DriveFileItem> {
    const res = await this.request(
      `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': mimeType },
        body: content,
      },
    );
    return (await res.json()) as DriveFileItem;
  }

  async downloadFile(file: DriveFileItem): Promise<{ blob: Blob; filename: string }> {
    const exportInfo = isGoogleWorkspaceExportable(file.mimeType);
    const url = exportInfo
      ? `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(exportInfo.exportMime)}`
      : `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?alt=media`;
    const res = await this.request(url);
    const blob = await res.blob();
    const filename = exportInfo
      ? `${file.name}${file.name.endsWith(exportInfo.extension) ? '' : exportInfo.extension}`
      : file.name;
    return { blob, filename };
  }

  async renameFile(fileId: string, name: string): Promise<DriveFileItem> {
    const safeName = sanitizeDriveFileName(name, 'untitled');
    const res = await this.request(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: safeName }),
      },
    );
    return (await res.json()) as DriveFileItem;
  }

  async setTrashed(fileId: string, trashed: boolean): Promise<DriveFileItem> {
    const res = await this.request(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed }),
      },
    );
    return (await res.json()) as DriveFileItem;
  }

  async setStarred(fileId: string, starred: boolean): Promise<DriveFileItem> {
    const res = await this.request(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ starred }),
      },
    );
    return (await res.json()) as DriveFileItem;
  }

  async deleteFilePermanently(fileId: string): Promise<void> {
    await this.request(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
    });
  }

  async listRecentActivity(pageSize = 20): Promise<DriveActivityEntry[]> {
    try {
      const res = await this.request(DRIVE_ACTIVITY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pageSize }),
      });
      const json = (await res.json()) as {
        activities?: {
          timestamp?: string;
          timeRange?: { endTime?: string; startTime?: string };
          primaryActionDetail?: Record<string, unknown>;
          targets?: { driveItem?: { title?: string; name?: string } }[];
          actors?: { user?: { knownUser?: { personName?: string; isCurrentUser?: boolean } } }[];
        }[];
      };
      const rows = Array.isArray(json.activities) ? json.activities : [];
      return rows.map((act, idx) => {
        const detailKey = Object.keys(act.primaryActionDetail ?? {})[0] ?? 'edit';
        const actionMap: Record<string, string> = {
          create: 'Created',
          edit: 'Edited',
          move: 'Moved',
          rename: 'Renamed',
          delete: 'Deleted',
          restore: 'Restored',
          permissionChange: 'Updated sharing',
          comment: 'Commented',
        };
        const target = act.targets?.[0]?.driveItem;
        const actor = act.actors?.[0]?.user?.knownUser;
        return {
          id: `act-${idx}-${act.timestamp ?? act.timeRange?.endTime ?? ''}`,
          timestamp: act.timestamp ?? act.timeRange?.endTime ?? act.timeRange?.startTime ?? '',
          actionLabel: actionMap[detailKey] ?? detailKey,
          targetName: target?.title || target?.name || 'Untitled item',
          actorLabel: actor?.isCurrentUser ? 'You' : actor?.personName || 'Drive User',
        };
      });
    } catch (err) {
      if (err instanceof DriveUnauthorizedError) {
        throw err;
      }
      // Fallback: derive activity list from recently modified Drive files
      const list = await this.listFiles({
        section: 'my-drive',
        pageSize,
      });
      return list.files.map((f) => ({
        id: `file-${f.id}`,
        timestamp: f.modifiedTime ?? f.createdTime ?? '',
        actionLabel: 'Modified',
        targetName: f.name,
        actorLabel: f.owners?.[0]?.displayName || f.owners?.[0]?.emailAddress || 'You',
      }));
    }
  }
}
