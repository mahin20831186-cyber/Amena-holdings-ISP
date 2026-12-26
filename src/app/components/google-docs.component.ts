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
import {
  DocsUnauthorizedError,
  GoogleDocsService,
} from '../google-docs.service';
import {
  GoogleDocListItem,
  GoogleDocResource,
  countDocumentStats,
  extractDocumentPlainText,
  sanitizeDocTitle,
} from '../google-docs.types';

interface PendingDocsConfirm {
  title: string;
  message: string;
  confirmLabel: string;
  tone: 'danger' | 'primary';
  run: () => Promise<void>;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-google-docs',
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
        transition: background-color 0.2s, box-shadow 0.2s;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
      }
      .gsi-material-button:hover:not(:disabled) {
        background-color: #f8fafd;
        box-shadow: 0 1px 3px rgba(60, 64, 67, 0.25), 0 1px 2px rgba(60, 64, 67, 0.15);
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
            <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <mat-icon>description</mat-icon>
            </div>
            <div>
              <h1 class="text-lg font-bold tracking-tight">Google Docs Studio</h1>
              <p class="text-xs text-slate-500 dark:text-zinc-400">
                Read, create, edit, and organize live Google Docs reports and runbooks
              </p>
            </div>
          </div>

          <nav class="flex flex-wrap items-center gap-2" aria-label="Workspace navigation">
            <a
              routerLink="/"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">hub</mat-icon>
              <span>OLT Hub</span>
            </a>
            <a
              routerLink="/dashboard"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">dashboard</mat-icon>
              <span>Dashboard</span>
            </a>
            <a
              routerLink="/drive"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">cloud</mat-icon>
              <span>Drive</span>
            </a>
            <a
              routerLink="/gmail"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">mail</mat-icon>
              <span>Gmail</span>
            </a>
            @if (auth.isAuthenticated()) {
              <button
                type="button"
                (click)="signOut()"
                [disabled]="auth.loading()"
                class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700 transition hover:bg-rose-100 disabled:opacity-60 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200"
              >
                <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">logout</mat-icon>
                <span>Sign out</span>
              </button>
            }
          </nav>
        </div>
      </header>

      <main class="mx-auto max-w-7xl px-4 py-6 pb-16 sm:px-6">
        @if (!auth.authReady()) {
          <section class="mx-auto mt-10 max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div class="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-indigo-200 border-t-indigo-600"></div>
            <h2 class="text-base font-semibold">Checking Google session…</h2>
            <p class="mt-1 text-sm text-slate-500 dark:text-zinc-400">
              Verifying your authentication status before connecting to Google Docs.
            </p>
          </section>
        } @else if (needsAuth()) {
          <section class="mx-auto mt-6 grid max-w-4xl gap-6 md:grid-cols-[1.2fr_1fr]">
            <div class="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <div class="mb-4 inline-flex items-center gap-2 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                <mat-icon class="!h-4 !w-4 shrink-0 !text-[16px] leading-4">verified_user</mat-icon>
                <span>Secure Google Docs Access</span>
              </div>
              <h2 class="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Connect Google Docs
              </h2>
              <p class="mt-2 text-sm leading-relaxed text-slate-600 dark:text-zinc-300">
                Sign in with your Google account to browse live Google Docs, read and edit operational runbooks, append timestamped incident logs, and create new documents.
              </p>

              @if (authNotice() || auth.error()) {
                <div
                  role="alert"
                  class="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[18px] leading-5">info</mat-icon>
                  <span>{{ authNotice() || auth.error() }}</span>
                </div>
              } @else if (auth.isAuthenticated()) {
                <div class="mt-4 flex items-start gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-sm text-indigo-900 dark:border-indigo-800/60 dark:bg-indigo-950/40 dark:text-indigo-200">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[18px] leading-5">key</mat-icon>
                  <span>
                    Signed in as <strong>{{ auth.email() || auth.displayName() }}</strong>. Re-confirm with Google to obtain a fresh in-memory access token for Google Docs.
                  </span>
                </div>
              }

              <div class="mt-6">
                <button
                  type="button"
                  class="gsi-material-button"
                  [disabled]="auth.loading()"
                  (click)="connectGoogle()"
                >
                  <svg class="gsi-material-button-icon" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                  <span>{{ auth.loading() ? 'Connecting…' : 'Sign in with Google' }}</span>
                </button>
              </div>
              <p class="mt-4 text-xs text-slate-500 dark:text-zinc-400">
                Access tokens stay in memory only and are cleared on sign-out or page reload.
              </p>
            </div>

            <aside class="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <h3 class="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Google Docs capabilities
              </h3>
              <ul class="space-y-3 text-sm text-slate-600 dark:text-zinc-300">
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-indigo-600">search</mat-icon>
                  <span>Search and open live Google Docs from your Google account.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-emerald-600">edit_document</mat-icon>
                  <span>Create documents, edit text, or append timestamped operational notes.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-amber-600">shield</mat-icon>
                  <span>Explicit confirmation dialogs protect every save, rename, trash, and delete.</span>
                </li>
              </ul>
            </aside>
          </section>
        } @else {
          @if (statusMessage()) {
            <div role="status" class="mb-4 flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200">
              <span>{{ statusMessage() }}</span>
              <button type="button" (click)="statusMessage.set(null)" aria-label="Dismiss notification" class="rounded-lg p-1 hover:bg-emerald-100 dark:hover:bg-emerald-900/50">
                <mat-icon class="!h-4 !w-4 !text-[16px] leading-4">close</mat-icon>
              </button>
            </div>
          }

          @if (errorMessage()) {
            <div role="alert" class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200">
              <span>{{ errorMessage() }}</span>
              <div class="flex items-center gap-2">
                <button type="button" (click)="loadDocs()" class="rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-700 dark:bg-zinc-900 dark:text-rose-200">
                  Retry
                </button>
                <button type="button" (click)="errorMessage.set(null)" aria-label="Dismiss error" class="rounded-lg p-1 hover:bg-rose-100 dark:hover:bg-rose-900/50">
                  <mat-icon class="!h-4 !w-4 !text-[16px] leading-4">close</mat-icon>
                </button>
              </div>
            </div>
          }

          <div class="grid gap-6 lg:grid-cols-[320px_1fr]">
            <!-- Document List -->
            <aside class="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <div class="border-b border-slate-100 p-4 dark:border-zinc-800">
                <div class="flex items-center justify-between gap-2">
                  <h2 class="text-sm font-semibold">Documents</h2>
                  <div class="flex items-center gap-1.5">
                    <button
                      type="button"
                      (click)="openNewDocModal()"
                      class="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <mat-icon class="!h-4 !w-4 shrink-0 !text-[16px] leading-4">add</mat-icon>
                      <span>New</span>
                    </button>
                    <button
                      type="button"
                      (click)="loadDocs()"
                      [disabled]="loadingList()"
                      aria-label="Refresh Google Docs list"
                      class="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <mat-icon class="!h-4 !w-4 !text-[16px] leading-4">refresh</mat-icon>
                    </button>
                  </div>
                </div>
                <form (submit)="applySearch($event)" class="relative mt-3">
                  <mat-icon class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 !h-4 !w-4 !text-[16px] leading-4 text-slate-400">search</mat-icon>
                  <input
                    type="search"
                    [value]="searchInput()"
                    (input)="searchInput.set($any($event.target).value)"
                    placeholder="Search Google Docs…"
                    aria-label="Search Google Docs"
                    class="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                  />
                </form>
              </div>

              <div class="max-h-[65vh] overflow-y-auto p-2">
                @if (loadingList()) {
                  <div class="space-y-2 p-2">
                    @for (i of [1, 2, 3, 4]; track i) {
                      <div class="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800"></div>
                    }
                  </div>
                } @else if (docs().length === 0) {
                  <div class="p-6 text-center">
                    <mat-icon class="mx-auto !h-9 !w-9 !text-[36px] leading-9 text-slate-300 dark:text-zinc-600">description</mat-icon>
                    <p class="mt-2 text-xs font-semibold">No Google Docs found</p>
                    <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                      Create a new document or adjust your search query.
                    </p>
                  </div>
                } @else {
                  <ul class="space-y-1">
                    @for (item of docs(); track item.id) {
                      <li>
                        <button
                          type="button"
                          (click)="selectDoc(item)"
                          class="flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition"
                          [class.bg-indigo-50]="activeDoc()?.documentId === item.id"
                          [class.text-indigo-900]="activeDoc()?.documentId === item.id"
                          [class.dark:bg-indigo-950/60]="activeDoc()?.documentId === item.id"
                          [class.dark:text-indigo-200]="activeDoc()?.documentId === item.id"
                          [class.hover:bg-slate-100]="activeDoc()?.documentId !== item.id"
                          [class.dark:hover:bg-zinc-800]="activeDoc()?.documentId !== item.id"
                        >
                          <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[18px] leading-5 text-indigo-600 dark:text-indigo-400">article</mat-icon>
                          <div class="min-w-0 flex-1">
                            <p class="truncate text-sm font-medium">{{ item.name }}</p>
                            <p class="text-[11px] text-slate-500 dark:text-zinc-400">
                              {{ formatDate(item.modifiedTime || item.createdTime) }}
                            </p>
                          </div>
                        </button>
                      </li>
                    }
                  </ul>
                }
              </div>
            </aside>

            <!-- Editor Pane -->
            <section class="flex min-h-[540px] flex-col rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              @if (loadingDoc()) {
                <div class="space-y-4 p-6">
                  <div class="h-7 w-1/3 animate-pulse rounded-lg bg-slate-100 dark:bg-zinc-800"></div>
                  <div class="h-72 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800"></div>
                </div>
              } @else if (activeDoc(); as doc) {
                <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
                  <div class="min-w-0">
                    <h2 class="truncate text-base font-bold">{{ doc.title }}</h2>
                    <p class="text-xs text-slate-500 dark:text-zinc-400">
                      {{ stats().words }} words · {{ stats().characters }} chars · {{ stats().lines }} lines
                      @if (isDirty()) {
                        <span class="ml-2 font-semibold text-amber-600 dark:text-amber-400">Unsaved changes</span>
                      }
                    </p>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      (click)="openRenameModal(doc)"
                      [disabled]="busy()"
                      class="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      (click)="requestAppendNote()"
                      [disabled]="busy()"
                      class="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                    >
                      Append Note
                    </button>
                    <button
                      type="button"
                      (click)="requestSave()"
                      [disabled]="busy() || !isDirty()"
                      class="rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                    >
                      Save Changes
                    </button>
                    <button
                      type="button"
                      (click)="requestTrash(doc)"
                      [disabled]="busy()"
                      aria-label="Move document to Trash"
                      class="rounded-xl border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100 disabled:opacity-60 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200"
                    >
                      <mat-icon class="!h-4 !w-4 !text-[18px] leading-4">delete_outline</mat-icon>
                    </button>
                  </div>
                </div>

                <div class="flex-1 p-5">
                  <label for="gdoc-editor" class="sr-only">Google Doc content editor</label>
                  <textarea
                    id="gdoc-editor"
                    [value]="editorText()"
                    (input)="editorText.set($any($event.target).value)"
                    placeholder="Start writing in this Google Doc…"
                    class="h-full min-h-[420px] w-full resize-y rounded-xl border border-slate-200 bg-slate-50 p-4 font-sans text-sm leading-relaxed text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  ></textarea>
                </div>
              } @else {
                <div class="flex flex-1 flex-col items-center justify-center p-10 text-center">
                  <mat-icon class="!h-12 !w-12 !text-[48px] leading-12 text-slate-300 dark:text-zinc-600">edit_note</mat-icon>
                  <h2 class="mt-3 text-base font-semibold">Select a Google Doc to view or edit</h2>
                  <p class="mt-1 max-w-sm text-xs text-slate-500 dark:text-zinc-400">
                    Choose a document from the left list or click New to create a live Google Doc.
                  </p>
                </div>
              }
            </section>
          </div>
        }
      </main>

      <!-- New Document Modal -->
      @if (showNewDocModal()) {
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="new-doc-title">
          <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 id="new-doc-title" class="text-base font-semibold">Create Google Doc</h2>
            <form (submit)="submitNewDoc($event)" class="mt-4 space-y-4">
              <div>
                <label for="new-doc-name" class="mb-1 block text-xs font-medium">Document title</label>
                <input
                  id="new-doc-name"
                  type="text"
                  required
                  [value]="newDocTitle()"
                  (input)="newDocTitle.set($any($event.target).value)"
                  placeholder="e.g. Weekly OLT Maintenance Log"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </div>
              <div>
                <label for="new-doc-body" class="mb-1 block text-xs font-medium">Initial text (optional)</label>
                <textarea
                  id="new-doc-body"
                  rows="5"
                  [value]="newDocInitialText()"
                  (input)="newDocInitialText.set($any($event.target).value)"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                ></textarea>
              </div>
              <div class="flex justify-end gap-2">
                <button type="button" (click)="showNewDocModal.set(false)" class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300">
                  Cancel
                </button>
                <button type="submit" [disabled]="busy() || !newDocTitle().trim()" class="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                  Create Document
                </button>
              </div>
            </form>
          </div>
        </div>
      }

      <!-- Rename Modal -->
      @if (renameDocTarget(); as target) {
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="rename-doc-title">
          <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 id="rename-doc-title" class="text-base font-semibold">Rename Google Doc</h2>
            <form (submit)="requestRenameConfirm($event)" class="mt-4 space-y-4">
              <div>
                <label for="rename-doc-input" class="mb-1 block text-xs font-medium">New title</label>
                <input
                  id="rename-doc-input"
                  type="text"
                  required
                  [value]="renameDocValue()"
                  (input)="renameDocValue.set($any($event.target).value)"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </div>
              <div class="flex justify-end gap-2">
                <button type="button" (click)="renameDocTarget.set(null)" class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 dark:border-zinc-700 dark:text-zinc-300">
                  Cancel
                </button>
                <button type="submit" [disabled]="!renameDocValue().trim() || renameDocValue().trim() === target.title" class="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                  Continue
                </button>
              </div>
            </form>
          </div>
        </div>
      }

      <!-- Explicit Confirmation Dialog -->
      @if (pendingConfirm(); as confirm) {
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="docs-confirm-title">
          <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 id="docs-confirm-title" class="text-base font-semibold">{{ confirm.title }}</h2>
            <p class="mt-2 text-sm text-slate-600 dark:text-zinc-300">{{ confirm.message }}</p>
            <div class="mt-6 flex justify-end gap-2">
              <button type="button" (click)="pendingConfirm.set(null)" [disabled]="busy()" class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 dark:border-zinc-700 dark:text-zinc-300">
                Cancel
              </button>
              <button
                type="button"
                (click)="executeConfirm()"
                [disabled]="busy()"
                class="rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                [class.bg-rose-600]="confirm.tone === 'danger'"
                [class.hover:bg-rose-700]="confirm.tone === 'danger'"
                [class.bg-indigo-600]="confirm.tone === 'primary'"
                [class.hover:bg-indigo-700]="confirm.tone === 'primary'"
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
export class GoogleDocsComponent {
  private readonly platformId = inject(PLATFORM_ID);
  readonly auth = inject(AuthenticationService);
  private readonly docsApi = inject(GoogleDocsService);

  readonly needsAuth = computed(() => !this.auth.hasAccessToken());
  readonly authNotice = signal<string | null>(null);
  readonly statusMessage = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);

  readonly docs = signal<GoogleDocListItem[]>([]);
  readonly activeDoc = signal<GoogleDocResource | null>(null);
  readonly editorText = signal('');
  readonly originalText = signal('');
  readonly stats = computed(() => countDocumentStats(this.editorText()));
  readonly isDirty = computed(() => this.editorText() !== this.originalText());

  readonly searchInput = signal('');
  readonly activeQuery = signal('');
  readonly loadingList = signal(false);
  readonly loadingDoc = signal(false);
  readonly busy = signal(false);

  readonly showNewDocModal = signal(false);
  readonly newDocTitle = signal('');
  readonly newDocInitialText = signal('');
  readonly renameDocTarget = signal<GoogleDocResource | null>(null);
  readonly renameDocValue = signal('');
  readonly pendingConfirm = signal<PendingDocsConfirm | null>(null);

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
            void this.loadDocs();
          });
        } else if (!token) {
          this.initializedForToken = null;
          untracked(() => {
            this.docs.set([]);
            this.activeDoc.set(null);
            this.editorText.set('');
            this.originalText.set('');
          });
        }
      });
    }
  }

  async connectGoogle(): Promise<void> {
    this.authNotice.set(null);
    try {
      await this.auth.signInWithGoogle();
      if (!this.auth.hasAccessToken()) {
        this.authNotice.set(
          'Google Sign-In completed without a Docs access token. Please sign in again to grant access.',
        );
      }
    } catch (err) {
      this.authNotice.set(err instanceof Error ? err.message : 'Unable to connect with Google.');
    }
  }

  async signOut(): Promise<void> {
    this.pendingConfirm.set(null);
    await this.auth.signOut();
  }

  async loadDocs(): Promise<void> {
    if (this.needsAuth()) return;
    this.loadingList.set(true);
    this.errorMessage.set(null);
    try {
      const list = await this.docsApi.listDocs(this.activeQuery());
      this.docs.set(list);
    } catch (err) {
      this.handleError(err);
    } finally {
      this.loadingList.set(false);
    }
  }

  applySearch(event: Event): void {
    event.preventDefault();
    this.activeQuery.set(this.searchInput().trim());
    void this.loadDocs();
  }

  async selectDoc(item: GoogleDocListItem): Promise<void> {
    this.loadingDoc.set(true);
    this.errorMessage.set(null);
    try {
      const full = await this.docsApi.getDocument(item.id);
      const text = extractDocumentPlainText(full);
      this.activeDoc.set(full);
      this.editorText.set(text);
      this.originalText.set(text);
    } catch (err) {
      this.handleError(err);
    } finally {
      this.loadingDoc.set(false);
    }
  }

  openNewDocModal(): void {
    this.newDocTitle.set('');
    this.newDocInitialText.set('');
    this.showNewDocModal.set(true);
  }

  async submitNewDoc(event: Event): Promise<void> {
    event.preventDefault();
    const title = this.newDocTitle().trim();
    if (!title) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      const created = await this.docsApi.createDocument(title, this.newDocInitialText());
      const text = extractDocumentPlainText(created);
      this.activeDoc.set(created);
      this.editorText.set(text);
      this.originalText.set(text);
      this.showNewDocModal.set(false);
      this.statusMessage.set(`Created Google Doc "${created.title}".`);
      await this.loadDocs();
    } catch (err) {
      this.handleError(err);
    } finally {
      this.busy.set(false);
    }
  }

  openRenameModal(doc: GoogleDocResource): void {
    this.renameDocTarget.set(doc);
    this.renameDocValue.set(doc.title);
  }

  requestRenameConfirm(event: Event): void {
    event.preventDefault();
    const doc = this.renameDocTarget();
    const nextTitle = sanitizeDocTitle(this.renameDocValue(), doc?.title ?? 'Untitled Document');
    if (!doc || nextTitle === doc.title) return;
    this.renameDocTarget.set(null);
    this.pendingConfirm.set({
      title: 'Confirm Rename',
      message: `Rename "${doc.title}" to "${nextTitle}"?`,
      confirmLabel: 'Rename',
      tone: 'primary',
      run: async () => {
        await this.docsApi.renameDocument(doc.documentId, nextTitle);
        this.activeDoc.set({ ...doc, title: nextTitle });
        this.statusMessage.set(`Renamed document to "${nextTitle}".`);
        await this.loadDocs();
      },
    });
  }

  requestSave(): void {
    const doc = this.activeDoc();
    if (!doc) return;
    const content = this.editorText();
    this.pendingConfirm.set({
      title: 'Save Document Changes',
      message: `Overwrite the text of "${doc.title}" in Google Docs with your edited content?`,
      confirmLabel: 'Save Changes',
      tone: 'primary',
      run: async () => {
        const updated = await this.docsApi.replaceDocumentText(doc, content);
        const text = extractDocumentPlainText(updated);
        this.activeDoc.set(updated);
        this.editorText.set(text);
        this.originalText.set(text);
        this.statusMessage.set(`Saved changes to "${updated.title}".`);
        await this.loadDocs();
      },
    });
  }

  requestAppendNote(): void {
    const doc = this.activeDoc();
    if (!doc) return;
    const stamp = new Date().toISOString();
    const note = `\n[${stamp}] Status note recorded by ${this.auth.email() || 'operator'}.`;
    this.pendingConfirm.set({
      title: 'Append Timestamped Note',
      message: `Append a timestamped log line to the end of "${doc.title}"?`,
      confirmLabel: 'Append Note',
      tone: 'primary',
      run: async () => {
        const updated = await this.docsApi.appendDocumentText(doc, note);
        const text = extractDocumentPlainText(updated);
        this.activeDoc.set(updated);
        this.editorText.set(text);
        this.originalText.set(text);
        this.statusMessage.set(`Appended timestamped note to "${updated.title}".`);
      },
    });
  }

  requestTrash(doc: GoogleDocResource): void {
    this.pendingConfirm.set({
      title: 'Move Document to Trash',
      message: `Move "${doc.title}" to Google Drive Trash? You can restore it later from Drive.`,
      confirmLabel: 'Move to Trash',
      tone: 'danger',
      run: async () => {
        await this.docsApi.trashDocument(doc.documentId);
        this.activeDoc.set(null);
        this.editorText.set('');
        this.originalText.set('');
        this.statusMessage.set(`Moved "${doc.title}" to Trash.`);
        await this.loadDocs();
      },
    });
  }

  async executeConfirm(): Promise<void> {
    const action = this.pendingConfirm();
    if (!action) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      await action.run();
      this.pendingConfirm.set(null);
    } catch (err) {
      this.pendingConfirm.set(null);
      this.handleError(err);
    } finally {
      this.busy.set(false);
    }
  }

  private handleError(err: unknown): void {
    if (err instanceof DocsUnauthorizedError) {
      this.authNotice.set(err.message);
      this.errorMessage.set(null);
      return;
    }
    this.errorMessage.set(err instanceof Error ? err.message : 'Google Docs request failed.');
  }

  formatDate(raw?: string): string {
    if (!raw) return '—';
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return '—';
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}
