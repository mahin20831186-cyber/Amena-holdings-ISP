import {
  ChangeDetectionStrategy,
  Component,
  PLATFORM_ID,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { AuthenticationService } from '../authentication.service';
import { OltDataService } from '../olt-data.service';
import {
  DriveAboutResult,
  DriveUnauthorizedError,
  GoogleDriveService,
} from '../google-drive.service';
import {
  DriveActivityEntry,
  DriveBreadcrumb,
  DriveFileItem,
  DriveFilterType,
  DriveSection,
  DriveSortKey,
  classifyDriveMime,
  computeStoragePercent,
  formatBytes,
  isEditableTextMime,
  isFolderMime,
  isGoogleWorkspaceExportable,
  sanitizeDriveFileName,
  sortDriveFiles,
} from '../google-drive.types';

interface PendingConfirmAction {
  title: string;
  message: string;
  details?: string[];
  confirmLabel: string;
  tone: 'danger' | 'primary';
  run: () => Promise<void>;
}

const DRIVE_SECTIONS: readonly {
  id: DriveSection;
  label: string;
  icon: string;
  description: string;
}[] = [
  { id: 'my-drive', label: 'My Drive', icon: 'hard_drive', description: 'Browse folders and files' },
  { id: 'starred', label: 'Starred', icon: 'star', description: 'Pinned important files' },
  { id: 'shared', label: 'Shared with me', icon: 'group', description: 'Collaborator files' },
  { id: 'backups', label: 'OLT Backups', icon: 'cloud_sync', description: 'Private app data snapshots' },
  { id: 'activity', label: 'Activity', icon: 'history', description: 'Recent Drive changes' },
  { id: 'trash', label: 'Trash', icon: 'delete', description: 'Trashed items' },
];

const DRIVE_FILTERS: readonly { id: DriveFilterType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'folder', label: 'Folders' },
  { id: 'document', label: 'Docs' },
  { id: 'spreadsheet', label: 'Sheets' },
  { id: 'data', label: 'Data' },
  { id: 'image', label: 'Images' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-google-drive',
  imports: [MatIconModule, RouterLink],
  styles: [
    `
      .gsi-material-button {
        background-color: #ffffff;
        border: 1px solid #747775;
        border-radius: 20px;
        color: #1f1f1f;
        cursor: pointer;
        font-family: 'Roboto', system-ui, -apple-system, sans-serif;
        font-size: 14px;
        font-weight: 500;
        height: 42px;
        letter-spacing: 0.25px;
        outline: none;
        padding: 0 18px;
        position: relative;
        transition: background-color 0.2s, box-shadow 0.2s, border-color 0.2s;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
      }
      .gsi-material-button:hover:not(:disabled) {
        background-color: #f8fafd;
        box-shadow: 0 1px 3px rgba(60, 64, 67, 0.25), 0 1px 2px rgba(60, 64, 67, 0.15);
      }
      .gsi-material-button:focus-visible {
        box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.35);
      }
      .gsi-material-button:disabled {
        cursor: not-allowed;
        opacity: 0.6;
      }
      .gsi-material-button-icon {
        height: 18px;
        width: 18px;
        flex-shrink: 0;
      }
    `,
  ],
  template: `
    <div class="min-h-dvh bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header class="sticky top-0 z-20 border-b border-black/5 bg-white/95 backdrop-blur dark:border-white/10 dark:bg-zinc-900/95">
        <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div class="flex items-center gap-3">
            <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-600 text-white shadow-sm">
              <mat-icon>cloud</mat-icon>
            </div>
            <div>
              <h1 class="text-lg font-bold tracking-tight">Google Drive Workspace</h1>
              <p class="text-xs text-slate-500 dark:text-zinc-400">
                Manage files, folders, recent activity, and private OLT inventory backups
              </p>
            </div>
          </div>

          <nav class="flex flex-wrap items-center gap-2" aria-label="Workspace navigation">
            <a
              routerLink="/"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="text-base">hub</mat-icon>
              <span>OLT Hub</span>
            </a>
            <a
              routerLink="/dashboard"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="text-base">dashboard</mat-icon>
              <span>Dashboard</span>
            </a>
            <a
              routerLink="/docs"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">description</mat-icon>
              <span>Docs</span>
            </a>
            <a
              routerLink="/gmail"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">mail</mat-icon>
              <span>Gmail</span>
            </a>
            <a
              routerLink="/analytics"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="text-base">analytics</mat-icon>
              <span>Analytics</span>
            </a>

            @if (auth.isAuthenticated()) {
              <button
                type="button"
                (click)="signOut()"
                [disabled]="auth.loading()"
                class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700 transition hover:bg-rose-100 disabled:opacity-60 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200 dark:hover:bg-rose-950/70"
              >
                <mat-icon class="text-base">logout</mat-icon>
                <span>Sign out</span>
              </button>
            }
          </nav>
        </div>
      </header>

      <main class="mx-auto max-w-7xl px-4 py-6 pb-16 sm:px-6">
        @if (!auth.authReady()) {
          <section class="mx-auto mt-10 max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div class="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-sky-200 border-t-sky-600"></div>
            <h2 class="text-base font-semibold">Checking Google session…</h2>
            <p class="mt-1 text-sm text-slate-500 dark:text-zinc-400">
              Verifying your authentication status before connecting to Google Drive.
            </p>
          </section>
        } @else if (needsAuth()) {
          <section class="mx-auto mt-6 grid max-w-4xl gap-6 md:grid-cols-[1.2fr_1fr]">
            <div class="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <div class="mb-4 inline-flex items-center gap-2 rounded-lg bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                <mat-icon class="text-sm">verified_user</mat-icon>
                <span>Secure OAuth 2.0 Connection</span>
              </div>
              <h2 class="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Connect Google Drive
              </h2>
              <p class="mt-2 text-sm leading-relaxed text-slate-600 dark:text-zinc-300">
                Sign in with your Google account to browse your live Drive files, upload and organize folders, review recent activity, and store private OLT inventory snapshots in Google Drive App Data.
              </p>

              @if (authNotice() || auth.error()) {
                <div
                  role="alert"
                  class="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <mat-icon class="mt-0.5 text-base shrink-0">info</mat-icon>
                  <span>{{ authNotice() || auth.error() }}</span>
                </div>
              } @else if (auth.isAuthenticated()) {
                <div
                  class="mt-4 flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-sm text-sky-900 dark:border-sky-800/60 dark:bg-sky-950/40 dark:text-sky-200"
                >
                  <mat-icon class="mt-0.5 text-base shrink-0">key</mat-icon>
                  <span>
                    Signed in as <strong>{{ auth.email() || auth.displayName() }}</strong>. Re-confirm with Google to grant a fresh in-memory Drive access token for this tab.
                  </span>
                </div>
              }

              <div class="mt-6 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  class="gsi-material-button"
                  [disabled]="auth.loading()"
                  (click)="connectGoogle()"
                >
                  <svg
                    class="gsi-material-button-icon"
                    viewBox="0 0 48 48"
                    aria-hidden="true"
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                  </svg>
                  <span>{{ auth.loading() ? 'Connecting…' : 'Sign in with Google' }}</span>
                </button>
              </div>

              <p class="mt-4 text-xs text-slate-500 dark:text-zinc-400">
                Access tokens are kept strictly in memory for the current session and cleared immediately when you sign out or reload the tab.
              </p>
            </div>

            <aside class="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <h3 class="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                What you can do here
              </h3>
              <ul class="space-y-3 text-sm text-slate-600 dark:text-zinc-300">
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-sky-600">folder_open</mat-icon>
                  <span>Browse My Drive, Starred, Shared with me, and Trash directly from Google Drive API v3.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-emerald-600">upload_file</mat-icon>
                  <span>Upload files, create folders or text/JSON/CSV documents, preview, edit, rename, and download.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-indigo-600">cloud_sync</mat-icon>
                  <span>Save and manage private OLT &amp; ONU inventory backups in Google Drive App Data.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-amber-600">shield</mat-icon>
                  <span>Every rename, overwrite, backup, trash, restore, or permanent delete asks for confirmation first.</span>
                </li>
              </ul>
            </aside>
          </section>
        } @else {
          <!-- Authenticated Workspace -->
          @if (statusMessage()) {
            <div
              role="status"
              class="mb-4 flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              <div class="flex items-center gap-2">
                <mat-icon class="text-base">check_circle</mat-icon>
                <span>{{ statusMessage() }}</span>
              </div>
              <button
                type="button"
                (click)="statusMessage.set(null)"
                aria-label="Dismiss notification"
                class="rounded-lg p-1 text-emerald-700 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
              >
                <mat-icon class="text-base">close</mat-icon>
              </button>
            </div>
          }

          @if (errorMessage()) {
            <div
              role="alert"
              class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200"
            >
              <div class="flex items-center gap-2">
                <mat-icon class="text-base">error_outline</mat-icon>
                <span>{{ errorMessage() }}</span>
              </div>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  (click)="reloadCurrentView()"
                  class="rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-700 dark:bg-zinc-900 dark:text-rose-200"
                >
                  Retry
                </button>
                <button
                  type="button"
                  (click)="errorMessage.set(null)"
                  aria-label="Dismiss error"
                  class="rounded-lg p-1 text-rose-700 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-900/50"
                >
                  <mat-icon class="text-base">close</mat-icon>
                </button>
              </div>
            </div>
          }

          <div class="grid gap-6 lg:grid-cols-[240px_1fr]">
            <!-- Sidebar -->
            <aside class="space-y-4">
              <div class="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <div class="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  Drive Views
                </div>
                <nav class="space-y-1" aria-label="Google Drive sections">
                  @for (sec of sections; track sec.id) {
                    <button
                      type="button"
                      (click)="selectSection(sec.id)"
                      [attr.aria-current]="activeSection() === sec.id ? 'page' : null"
                      class="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition"
                      [class.bg-sky-50]="activeSection() === sec.id"
                      [class.text-sky-700]="activeSection() === sec.id"
                      [class.dark:bg-sky-950/60]="activeSection() === sec.id"
                      [class.dark:text-sky-300]="activeSection() === sec.id"
                      [class.text-slate-700]="activeSection() !== sec.id"
                      [class.hover:bg-slate-100]="activeSection() !== sec.id"
                      [class.dark:text-zinc-300]="activeSection() !== sec.id"
                      [class.dark:hover:bg-zinc-800]="activeSection() !== sec.id"
                    >
                      <mat-icon class="text-lg">{{ sec.icon }}</mat-icon>
                      <span class="truncate">{{ sec.label }}</span>
                    </button>
                  }
                </nav>
              </div>

              <div class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <div class="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-zinc-300">
                  <span>Drive Storage</span>
                  <span>{{ storagePercent() }}%</span>
                </div>
                <div class="mt-2 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800">
                  <div
                    class="h-full rounded-full bg-sky-600 transition-all"
                    [style.width.%]="storagePercent()"
                  ></div>
                </div>
                <p class="mt-2 text-xs text-slate-500 dark:text-zinc-400">
                  @if (about()?.storageQuota?.limit) {
                    {{ formatSize(about()?.storageQuota?.usage) }} used of {{ formatSize(about()?.storageQuota?.limit) }}
                  } @else if (about()?.storageQuota?.usage) {
                    {{ formatSize(about()?.storageQuota?.usage) }} used
                  } @else {
                    Quota unavailable
                  }
                </p>
                @if (about()?.user?.emailAddress || auth.email()) {
                  <p class="mt-3 truncate border-t border-slate-100 pt-2.5 text-xs text-slate-500 dark:border-zinc-800 dark:text-zinc-400" [title]="about()?.user?.emailAddress || auth.email() || ''">
                    {{ about()?.user?.displayName || auth.displayName() }}
                  </p>
                }
              </div>
            </aside>

            <!-- Main Content -->
            <section class="min-w-0 space-y-4">
              <!-- Toolbar -->
              <div class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="min-w-0">
                    @if (activeSection() === 'my-drive') {
                      <nav class="flex flex-wrap items-center gap-1 text-sm" aria-label="Folder breadcrumbs">
                        @for (crumb of breadcrumbs(); track crumb.id; let isLast = $last) {
                          @if (!isLast) {
                            <button
                              type="button"
                              (click)="navigateBreadcrumb($index)"
                              class="rounded-md px-1.5 py-0.5 font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/50"
                            >
                              {{ crumb.name }}
                            </button>
                            <mat-icon class="text-sm text-slate-400">chevron_right</mat-icon>
                          } @else {
                            <span class="px-1.5 py-0.5 font-semibold text-slate-900 dark:text-white">
                              {{ crumb.name }}
                            </span>
                          }
                        }
                      </nav>
                    } @else {
                      <h2 class="text-base font-semibold text-slate-900 dark:text-white">
                        {{ currentSectionMeta().label }}
                      </h2>
                      <p class="text-xs text-slate-500 dark:text-zinc-400">
                        {{ currentSectionMeta().description }}
                      </p>
                    }
                  </div>

                  <div class="flex flex-wrap items-center gap-2">
                    <input
                      #filePicker
                      type="file"
                      class="sr-only"
                      (change)="onFileSelected($event)"
                      aria-label="Choose file to upload to Google Drive"
                    />

                    @if (activeSection() !== 'trash' && activeSection() !== 'activity' && activeSection() !== 'backups') {
                      <button
                        type="button"
                        (click)="filePicker.click()"
                        [disabled]="busy()"
                        class="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-700 disabled:opacity-60"
                      >
                        <mat-icon class="text-base">upload_file</mat-icon>
                        <span>Upload</span>
                      </button>
                      <button
                        type="button"
                        (click)="openNewFolderModal()"
                        [disabled]="busy()"
                        class="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                      >
                        <mat-icon class="text-base">create_new_folder</mat-icon>
                        <span>New Folder</span>
                      </button>
                      <button
                        type="button"
                        (click)="openNewFileModal()"
                        [disabled]="busy()"
                        class="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                      >
                        <mat-icon class="text-base">note_add</mat-icon>
                        <span>New File</span>
                      </button>
                    }

                    <button
                      type="button"
                      (click)="requestOltBackup()"
                      [disabled]="busy()"
                      class="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200 dark:hover:bg-emerald-950/70"
                    >
                      <mat-icon class="text-base">backup</mat-icon>
                      <span>Backup OLT Data</span>
                    </button>

                    <button
                      type="button"
                      (click)="reloadCurrentView()"
                      [disabled]="loading()"
                      aria-label="Refresh Drive view"
                      class="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2 text-slate-600 transition hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                    >
                      <mat-icon class="text-base">refresh</mat-icon>
                    </button>
                  </div>
                </div>

                @if (activeSection() !== 'activity') {
                  <div class="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3 dark:border-zinc-800">
                    <form (submit)="applySearch($event)" class="relative min-w-[220px] flex-1">
                      <mat-icon class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base text-slate-400">search</mat-icon>
                      <input
                        type="search"
                        [value]="searchInput()"
                        (input)="searchInput.set($any($event.target).value)"
                        placeholder="Search files in Drive…"
                        aria-label="Search files in Google Drive"
                        class="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:bg-zinc-900"
                      />
                    </form>

                    @if (activeSection() !== 'backups') {
                      <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by file type">
                        @for (flt of filters; track flt.id) {
                          <button
                            type="button"
                            (click)="setFilter(flt.id)"
                            class="rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                            [class.bg-slate-900]="filterType() === flt.id"
                            [class.text-white]="filterType() === flt.id"
                            [class.dark:bg-sky-600]="filterType() === flt.id"
                            [class.bg-slate-100]="filterType() !== flt.id"
                            [class.text-slate-600]="filterType() !== flt.id"
                            [class.hover:bg-slate-200]="filterType() !== flt.id"
                            [class.dark:bg-zinc-800]="filterType() !== flt.id"
                            [class.dark:text-zinc-300]="filterType() !== flt.id"
                          >
                            {{ flt.label }}
                          </button>
                        }
                      </div>
                    }

                    <div class="flex items-center gap-1.5">
                      <label for="drive-sort-select" class="sr-only">Sort files by</label>
                      <select
                        id="drive-sort-select"
                        [value]="sortBy()"
                        (change)="sortBy.set($any($event.target).value)"
                        class="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                      >
                        <option value="name">Sort: Name</option>
                        <option value="modifiedTime">Sort: Modified</option>
                        <option value="size">Sort: Size</option>
                      </select>
                      <button
                        type="button"
                        (click)="toggleSortDirection()"
                        [attr.aria-label]="sortDir() === 'asc' ? 'Switch to descending order' : 'Switch to ascending order'"
                        class="rounded-xl border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                      >
                        <mat-icon class="text-base">{{ sortDir() === 'asc' ? 'arrow_upward' : 'arrow_downward' }}</mat-icon>
                      </button>
                    </div>
                  </div>
                }

                @if (selectedCount() > 0 && activeSection() !== 'activity') {
                  <div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs dark:border-sky-800/60 dark:bg-sky-950/40">
                    <span class="font-semibold text-sky-900 dark:text-sky-200">
                      {{ selectedCount() }} item{{ selectedCount() === 1 ? '' : 's' }} selected
                    </span>
                    <div class="flex items-center gap-2">
                      <button
                        type="button"
                        (click)="clearSelection()"
                        class="rounded-lg border border-sky-200 bg-white px-2.5 py-1 font-medium text-sky-800 hover:bg-sky-100 dark:border-sky-700 dark:bg-zinc-900 dark:text-sky-200"
                      >
                        Clear
                      </button>
                      @if (activeSection() === 'trash' || activeSection() === 'backups') {
                        <button
                          type="button"
                          (click)="requestBulkPermanentDelete()"
                          class="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
                        >
                          Delete Permanently
                        </button>
                      } @else {
                        <button
                          type="button"
                          (click)="requestBulkTrash()"
                          class="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
                        >
                          Move to Trash
                        </button>
                      }
                    </div>
                  </div>
                }
              </div>

              <!-- Activity View -->
              @if (activeSection() === 'activity') {
                <div class="rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                  @if (loading()) {
                    <div class="space-y-3 p-5">
                      @for (i of [1, 2, 3, 4]; track i) {
                        <div class="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800"></div>
                      }
                    </div>
                  } @else if (activities().length === 0) {
                    <div class="p-10 text-center">
                      <mat-icon class="mx-auto text-4xl text-slate-300 dark:text-zinc-600">history</mat-icon>
                      <h3 class="mt-2 text-sm font-semibold">No recent Drive activity found</h3>
                      <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                        Actions performed on your Google Drive files will appear here.
                      </p>
                    </div>
                  } @else {
                    <ul class="divide-y divide-slate-100 dark:divide-zinc-800">
                      @for (entry of activities(); track entry.id) {
                        <li class="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-sm">
                          <div class="min-w-0">
                            <p class="truncate font-medium text-slate-900 dark:text-zinc-100">
                              <span class="font-semibold text-sky-700 dark:text-sky-400">{{ entry.actionLabel }}</span>
                              · {{ entry.targetName }}
                            </p>
                            <p class="text-xs text-slate-500 dark:text-zinc-400">
                              By {{ entry.actorLabel }}
                            </p>
                          </div>
                          <span class="text-xs text-slate-500 dark:text-zinc-400">
                            {{ formatDate(entry.timestamp) }}
                          </span>
                        </li>
                      }
                    </ul>
                  }
                </div>
              } @else {
                <!-- File List View -->
                <div class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                  @if (loading()) {
                    <div class="space-y-3 p-5">
                      @for (i of [1, 2, 3, 4, 5]; track i) {
                        <div class="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800"></div>
                      }
                    </div>
                  } @else if (displayedFiles().length === 0) {
                    <div class="p-10 text-center">
                      <mat-icon class="mx-auto text-4xl text-slate-300 dark:text-zinc-600">folder_off</mat-icon>
                      <h3 class="mt-2 text-sm font-semibold">
                        {{ activeQuery() ? 'No files match your search' : emptyStateTitle() }}
                      </h3>
                      <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                        {{ emptyStateSubtitle() }}
                      </p>
                    </div>
                  } @else {
                    <div class="overflow-x-auto">
                      <table class="w-full min-w-[680px] text-left text-sm">
                        <thead class="border-b border-slate-100 bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                          <tr>
                            <th class="w-10 px-4 py-3">
                              <input
                                type="checkbox"
                                [checked]="allSelected()"
                                (change)="toggleSelectAll($any($event.target).checked)"
                                aria-label="Select all visible items"
                                class="h-4 w-4 rounded border-slate-300 text-sky-600"
                              />
                            </th>
                            <th class="px-3 py-3">Name</th>
                            <th class="px-3 py-3">Type</th>
                            <th class="px-3 py-3">Modified</th>
                            <th class="px-3 py-3">Size</th>
                            <th class="px-4 py-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100 dark:divide-zinc-800">
                          @for (file of displayedFiles(); track file.id) {
                            <tr class="transition hover:bg-slate-50/80 dark:hover:bg-zinc-800/40">
                              <td class="px-4 py-3">
                                <input
                                  type="checkbox"
                                  [checked]="isSelected(file.id)"
                                  (change)="toggleSelect(file.id, $any($event.target).checked)"
                                  [attr.aria-label]="'Select ' + file.name"
                                  class="h-4 w-4 rounded border-slate-300 text-sky-600"
                                />
                              </td>
                              <td class="px-3 py-3">
                                <div class="flex items-center gap-2.5">
                                  <mat-icon
                                    class="shrink-0 text-xl"
                                    [class.text-amber-500]="mimeMeta(file.mimeType).tone === 'folder'"
                                    [class.text-sky-600]="mimeMeta(file.mimeType).tone === 'doc'"
                                    [class.text-emerald-600]="mimeMeta(file.mimeType).tone === 'sheet'"
                                    [class.text-indigo-600]="mimeMeta(file.mimeType).tone === 'data'"
                                    [class.text-rose-500]="mimeMeta(file.mimeType).tone === 'image'"
                                    [class.text-slate-500]="mimeMeta(file.mimeType).tone === 'file' || mimeMeta(file.mimeType).tone === 'slide'"
                                  >
                                    {{ mimeMeta(file.mimeType).icon }}
                                  </mat-icon>
                                  <div class="min-w-0">
                                    @if (isFolder(file.mimeType) && activeSection() !== 'trash') {
                                      <button
                                        type="button"
                                        (click)="openFolder(file)"
                                        class="truncate font-medium text-slate-900 hover:text-sky-700 hover:underline dark:text-zinc-100 dark:hover:text-sky-400"
                                      >
                                        {{ file.name }}
                                      </button>
                                    } @else if (canEdit(file.mimeType) || canExport(file.mimeType)) {
                                      <button
                                        type="button"
                                        (click)="openPreview(file)"
                                        class="truncate font-medium text-slate-900 hover:text-sky-700 hover:underline dark:text-zinc-100 dark:hover:text-sky-400"
                                      >
                                        {{ file.name }}
                                      </button>
                                    } @else {
                                      <span class="truncate font-medium text-slate-900 dark:text-zinc-100">
                                        {{ file.name }}
                                      </span>
                                    }
                                    @if (file.description) {
                                      <p class="truncate text-xs text-slate-500 dark:text-zinc-400">
                                        {{ file.description }}
                                      </p>
                                    }
                                  </div>
                                </div>
                              </td>
                              <td class="px-3 py-3 text-xs text-slate-600 dark:text-zinc-300">
                                {{ mimeMeta(file.mimeType).label }}
                              </td>
                              <td class="px-3 py-3 text-xs text-slate-500 dark:text-zinc-400">
                                {{ formatDate(file.modifiedTime || file.createdTime) }}
                              </td>
                              <td class="px-3 py-3 text-xs text-slate-500 dark:text-zinc-400">
                                {{ isFolder(file.mimeType) ? '—' : formatSize(file.size) }}
                              </td>
                              <td class="px-4 py-3">
                                <div class="flex items-center justify-end gap-1">
                                  @if (activeSection() !== 'trash' && activeSection() !== 'backups') {
                                    <button
                                      type="button"
                                      (click)="toggleStar(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="file.starred ? 'Remove star from ' + file.name : 'Star ' + file.name"
                                      class="rounded-lg p-1.5 transition hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-zinc-800"
                                      [class.text-amber-500]="file.starred"
                                      [class.text-slate-400]="!file.starred"
                                    >
                                      <mat-icon class="text-base">{{ file.starred ? 'star' : 'star_border' }}</mat-icon>
                                    </button>
                                  }

                                  @if (!isFolder(file.mimeType) && (canEdit(file.mimeType) || canExport(file.mimeType))) {
                                    <button
                                      type="button"
                                      (click)="openPreview(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="'View ' + file.name"
                                      class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                                    >
                                      <mat-icon class="text-base">{{ canEdit(file.mimeType) ? 'edit_note' : 'visibility' }}</mat-icon>
                                    </button>
                                  }

                                  @if (!isFolder(file.mimeType)) {
                                    <button
                                      type="button"
                                      (click)="download(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="'Download ' + file.name"
                                      class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                                    >
                                      <mat-icon class="text-base">download</mat-icon>
                                    </button>
                                  }

                                  @if (activeSection() !== 'trash') {
                                    <button
                                      type="button"
                                      (click)="openRenameModal(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="'Rename ' + file.name"
                                      class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                                    >
                                      <mat-icon class="text-base">drive_file_rename_outline</mat-icon>
                                    </button>
                                  }

                                  @if (activeSection() === 'trash') {
                                    <button
                                      type="button"
                                      (click)="requestRestore(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="'Restore ' + file.name"
                                      class="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/50"
                                    >
                                      <mat-icon class="text-base">restore_from_trash</mat-icon>
                                    </button>
                                    <button
                                      type="button"
                                      (click)="requestPermanentDelete(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="'Permanently delete ' + file.name"
                                      class="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                                    >
                                      <mat-icon class="text-base">delete_forever</mat-icon>
                                    </button>
                                  } @else if (activeSection() === 'backups') {
                                    <button
                                      type="button"
                                      (click)="requestPermanentDelete(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="'Delete backup ' + file.name"
                                      class="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                                    >
                                      <mat-icon class="text-base">delete_forever</mat-icon>
                                    </button>
                                  } @else {
                                    <button
                                      type="button"
                                      (click)="requestTrash(file)"
                                      [disabled]="busy()"
                                      [attr.aria-label]="'Move ' + file.name + ' to Trash'"
                                      class="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                                    >
                                      <mat-icon class="text-base">delete_outline</mat-icon>
                                    </button>
                                  }
                                </div>
                              </td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>

                    @if (nextPageToken()) {
                      <div class="border-t border-slate-100 p-3 text-center dark:border-zinc-800">
                        <button
                          type="button"
                          (click)="loadMore()"
                          [disabled]="loadingMore()"
                          class="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                        >
                          {{ loadingMore() ? 'Loading more…' : 'Load more files' }}
                        </button>
                      </div>
                    }
                  }
                </div>
              }
            </section>
          </div>
        }
      </main>

      <!-- New Folder Modal -->
      @if (showNewFolderModal()) {
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="new-folder-title">
          <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 id="new-folder-title" class="text-base font-semibold">Create New Folder</h2>
            <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Folder will be created inside <strong>{{ currentFolderName() }}</strong>.
            </p>
            <form (submit)="submitNewFolder($event)" class="mt-4 space-y-4">
              <div>
                <label for="folder-name-input" class="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  Folder name
                </label>
                <input
                  id="folder-name-input"
                  type="text"
                  required
                  [value]="newFolderName()"
                  (input)="newFolderName.set($any($event.target).value)"
                  placeholder="e.g. OLT Reports"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-sky-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </div>
              <div class="flex justify-end gap-2">
                <button
                  type="button"
                  (click)="showNewFolderModal.set(false)"
                  class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  [disabled]="busy() || !newFolderName().trim()"
                  class="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                >
                  Create Folder
                </button>
              </div>
            </form>
          </div>
        </div>
      }

      <!-- New Text/JSON/CSV File Modal -->
      @if (showNewFileModal()) {
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="new-file-title">
          <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 id="new-file-title" class="text-base font-semibold">Create New File</h2>
            <form (submit)="submitNewFile($event)" class="mt-4 space-y-4">
              <div class="grid gap-3 sm:grid-cols-[1fr_140px]">
                <div>
                  <label for="new-file-name" class="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                    File name
                  </label>
                  <input
                    id="new-file-name"
                    type="text"
                    required
                    [value]="newFileName()"
                    (input)="newFileName.set($any($event.target).value)"
                    placeholder="notes.txt"
                    class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-sky-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label for="new-file-mime" class="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                    Format
                  </label>
                  <select
                    id="new-file-mime"
                    [value]="newFileMime()"
                    (change)="newFileMime.set($any($event.target).value)"
                    class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                  >
                    <option value="text/plain">Plain Text</option>
                    <option value="application/json">JSON</option>
                    <option value="text/csv">CSV</option>
                  </select>
                </div>
              </div>
              <div>
                <label for="new-file-content" class="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  Content
                </label>
                <textarea
                  id="new-file-content"
                  rows="6"
                  [value]="newFileContent()"
                  (input)="newFileContent.set($any($event.target).value)"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs focus:border-sky-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                ></textarea>
              </div>
              <div class="flex justify-end gap-2">
                <button
                  type="button"
                  (click)="showNewFileModal.set(false)"
                  class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  [disabled]="busy() || !newFileName().trim()"
                  class="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                >
                  Create File
                </button>
              </div>
            </form>
          </div>
        </div>
      }

      <!-- Rename Modal (leads into explicit confirmation dialog) -->
      @if (renameTarget(); as target) {
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="rename-modal-title">
          <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 id="rename-modal-title" class="text-base font-semibold">Rename Item</h2>
            <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              Current name: <strong>{{ target.name }}</strong>
            </p>
            <form (submit)="requestRenameConfirm($event)" class="mt-4 space-y-4">
              <div>
                <label for="rename-input" class="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  New name
                </label>
                <input
                  id="rename-input"
                  type="text"
                  required
                  [value]="renameValue()"
                  (input)="renameValue.set($any($event.target).value)"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-sky-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </div>
              <div class="flex justify-end gap-2">
                <button
                  type="button"
                  (click)="renameTarget.set(null)"
                  class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  [disabled]="!renameValue().trim() || renameValue().trim() === target.name"
                  class="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                >
                  Continue
                </button>
              </div>
            </form>
          </div>
        </div>
      }

      <!-- File Preview / Edit Modal -->
      @if (previewFile(); as file) {
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="preview-modal-title">
          <div class="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <div class="flex items-center justify-between gap-3 border-b border-slate-100 px-6 py-4 dark:border-zinc-800">
              <div class="min-w-0">
                <h2 id="preview-modal-title" class="truncate text-base font-semibold">{{ file.name }}</h2>
                <p class="text-xs text-slate-500 dark:text-zinc-400">
                  {{ canEdit(file.mimeType) ? 'Editable file' : 'Read-only exported preview' }} · {{ mimeMeta(file.mimeType).label }}
                </p>
              </div>
              <button
                type="button"
                (click)="closePreview()"
                aria-label="Close file preview"
                class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
              >
                <mat-icon class="text-base">close</mat-icon>
              </button>
            </div>
            <div class="flex-1 overflow-auto p-6">
              @if (previewLoading()) {
                <div class="h-48 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800"></div>
              } @else if (canEdit(file.mimeType)) {
                <label for="preview-editor" class="sr-only">File content editor</label>
                <textarea
                  id="preview-editor"
                  rows="16"
                  [value]="previewContent()"
                  (input)="previewContent.set($any($event.target).value)"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-900 focus:border-sky-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                ></textarea>
              } @else {
                <pre class="whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50 p-4 font-mono text-xs text-slate-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200">{{ previewContent() }}</pre>
              }
            </div>
            <div class="flex items-center justify-end gap-2 border-t border-slate-100 px-6 py-4 dark:border-zinc-800">
              <button
                type="button"
                (click)="closePreview()"
                class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Close
              </button>
              @if (canEdit(file.mimeType) && !previewLoading()) {
                <button
                  type="button"
                  (click)="requestSavePreviewConfirm()"
                  [disabled]="busy() || previewContent() === previewOriginalContent()"
                  class="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                >
                  Save Changes
                </button>
              }
            </div>
          </div>
        </div>
      }

      <!-- Explicit Confirmation Dialog for all mutating/destructive actions -->
      @if (pendingConfirm(); as confirm) {
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
          <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">
            <div class="flex items-start gap-3">
              <div
                class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                [class.bg-rose-100]="confirm.tone === 'danger'"
                [class.text-rose-700]="confirm.tone === 'danger'"
                [class.dark:bg-rose-950/60]="confirm.tone === 'danger'"
                [class.dark:text-rose-300]="confirm.tone === 'danger'"
                [class.bg-sky-100]="confirm.tone === 'primary'"
                [class.text-sky-700]="confirm.tone === 'primary'"
                [class.dark:bg-sky-950/60]="confirm.tone === 'primary'"
                [class.dark:text-sky-300]="confirm.tone === 'primary'"
              >
                <mat-icon>{{ confirm.tone === 'danger' ? 'warning' : 'help_outline' }}</mat-icon>
              </div>
              <div class="min-w-0">
                <h2 id="confirm-modal-title" class="text-base font-semibold text-slate-900 dark:text-white">
                  {{ confirm.title }}
                </h2>
                <p class="mt-1 text-sm text-slate-600 dark:text-zinc-300">
                  {{ confirm.message }}
                </p>
                @if (confirm.details && confirm.details.length > 0) {
                  <ul class="mt-3 max-h-32 space-y-1 overflow-auto rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-zinc-800 dark:text-zinc-200">
                    @for (item of confirm.details; track item) {
                      <li class="truncate">• {{ item }}</li>
                    }
                  </ul>
                }
              </div>
            </div>
            <div class="mt-6 flex justify-end gap-2">
              <button
                type="button"
                (click)="pendingConfirm.set(null)"
                [disabled]="busy()"
                class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                (click)="executePendingConfirm()"
                [disabled]="busy()"
                class="rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                [class.bg-rose-600]="confirm.tone === 'danger'"
                [class.hover:bg-rose-700]="confirm.tone === 'danger'"
                [class.bg-sky-600]="confirm.tone === 'primary'"
                [class.hover:bg-sky-700]="confirm.tone === 'primary'"
              >
                {{ busy() ? 'Working…' : confirm.confirmLabel }}
              </button>
            </div>
          </div>
        </div>
      }
    </div>
  `,
})
export class GoogleDriveComponent {
  private readonly platformId = inject(PLATFORM_ID);
  readonly auth = inject(AuthenticationService);
  private readonly drive = inject(GoogleDriveService);
  private readonly oltData = inject(OltDataService);

  readonly sections = DRIVE_SECTIONS;
  readonly filters = DRIVE_FILTERS;

  readonly needsAuth = computed(() => !this.auth.hasAccessToken());
  readonly authNotice = signal<string | null>(null);
  readonly statusMessage = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);

  readonly about = signal<DriveAboutResult | null>(null);
  readonly storagePercent = computed(() => computeStoragePercent(this.about()?.storageQuota));

  readonly activeSection = signal<DriveSection>('my-drive');
  readonly breadcrumbs = signal<DriveBreadcrumb[]>([{ id: 'root', name: 'My Drive' }]);
  readonly currentFolderId = computed(
    () => this.breadcrumbs()[this.breadcrumbs().length - 1]?.id ?? 'root',
  );
  readonly currentFolderName = computed(
    () => this.breadcrumbs()[this.breadcrumbs().length - 1]?.name ?? 'My Drive',
  );
  readonly currentSectionMeta = computed(
    () => DRIVE_SECTIONS.find((s) => s.id === this.activeSection()) ?? DRIVE_SECTIONS[0],
  );

  readonly searchInput = signal('');
  readonly activeQuery = signal('');
  readonly filterType = signal<DriveFilterType>('all');
  readonly sortBy = signal<DriveSortKey>('name');
  readonly sortDir = signal<'asc' | 'desc'>('asc');

  readonly files = signal<DriveFileItem[]>([]);
  readonly nextPageToken = signal<string | undefined>(undefined);
  readonly activities = signal<DriveActivityEntry[]>([]);
  readonly loading = signal(false);
  readonly loadingMore = signal(false);
  readonly busy = signal(false);

  readonly selectedIds = signal<Set<string>>(new Set());
  readonly selectedCount = computed(() => this.selectedIds().size);

  readonly displayedFiles = computed(() =>
    sortDriveFiles(this.files(), this.sortBy(), this.sortDir()),
  );
  readonly allSelected = computed(() => {
    const visible = this.displayedFiles();
    if (visible.length === 0) return false;
    const sel = this.selectedIds();
    return visible.every((f) => sel.has(f.id));
  });

  readonly emptyStateTitle = computed(() => {
    switch (this.activeSection()) {
      case 'starred':
        return 'No starred files';
      case 'shared':
        return 'No shared files found';
      case 'backups':
        return 'No OLT backups yet';
      case 'trash':
        return 'Trash is empty';
      default:
        return 'This folder is empty';
    }
  });
  readonly emptyStateSubtitle = computed(() => {
    switch (this.activeSection()) {
      case 'backups':
        return 'Click "Backup OLT Data" to save a private JSON snapshot into Google Drive App Data.';
      case 'trash':
        return 'Items moved to Trash will appear here.';
      default:
        return 'Upload a file, create a folder, or adjust your filters.';
    }
  });

  // Modals
  readonly showNewFolderModal = signal(false);
  readonly newFolderName = signal('');
  readonly showNewFileModal = signal(false);
  readonly newFileName = signal('');
  readonly newFileMime = signal('text/plain');
  readonly newFileContent = signal('');
  readonly renameTarget = signal<DriveFileItem | null>(null);
  readonly renameValue = signal('');
  readonly previewFile = signal<DriveFileItem | null>(null);
  readonly previewContent = signal('');
  readonly previewOriginalContent = signal('');
  readonly previewLoading = signal(false);
  readonly pendingConfirm = signal<PendingConfirmAction | null>(null);

  private initializedForToken: string | null = null;

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      effect(() => {
        const token = this.auth.accessToken();
        if (token && token !== this.initializedForToken) {
          this.initializedForToken = token;
          untracked(() => {
            this.authNotice.set(null);
            this.errorMessage.set(null);
            void this.loadInitialWorkspace();
          });
        } else if (!token) {
          this.initializedForToken = null;
          untracked(() => {
            this.about.set(null);
            this.files.set([]);
            this.activities.set([]);
            this.selectedIds.set(new Set());
          });
        }
      });
    }
  }

  async connectGoogle(): Promise<void> {
    this.authNotice.set(null);
    this.errorMessage.set(null);
    try {
      await this.auth.signInWithGoogle();
      if (!this.auth.hasAccessToken()) {
        this.authNotice.set(
          'Google Sign-In completed without a Drive access token. Please try signing in again to grant Drive access.',
        );
      }
    } catch (err) {
      this.authNotice.set(
        err instanceof Error ? err.message : 'Unable to connect with Google.',
      );
    }
  }

  async signOut(): Promise<void> {
    this.pendingConfirm.set(null);
    this.previewFile.set(null);
    await this.auth.signOut();
    this.statusMessage.set(null);
    this.errorMessage.set(null);
    this.authNotice.set(null);
  }

  private async loadInitialWorkspace(): Promise<void> {
    await Promise.all([this.loadAbout(), this.reloadCurrentView()]);
  }

  private async loadAbout(): Promise<void> {
    try {
      const info = await this.drive.getAbout();
      this.about.set(info);
    } catch (err) {
      this.handleDriveError(err);
    }
  }

  async reloadCurrentView(): Promise<void> {
    if (this.needsAuth()) return;
    this.errorMessage.set(null);
    this.selectedIds.set(new Set());

    if (this.activeSection() === 'activity') {
      await this.loadActivity();
      return;
    }

    this.loading.set(true);
    try {
      const result = await this.drive.listFiles({
        section: this.activeSection(),
        folderId: this.currentFolderId(),
        search: this.activeQuery(),
        filterType: this.filterType(),
      });
      this.files.set(result.files);
      this.nextPageToken.set(result.nextPageToken);
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.loading.set(false);
    }
  }

  async loadMore(): Promise<void> {
    const token = this.nextPageToken();
    if (!token || this.loadingMore()) return;
    this.loadingMore.set(true);
    try {
      const result = await this.drive.listFiles({
        section: this.activeSection(),
        folderId: this.currentFolderId(),
        search: this.activeQuery(),
        filterType: this.filterType(),
        pageToken: token,
      });
      this.files.update((prev) => [...prev, ...result.files]);
      this.nextPageToken.set(result.nextPageToken);
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.loadingMore.set(false);
    }
  }

  private async loadActivity(): Promise<void> {
    this.loading.set(true);
    try {
      const rows = await this.drive.listRecentActivity(25);
      this.activities.set(rows);
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.loading.set(false);
    }
  }

  selectSection(section: DriveSection): void {
    if (section === this.activeSection()) {
      void this.reloadCurrentView();
      return;
    }
    this.activeSection.set(section);
    this.searchInput.set('');
    this.activeQuery.set('');
    if (section === 'my-drive') {
      this.breadcrumbs.set([{ id: 'root', name: 'My Drive' }]);
    }
    void this.reloadCurrentView();
  }

  openFolder(folder: DriveFileItem): void {
    this.activeQuery.set('');
    this.searchInput.set('');
    this.breadcrumbs.update((trail) => [...trail, { id: folder.id, name: folder.name }]);
    void this.reloadCurrentView();
  }

  navigateBreadcrumb(index: number): void {
    this.activeQuery.set('');
    this.searchInput.set('');
    this.breadcrumbs.update((trail) => trail.slice(0, index + 1));
    void this.reloadCurrentView();
  }

  applySearch(event: Event): void {
    event.preventDefault();
    this.activeQuery.set(this.searchInput().trim());
    void this.reloadCurrentView();
  }

  setFilter(filter: DriveFilterType): void {
    this.filterType.set(filter);
    void this.reloadCurrentView();
  }

  toggleSortDirection(): void {
    this.sortDir.update((d) => (d === 'asc' ? 'desc' : 'asc'));
  }

  isSelected(id: string): boolean {
    return this.selectedIds().has(id);
  }

  toggleSelect(id: string, checked: boolean): void {
    this.selectedIds.update((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  toggleSelectAll(checked: boolean): void {
    if (!checked) {
      this.selectedIds.set(new Set());
      return;
    }
    this.selectedIds.set(new Set(this.displayedFiles().map((f) => f.id)));
  }

  clearSelection(): void {
    this.selectedIds.set(new Set());
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      const created = await this.drive.uploadFile(file, this.currentFolderId());
      this.statusMessage.set(`Uploaded "${created.name}" to Google Drive.`);
      await Promise.all([this.reloadCurrentView(), this.loadAbout()]);
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.busy.set(false);
    }
  }

  openNewFolderModal(): void {
    this.newFolderName.set('');
    this.showNewFolderModal.set(true);
  }

  async submitNewFolder(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newFolderName().trim();
    if (!name) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      const folder = await this.drive.createFolder(name, this.currentFolderId());
      this.showNewFolderModal.set(false);
      this.statusMessage.set(`Created folder "${folder.name}".`);
      await this.reloadCurrentView();
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.busy.set(false);
    }
  }

  openNewFileModal(): void {
    this.newFileName.set('');
    this.newFileMime.set('text/plain');
    this.newFileContent.set('');
    this.showNewFileModal.set(true);
  }

  async submitNewFile(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newFileName().trim();
    if (!name) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      const file = await this.drive.createTextFile(
        name,
        this.newFileContent(),
        this.newFileMime(),
        this.currentFolderId(),
      );
      this.showNewFileModal.set(false);
      this.statusMessage.set(`Created "${file.name}".`);
      await Promise.all([this.reloadCurrentView(), this.loadAbout()]);
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.busy.set(false);
    }
  }

  requestOltBackup(): void {
    const olts = this.oltData.olts();
    const devices = this.oltData.hubDevices();
    const onus = this.oltData.onus();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `olt-backup-${stamp}.json`;

    this.pendingConfirm.set({
      title: 'Save OLT Inventory Backup',
      message: `Create a private JSON snapshot named "${filename}" in Google Drive App Data?`,
      details: [
        `${olts.length} OLT status record${olts.length === 1 ? '' : 's'}`,
        `${devices.length} hub device${devices.length === 1 ? '' : 's'}`,
        `${onus.length} ONU record${onus.length === 1 ? '' : 's'}`,
      ],
      confirmLabel: 'Save Backup',
      tone: 'primary',
      run: async () => {
        const payload = JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            account: this.auth.email() ?? undefined,
            olts,
            hubDevices: devices,
            onus,
          },
          null,
          2,
        );
        const created = await this.drive.createTextFile(
          filename,
          payload,
          'application/json',
          undefined,
          true,
          `OLT inventory snapshot (${olts.length} OLTs, ${onus.length} ONUs)`,
        );
        this.statusMessage.set(`Saved backup "${created.name}" to Google Drive App Data.`);
        if (this.activeSection() === 'backups') {
          await this.reloadCurrentView();
        }
        await this.loadAbout();
      },
    });
  }

  async toggleStar(file: DriveFileItem): Promise<void> {
    this.busy.set(true);
    try {
      const updated = await this.drive.setStarred(file.id, !file.starred);
      this.files.update((list) => list.map((f) => (f.id === file.id ? updated : f)));
      if (this.activeSection() === 'starred' && !updated.starred) {
        this.files.update((list) => list.filter((f) => f.id !== file.id));
      }
      this.statusMessage.set(
        updated.starred ? `Starred "${updated.name}".` : `Removed star from "${updated.name}".`,
      );
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.busy.set(false);
    }
  }

  async download(file: DriveFileItem): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    this.busy.set(true);
    try {
      const { blob, filename } = await this.drive.downloadFile(file);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.statusMessage.set(`Downloaded "${filename}".`);
    } catch (err) {
      this.handleDriveError(err);
    } finally {
      this.busy.set(false);
    }
  }

  openRenameModal(file: DriveFileItem): void {
    this.renameTarget.set(file);
    this.renameValue.set(file.name);
  }

  requestRenameConfirm(event: Event): void {
    event.preventDefault();
    const target = this.renameTarget();
    const nextName = sanitizeDriveFileName(this.renameValue(), target?.name ?? 'untitled');
    if (!target || !nextName || nextName === target.name) return;

    this.renameTarget.set(null);
    this.pendingConfirm.set({
      title: 'Confirm Rename',
      message: `Rename "${target.name}" to "${nextName}" in Google Drive?`,
      confirmLabel: 'Rename',
      tone: 'primary',
      run: async () => {
        const updated = await this.drive.renameFile(target.id, nextName);
        this.files.update((list) => list.map((f) => (f.id === target.id ? updated : f)));
        this.statusMessage.set(`Renamed to "${updated.name}".`);
      },
    });
  }

  async openPreview(file: DriveFileItem): Promise<void> {
    this.previewFile.set(file);
    this.previewLoading.set(true);
    this.previewContent.set('');
    this.previewOriginalContent.set('');
    try {
      const content = await this.drive.getFileTextContent(file);
      this.previewContent.set(content);
      this.previewOriginalContent.set(content);
    } catch (err) {
      this.previewFile.set(null);
      this.handleDriveError(err);
    } finally {
      this.previewLoading.set(false);
    }
  }

  closePreview(): void {
    this.previewFile.set(null);
    this.previewContent.set('');
    this.previewOriginalContent.set('');
  }

  requestSavePreviewConfirm(): void {
    const file = this.previewFile();
    if (!file) return;
    const nextContent = this.previewContent();

    this.pendingConfirm.set({
      title: 'Overwrite File Content',
      message: `Save your edited changes directly to "${file.name}" in Google Drive?`,
      confirmLabel: 'Save Changes',
      tone: 'primary',
      run: async () => {
        const updated = await this.drive.updateFileContent(
          file.id,
          nextContent,
          file.mimeType || 'text/plain',
        );
        this.previewOriginalContent.set(nextContent);
        this.files.update((list) => list.map((f) => (f.id === file.id ? updated : f)));
        this.statusMessage.set(`Saved changes to "${updated.name}".`);
        this.previewFile.set(null);
      },
    });
  }

  requestTrash(file: DriveFileItem): void {
    this.pendingConfirm.set({
      title: 'Move to Trash',
      message: `Move "${file.name}" to Google Drive Trash? You can restore it later from Trash.`,
      confirmLabel: 'Move to Trash',
      tone: 'danger',
      run: async () => {
        await this.drive.setTrashed(file.id, true);
        this.files.update((list) => list.filter((f) => f.id !== file.id));
        this.statusMessage.set(`Moved "${file.name}" to Trash.`);
      },
    });
  }

  requestRestore(file: DriveFileItem): void {
    this.pendingConfirm.set({
      title: 'Restore from Trash',
      message: `Restore "${file.name}" back to Google Drive?`,
      confirmLabel: 'Restore',
      tone: 'primary',
      run: async () => {
        await this.drive.setTrashed(file.id, false);
        this.files.update((list) => list.filter((f) => f.id !== file.id));
        this.statusMessage.set(`Restored "${file.name}".`);
      },
    });
  }

  requestPermanentDelete(file: DriveFileItem): void {
    this.pendingConfirm.set({
      title: 'Delete Permanently',
      message: `Permanently delete "${file.name}"? This cannot be undone.`,
      confirmLabel: 'Delete Permanently',
      tone: 'danger',
      run: async () => {
        await this.drive.deleteFilePermanently(file.id);
        this.files.update((list) => list.filter((f) => f.id !== file.id));
        this.statusMessage.set(`Permanently deleted "${file.name}".`);
        await this.loadAbout();
      },
    });
  }

  requestBulkTrash(): void {
    const ids = this.selectedIds();
    const targets = this.files().filter((f) => ids.has(f.id));
    if (targets.length === 0) return;

    this.pendingConfirm.set({
      title: `Move ${targets.length} item${targets.length === 1 ? '' : 's'} to Trash`,
      message: 'Selected items will be moved to Google Drive Trash.',
      details: targets.map((t) => t.name),
      confirmLabel: 'Move to Trash',
      tone: 'danger',
      run: async () => {
        for (const item of targets) {
          await this.drive.setTrashed(item.id, true);
        }
        const removed = new Set(targets.map((t) => t.id));
        this.files.update((list) => list.filter((f) => !removed.has(f.id)));
        this.selectedIds.set(new Set());
        this.statusMessage.set(`Moved ${targets.length} item${targets.length === 1 ? '' : 's'} to Trash.`);
      },
    });
  }

  requestBulkPermanentDelete(): void {
    const ids = this.selectedIds();
    const targets = this.files().filter((f) => ids.has(f.id));
    if (targets.length === 0) return;

    this.pendingConfirm.set({
      title: `Permanently delete ${targets.length} item${targets.length === 1 ? '' : 's'}`,
      message: 'This action permanently removes the selected items and cannot be undone.',
      details: targets.map((t) => t.name),
      confirmLabel: 'Delete Permanently',
      tone: 'danger',
      run: async () => {
        for (const item of targets) {
          await this.drive.deleteFilePermanently(item.id);
        }
        const removed = new Set(targets.map((t) => t.id));
        this.files.update((list) => list.filter((f) => !removed.has(f.id)));
        this.selectedIds.set(new Set());
        this.statusMessage.set(`Deleted ${targets.length} item${targets.length === 1 ? '' : 's'} permanently.`);
        await this.loadAbout();
      },
    });
  }

  async executePendingConfirm(): Promise<void> {
    const action = this.pendingConfirm();
    if (!action) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      await action.run();
      this.pendingConfirm.set(null);
    } catch (err) {
      this.pendingConfirm.set(null);
      this.handleDriveError(err);
    } finally {
      this.busy.set(false);
    }
  }

  private handleDriveError(err: unknown): void {
    if (err instanceof DriveUnauthorizedError) {
      this.authNotice.set(err.message);
      this.errorMessage.set(null);
      return;
    }
    this.errorMessage.set(
      err instanceof Error ? err.message : 'Google Drive request failed.',
    );
  }

  isFolder(mime: string): boolean {
    return isFolderMime(mime);
  }

  canEdit(mime: string): boolean {
    return isEditableTextMime(mime);
  }

  canExport(mime: string): boolean {
    return isGoogleWorkspaceExportable(mime) !== null;
  }

  mimeMeta(mime: string) {
    return classifyDriveMime(mime);
  }

  formatSize(raw?: string | number | null): string {
    return formatBytes(raw);
  }

  formatDate(raw?: string): string {
    if (!raw) return '—';
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return '—';
    return new Date(ms).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}
