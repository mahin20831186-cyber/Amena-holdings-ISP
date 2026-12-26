import { describe, expect, it } from 'vitest';
import {
  DRIVE_FOLDER_MIME,
  GOOGLE_DOC_MIME,
  GOOGLE_DRIVE_SCOPES,
  GOOGLE_SHEET_MIME,
  buildDriveQuery,
  classifyDriveMime,
  computeStoragePercent,
  escapeDriveQueryString,
  formatBytes,
  formatDriveApiError,
  isEditableTextMime,
  isGoogleWorkspaceExportable,
  sanitizeDriveFileName,
  sortDriveFiles,
} from './google-drive.types';

describe('google-drive.types helpers', () => {
  it('includes all requested Drive scopes without duplicates', () => {
    expect(GOOGLE_DRIVE_SCOPES.length).toBe(13);
    expect(new Set(GOOGLE_DRIVE_SCOPES).size).toBe(GOOGLE_DRIVE_SCOPES.length);
    expect(GOOGLE_DRIVE_SCOPES).toContain('https://www.googleapis.com/auth/drive');
    expect(GOOGLE_DRIVE_SCOPES).toContain('https://www.googleapis.com/auth/drive.appdata');
    expect(GOOGLE_DRIVE_SCOPES).toContain('https://www.googleapis.com/auth/drive.activity.readonly');
  });

  it('builds proper queries for each Drive section', () => {
    expect(buildDriveQuery({ section: 'my-drive', folderId: 'root' })).toBe(
      "trashed = false and 'root' in parents",
    );
    expect(
      buildDriveQuery({ section: 'my-drive', folderId: 'abc123', filterType: 'folder' }),
    ).toBe(`trashed = false and 'abc123' in parents and mimeType = '${DRIVE_FOLDER_MIME}'`);
    expect(buildDriveQuery({ section: 'starred' })).toBe('trashed = false and starred = true');
    expect(buildDriveQuery({ section: 'shared' })).toBe('trashed = false and sharedWithMe = true');
    expect(buildDriveQuery({ section: 'trash' })).toBe('trashed = true');
    expect(buildDriveQuery({ section: 'my-drive', search: "olt's backup" })).toBe(
      "trashed = false and name contains 'olt\\'s backup'",
    );
  });

  it('escapes backslashes and single quotes', () => {
    expect(escapeDriveQueryString("a\\b'c")).toBe("a\\\\b\\'c");
  });

  it('formats byte sizes cleanly and handles missing values', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes('0')).toBe('0 B');
    expect(formatBytes('512')).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024 * 2.5)).toBe('2.5 MB');
    expect(formatBytes(1024 * 1024 * 1024 * 12)).toBe('12.0 GB');
  });

  it('classifies MIME types and export/edit capabilities accurately', () => {
    expect(classifyDriveMime(DRIVE_FOLDER_MIME).tone).toBe('folder');
    expect(classifyDriveMime(GOOGLE_DOC_MIME).label).toBe('Google Doc');
    expect(classifyDriveMime(GOOGLE_SHEET_MIME).label).toBe('Google Sheet');
    expect(classifyDriveMime('image/png').tone).toBe('image');
    expect(classifyDriveMime('application/json').label).toBe('JSON');

    expect(isEditableTextMime('application/json')).toBe(true);
    expect(isEditableTextMime('text/csv')).toBe(true);
    expect(isEditableTextMime('image/png')).toBe(false);

    expect(isGoogleWorkspaceExportable(GOOGLE_DOC_MIME)).toEqual({
      exportMime: 'text/plain',
      extension: '.txt',
    });
    expect(isGoogleWorkspaceExportable(GOOGLE_SHEET_MIME)).toEqual({
      exportMime: 'text/csv',
      extension: '.csv',
    });
    expect(isGoogleWorkspaceExportable('application/pdf')).toBeNull();
  });

  it('keeps folders first and sorts by name, size, and modifiedTime', () => {
    const items = [
      { id: '1', name: 'zeta.txt', mimeType: 'text/plain', size: '500', modifiedTime: '2026-01-01T00:00:00Z' },
      { id: '2', name: 'Backups', mimeType: DRIVE_FOLDER_MIME, modifiedTime: '2026-01-03T00:00:00Z' },
      { id: '3', name: 'alpha.json', mimeType: 'application/json', size: '1200', modifiedTime: '2026-01-02T00:00:00Z' },
    ];
    expect(sortDriveFiles(items, 'name', 'asc').map((i) => i.id)).toEqual(['2', '3', '1']);
    expect(sortDriveFiles(items, 'size', 'desc').map((i) => i.id)).toEqual(['2', '3', '1']);
    expect(sortDriveFiles(items, 'modifiedTime', 'desc').map((i) => i.id)).toEqual(['2', '3', '1']);
  });

  it('handles storage percent, filename sanitization, and error formatting edge cases', () => {
    expect(computeStoragePercent({ limit: '1000', usage: '250' })).toBe(25);
    expect(computeStoragePercent({ limit: '100', usage: '500' })).toBe(100);
    expect(computeStoragePercent(null)).toBe(0);

    expect(sanitizeDriveFileName(' olt/backup:2026?.json ')).toBe('olt_backup_2026_.json');
    expect(sanitizeDriveFileName('   ')).toBe('untitled.txt');

    expect(formatDriveApiError(401)).toMatch(/expired/i);
    expect(formatDriveApiError(404)).toMatch(/not found/i);
    expect(formatDriveApiError(429)).toMatch(/rate limit/i);
    expect(formatDriveApiError(500, 'Upstream failure')).toBe('Upstream failure');
  });
});
