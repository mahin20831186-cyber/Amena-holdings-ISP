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
import { GmailService, GmailUnauthorizedError } from '../gmail.service';
import {
  GmailFolder,
  GmailLabelResource,
  GmailMessageResource,
  GmailMessageSummary,
  GmailProfileResource,
  extractMessagePlainText,
  isValidEmailRecipientList,
  summarizeGmailMessage,
} from '../gmail.types';

interface PendingGmailConfirm {
  title: string;
  message: string;
  confirmLabel: string;
  tone: 'danger' | 'primary';
  run: () => Promise<void>;
}

const GMAIL_FOLDERS: readonly {
  id: GmailFolder;
  label: string;
  icon: string;
}[] = [
  { id: 'INBOX', label: 'Inbox', icon: 'inbox' },
  { id: 'STARRED', label: 'Starred', icon: 'star' },
  { id: 'SENT', label: 'Sent', icon: 'send' },
  { id: 'DRAFT', label: 'Drafts', icon: 'drafts' },
  { id: 'ALL', label: 'All Mail', icon: 'mail' },
  { id: 'TRASH', label: 'Trash', icon: 'delete' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-gmail',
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
            <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-600 text-white shadow-sm">
              <mat-icon>mail</mat-icon>
            </div>
            <div>
              <h1 class="text-lg font-bold tracking-tight">Gmail Operations Mail</h1>
              <p class="text-xs text-slate-500 dark:text-zinc-400">
                Read alerts, manage labels, draft updates, and send email notifications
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
              routerLink="/docs"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">description</mat-icon>
              <span>Docs</span>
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
            <div class="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-rose-200 border-t-rose-600"></div>
            <h2 class="text-base font-semibold">Checking Google session…</h2>
            <p class="mt-1 text-sm text-slate-500 dark:text-zinc-400">
              Verifying your authentication status before connecting to Gmail.
            </p>
          </section>
        } @else if (needsAuth()) {
          <section class="mx-auto mt-6 grid max-w-4xl gap-6 md:grid-cols-[1.2fr_1fr]">
            <div class="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <div class="mb-4 inline-flex items-center gap-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                <mat-icon class="!h-4 !w-4 shrink-0 !text-[16px] leading-4">verified_user</mat-icon>
                <span>Secure Gmail API Access</span>
              </div>
              <h2 class="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Connect Gmail
              </h2>
              <p class="mt-2 text-sm leading-relaxed text-slate-600 dark:text-zinc-300">
                Sign in with your Google account to read your live Gmail inbox, search messages, star or archive threads, save drafts, and send OLT status emails with explicit confirmation.
              </p>

              @if (authNotice() || auth.error()) {
                <div role="alert" class="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[18px] leading-5">info</mat-icon>
                  <span>{{ authNotice() || auth.error() }}</span>
                </div>
              } @else if (auth.isAuthenticated()) {
                <div class="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-900 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[18px] leading-5">key</mat-icon>
                  <span>
                    Signed in as <strong>{{ auth.email() || auth.displayName() }}</strong>. Re-confirm with Google to grant a fresh in-memory Gmail access token for this tab.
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
                Tokens are stored strictly in memory and cleared immediately on sign-out or reload.
              </p>
            </div>

            <aside class="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <h3 class="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Gmail capabilities
              </h3>
              <ul class="space-y-3 text-sm text-slate-600 dark:text-zinc-300">
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-rose-600">inbox</mat-icon>
                  <span>Browse Inbox, Starred, Sent, Drafts, All Mail, and Trash with search.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-sky-600">send</mat-icon>
                  <span>Compose drafts or send OLT status emails with live inventory summaries.</span>
                </li>
                <li class="flex items-start gap-2.5">
                  <mat-icon class="mt-0.5 !h-5 !w-5 shrink-0 !text-[20px] leading-5 text-amber-600">shield</mat-icon>
                  <span>Sending, saving drafts, archiving, trashing, and permanent deletion all require confirmation.</span>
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
                <button type="button" (click)="loadMessages()" class="rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-700 dark:bg-zinc-900 dark:text-rose-200">
                  Retry
                </button>
                <button type="button" (click)="errorMessage.set(null)" aria-label="Dismiss error" class="rounded-lg p-1 hover:bg-rose-100 dark:hover:bg-rose-900/50">
                  <mat-icon class="!h-4 !w-4 !text-[16px] leading-4">close</mat-icon>
                </button>
              </div>
            </div>
          }

          <div class="grid gap-6 lg:grid-cols-[220px_340px_1fr]">
            <!-- Folders -->
            <aside class="space-y-4">
              <button
                type="button"
                (click)="openCompose()"
                class="flex w-full items-center justify-center gap-2 rounded-2xl bg-rose-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-700"
              >
                <mat-icon class="!h-5 !w-5 shrink-0 !text-[18px] leading-5">edit</mat-icon>
                <span>Compose</span>
              </button>

              <div class="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <nav class="space-y-1" aria-label="Gmail folders">
                  @for (folder of folders; track folder.id) {
                    <button
                      type="button"
                      (click)="selectFolder(folder.id)"
                      [attr.aria-current]="activeFolder() === folder.id ? 'page' : null"
                      class="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium transition"
                      [class.bg-rose-50]="activeFolder() === folder.id"
                      [class.text-rose-700]="activeFolder() === folder.id"
                      [class.dark:bg-rose-950/60]="activeFolder() === folder.id"
                      [class.dark:text-rose-300]="activeFolder() === folder.id"
                      [class.text-slate-700]="activeFolder() !== folder.id"
                      [class.hover:bg-slate-100]="activeFolder() !== folder.id"
                      [class.dark:text-zinc-300]="activeFolder() !== folder.id"
                      [class.dark:hover:bg-zinc-800]="activeFolder() !== folder.id"
                    >
                      <span class="flex items-center gap-2 truncate">
                        <mat-icon class="!h-5 !w-5 shrink-0 !text-[18px] leading-5">{{ folder.icon }}</mat-icon>
                        <span class="truncate">{{ folder.label }}</span>
                      </span>
                      @if (folder.id === 'INBOX' && inboxUnread() > 0) {
                        <span class="rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {{ inboxUnread() }}
                        </span>
                      }
                    </button>
                  }
                </nav>
                @if (profile()?.emailAddress) {
                  <p class="mt-3 truncate border-t border-slate-100 pt-2.5 text-[11px] text-slate-500 dark:border-zinc-800 dark:text-zinc-400" [title]="profile()?.emailAddress || ''">
                    {{ profile()?.emailAddress }}
                  </p>
                }
              </div>
            </aside>

            <!-- Message List -->
            <section class="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <div class="border-b border-slate-100 p-3.5 dark:border-zinc-800">
                <div class="flex items-center gap-2">
                  <form (submit)="applySearch($event)" class="relative flex-1">
                    <mat-icon class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 !h-4 !w-4 !text-[16px] leading-4 text-slate-400">search</mat-icon>
                    <input
                      type="search"
                      [value]="searchInput()"
                      (input)="searchInput.set($any($event.target).value)"
                      placeholder="Search Gmail…"
                      aria-label="Search Gmail messages"
                      class="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-rose-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                    />
                  </form>
                  <button
                    type="button"
                    (click)="loadMessages()"
                    [disabled]="loadingList()"
                    aria-label="Refresh messages"
                    class="rounded-xl border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <mat-icon class="!h-4 !w-4 !text-[16px] leading-4">refresh</mat-icon>
                  </button>
                </div>
              </div>

              <div class="max-h-[65vh] overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800">
                @if (loadingList()) {
                  <div class="space-y-2 p-3">
                    @for (i of [1, 2, 3, 4, 5]; track i) {
                      <div class="h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800"></div>
                    }
                  </div>
                } @else if (messages().length === 0) {
                  <div class="p-8 text-center">
                    <mat-icon class="mx-auto !h-9 !w-9 !text-[36px] leading-9 text-slate-300 dark:text-zinc-600">mark_email_read</mat-icon>
                    <p class="mt-2 text-xs font-semibold">No messages in {{ activeFolderLabel() }}</p>
                    <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                      Try another folder or clear your search filter.
                    </p>
                  </div>
                } @else {
                  @for (msg of messages(); track msg.id) {
                    <button
                      type="button"
                      (click)="selectMessage(msg)"
                      class="block w-full px-4 py-3 text-left transition"
                      [class.bg-rose-50/70]="selectedSummary()?.id === msg.id"
                      [class.dark:bg-rose-950/40]="selectedSummary()?.id === msg.id"
                      [class.hover:bg-slate-50]="selectedSummary()?.id !== msg.id"
                      [class.dark:hover:bg-zinc-800/50]="selectedSummary()?.id !== msg.id"
                    >
                      <div class="flex items-center justify-between gap-2">
                        <span class="truncate text-xs" [class.font-bold]="msg.isUnread" [class.text-slate-900]="msg.isUnread" [class.dark:text-white]="msg.isUnread" [class.text-slate-600]="!msg.isUnread" [class.dark:text-zinc-300]="!msg.isUnread">
                          {{ msg.from }}
                        </span>
                        <span class="shrink-0 text-[10px] text-slate-400">
                          {{ formatDate(msg.internalDateMs) }}
                        </span>
                      </div>
                      <p class="mt-0.5 truncate text-sm" [class.font-semibold]="msg.isUnread">
                        {{ msg.subject }}
                      </p>
                      <p class="mt-0.5 truncate text-xs text-slate-500 dark:text-zinc-400">
                        {{ msg.snippet }}
                      </p>
                    </button>
                  }
                }
              </div>

              @if (nextPageToken()) {
                <div class="border-t border-slate-100 p-2.5 text-center dark:border-zinc-800">
                  <button
                    type="button"
                    (click)="loadMore()"
                    [disabled]="loadingMore()"
                    class="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200"
                  >
                    {{ loadingMore() ? 'Loading…' : 'Load more' }}
                  </button>
                </div>
              }
            </section>

            <!-- Reader Pane -->
            <section class="flex min-h-[520px] flex-col rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              @if (loadingMessage()) {
                <div class="space-y-4 p-6">
                  <div class="h-6 w-2/3 animate-pulse rounded-lg bg-slate-100 dark:bg-zinc-800"></div>
                  <div class="h-4 w-1/3 animate-pulse rounded-lg bg-slate-100 dark:bg-zinc-800"></div>
                  <div class="h-64 animate-pulse rounded-xl bg-slate-100 dark:bg-zinc-800"></div>
                </div>
              } @else if (selectedSummary(); as msg) {
                <div class="border-b border-slate-100 px-5 py-4 dark:border-zinc-800">
                  <div class="flex flex-wrap items-start justify-between gap-3">
                    <div class="min-w-0">
                      <h2 class="text-base font-bold">{{ msg.subject }}</h2>
                      <p class="mt-1 text-xs text-slate-600 dark:text-zinc-300">
                        <strong>From:</strong> {{ msg.from }}
                      </p>
                      @if (msg.to) {
                        <p class="text-xs text-slate-500 dark:text-zinc-400">
                          <strong>To:</strong> {{ msg.to }}
                        </p>
                      }
                      <p class="text-[11px] text-slate-400">
                        {{ msg.date || formatDate(msg.internalDateMs) }}
                      </p>
                    </div>
                    <div class="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        (click)="toggleStar(msg)"
                        [disabled]="busy()"
                        [attr.aria-label]="msg.isStarred ? 'Unstar message' : 'Star message'"
                        class="rounded-lg p-1.5 hover:bg-slate-100 dark:hover:bg-zinc-800"
                        [class.text-amber-500]="msg.isStarred"
                        [class.text-slate-400]="!msg.isStarred"
                      >
                        <mat-icon class="!h-5 !w-5 !text-[18px] leading-5">{{ msg.isStarred ? 'star' : 'star_border' }}</mat-icon>
                      </button>
                      <button
                        type="button"
                        (click)="toggleRead(msg)"
                        [disabled]="busy()"
                        [attr.aria-label]="msg.isUnread ? 'Mark as read' : 'Mark as unread'"
                        class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        <mat-icon class="!h-5 !w-5 !text-[18px] leading-5">{{ msg.isUnread ? 'mark_email_read' : 'mark_email_unread' }}</mat-icon>
                      </button>
                      @if (activeFolder() === 'TRASH') {
                        <button
                          type="button"
                          (click)="requestUntrash(msg)"
                          [disabled]="busy()"
                          aria-label="Restore message from Trash"
                          class="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/50"
                        >
                          <mat-icon class="!h-5 !w-5 !text-[18px] leading-5">restore_from_trash</mat-icon>
                        </button>
                        <button
                          type="button"
                          (click)="requestPermanentDelete(msg)"
                          [disabled]="busy()"
                          aria-label="Delete message permanently"
                          class="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                        >
                          <mat-icon class="!h-5 !w-5 !text-[18px] leading-5">delete_forever</mat-icon>
                        </button>
                      } @else {
                        <button
                          type="button"
                          (click)="requestArchive(msg)"
                          [disabled]="busy()"
                          aria-label="Archive message"
                          class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          <mat-icon class="!h-5 !w-5 !text-[18px] leading-5">archive</mat-icon>
                        </button>
                        <button
                          type="button"
                          (click)="requestTrash(msg)"
                          [disabled]="busy()"
                          aria-label="Move message to Trash"
                          class="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                        >
                          <mat-icon class="!h-5 !w-5 !text-[18px] leading-5">delete_outline</mat-icon>
                        </button>
                      }
                    </div>
                  </div>
                </div>
                <div class="flex-1 overflow-auto p-5">
                  <pre class="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-slate-800 dark:text-zinc-200">{{ selectedBody() }}</pre>
                </div>
              } @else {
                <div class="flex flex-1 flex-col items-center justify-center p-10 text-center">
                  <mat-icon class="!h-12 !w-12 !text-[48px] leading-12 text-slate-300 dark:text-zinc-600">email</mat-icon>
                  <h2 class="mt-3 text-base font-semibold">Select a message to read</h2>
                  <p class="mt-1 max-w-xs text-xs text-slate-500 dark:text-zinc-400">
                    Choose an email from the list or click Compose to draft a new message.
                  </p>
                </div>
              }
            </section>
          </div>
        }
      </main>

      <!-- Compose Modal -->
      @if (showComposeModal()) {
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="compose-modal-title">
          <div class="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <div class="flex items-center justify-between gap-2">
              <h2 id="compose-modal-title" class="text-base font-semibold">Compose Email</h2>
              <button
                type="button"
                (click)="insertOltSummary()"
                class="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200"
              >
                Insert OLT Summary
              </button>
            </div>
            <div class="mt-4 space-y-3">
              <div>
                <label for="gmail-to" class="mb-1 block text-xs font-medium">To</label>
                <input
                  id="gmail-to"
                  type="text"
                  [value]="composeTo()"
                  (input)="composeTo.set($any($event.target).value)"
                  placeholder="recipient@example.com"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-rose-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </div>
              <div>
                <label for="gmail-cc" class="mb-1 block text-xs font-medium">Cc (optional)</label>
                <input
                  id="gmail-cc"
                  type="text"
                  [value]="composeCc()"
                  (input)="composeCc.set($any($event.target).value)"
                  placeholder="team@example.com"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-rose-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </div>
              <div>
                <label for="gmail-subject" class="mb-1 block text-xs font-medium">Subject</label>
                <input
                  id="gmail-subject"
                  type="text"
                  [value]="composeSubject()"
                  (input)="composeSubject.set($any($event.target).value)"
                  placeholder="OLT Network Status Update"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-rose-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
              </div>
              <div>
                <label for="gmail-body" class="mb-1 block text-xs font-medium">Message</label>
                <textarea
                  id="gmail-body"
                  rows="7"
                  [value]="composeBody()"
                  (input)="composeBody.set($any($event.target).value)"
                  class="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm focus:border-rose-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                ></textarea>
              </div>
              @if (composeError()) {
                <p role="alert" class="text-xs font-medium text-rose-600 dark:text-rose-400">
                  {{ composeError() }}
                </p>
              }
            </div>
            <div class="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" (click)="showComposeModal.set(false)" class="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 dark:border-zinc-700 dark:text-zinc-300">
                Cancel
              </button>
              <button type="button" (click)="requestSaveDraft()" [disabled]="busy()" class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100">
                Save Draft
              </button>
              <button type="button" (click)="requestSendEmail()" [disabled]="busy()" class="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60">
                Send Email
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Explicit Confirmation Dialog -->
      @if (pendingConfirm(); as confirm) {
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="gmail-confirm-title">
          <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 id="gmail-confirm-title" class="text-base font-semibold">{{ confirm.title }}</h2>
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
export class GmailComponent {
  private readonly platformId = inject(PLATFORM_ID);
  readonly auth = inject(AuthenticationService);
  private readonly gmail = inject(GmailService);
  private readonly oltData = inject(OltDataService);

  readonly folders = GMAIL_FOLDERS;
  readonly needsAuth = computed(() => !this.auth.hasAccessToken());
  readonly authNotice = signal<string | null>(null);
  readonly statusMessage = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);

  readonly profile = signal<GmailProfileResource | null>(null);
  readonly labels = signal<GmailLabelResource[]>([]);
  readonly inboxUnread = computed(
    () => this.labels().find((l) => l.id === 'INBOX')?.messagesUnread ?? 0,
  );

  readonly activeFolder = signal<GmailFolder>('INBOX');
  readonly activeFolderLabel = computed(
    () => GMAIL_FOLDERS.find((f) => f.id === this.activeFolder())?.label ?? 'Inbox',
  );
  readonly searchInput = signal('');
  readonly activeQuery = signal('');

  readonly messages = signal<GmailMessageSummary[]>([]);
  readonly nextPageToken = signal<string | undefined>(undefined);
  readonly selectedSummary = signal<GmailMessageSummary | null>(null);
  readonly selectedMessage = signal<GmailMessageResource | null>(null);
  readonly selectedBody = computed(() => extractMessagePlainText(this.selectedMessage()));

  readonly loadingList = signal(false);
  readonly loadingMore = signal(false);
  readonly loadingMessage = signal(false);
  readonly busy = signal(false);

  // Compose modal state
  readonly showComposeModal = signal(false);
  readonly composeTo = signal('');
  readonly composeCc = signal('');
  readonly composeSubject = signal('');
  readonly composeBody = signal('');
  readonly composeError = signal<string | null>(null);
  readonly pendingConfirm = signal<PendingGmailConfirm | null>(null);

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
            void this.loadInitial();
          });
        } else if (!token) {
          this.initializedForToken = null;
          untracked(() => {
            this.profile.set(null);
            this.labels.set([]);
            this.messages.set([]);
            this.selectedSummary.set(null);
            this.selectedMessage.set(null);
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
          'Google Sign-In completed without a Gmail access token. Please sign in again to grant access.',
        );
      }
    } catch (err) {
      this.authNotice.set(err instanceof Error ? err.message : 'Unable to connect with Google.');
    }
  }

  async signOut(): Promise<void> {
    this.pendingConfirm.set(null);
    this.showComposeModal.set(false);
    await this.auth.signOut();
  }

  private async loadInitial(): Promise<void> {
    await Promise.all([this.loadMeta(), this.loadMessages()]);
  }

  private async loadMeta(): Promise<void> {
    try {
      const [profile, labels] = await Promise.all([
        this.gmail.getProfile(),
        this.gmail.listLabels(),
      ]);
      this.profile.set(profile);
      this.labels.set(labels);
    } catch (err) {
      this.handleError(err);
    }
  }

  async loadMessages(): Promise<void> {
    if (this.needsAuth()) return;
    this.loadingList.set(true);
    this.errorMessage.set(null);
    try {
      const result = await this.gmail.listMessages({
        folder: this.activeFolder(),
        query: this.activeQuery(),
      });
      this.messages.set(result.messages);
      this.nextPageToken.set(result.nextPageToken);
    } catch (err) {
      this.handleError(err);
    } finally {
      this.loadingList.set(false);
    }
  }

  async loadMore(): Promise<void> {
    const token = this.nextPageToken();
    if (!token || this.loadingMore()) return;
    this.loadingMore.set(true);
    try {
      const result = await this.gmail.listMessages({
        folder: this.activeFolder(),
        query: this.activeQuery(),
        pageToken: token,
      });
      this.messages.update((prev) => [...prev, ...result.messages]);
      this.nextPageToken.set(result.nextPageToken);
    } catch (err) {
      this.handleError(err);
    } finally {
      this.loadingMore.set(false);
    }
  }

  selectFolder(folder: GmailFolder): void {
    this.activeFolder.set(folder);
    this.selectedSummary.set(null);
    this.selectedMessage.set(null);
    this.searchInput.set('');
    this.activeQuery.set('');
    void this.loadMessages();
  }

  applySearch(event: Event): void {
    event.preventDefault();
    this.activeQuery.set(this.searchInput().trim());
    void this.loadMessages();
  }

  async selectMessage(summary: GmailMessageSummary): Promise<void> {
    this.selectedSummary.set(summary);
    this.loadingMessage.set(true);
    try {
      const full = await this.gmail.getMessage(summary.id);
      this.selectedMessage.set(full);
      this.selectedSummary.set(summarizeGmailMessage(full));
    } catch (err) {
      this.handleError(err);
    } finally {
      this.loadingMessage.set(false);
    }
  }

  async toggleStar(msg: GmailMessageSummary): Promise<void> {
    this.busy.set(true);
    try {
      const add = msg.isStarred ? [] : ['STARRED'];
      const remove = msg.isStarred ? ['STARRED'] : [];
      await this.gmail.modifyLabels(msg.id, add, remove);
      const updated: GmailMessageSummary = { ...msg, isStarred: !msg.isStarred };
      this.selectedSummary.set(updated);
      this.messages.update((list) => list.map((m) => (m.id === msg.id ? updated : m)));
    } catch (err) {
      this.handleError(err);
    } finally {
      this.busy.set(false);
    }
  }

  async toggleRead(msg: GmailMessageSummary): Promise<void> {
    this.busy.set(true);
    try {
      const add = msg.isUnread ? [] : ['UNREAD'];
      const remove = msg.isUnread ? ['UNREAD'] : [];
      await this.gmail.modifyLabels(msg.id, add, remove);
      const updated: GmailMessageSummary = { ...msg, isUnread: !msg.isUnread };
      this.selectedSummary.set(updated);
      this.messages.update((list) => list.map((m) => (m.id === msg.id ? updated : m)));
      void this.loadMeta();
    } catch (err) {
      this.handleError(err);
    } finally {
      this.busy.set(false);
    }
  }

  requestArchive(msg: GmailMessageSummary): void {
    this.pendingConfirm.set({
      title: 'Archive Message',
      message: `Archive "${msg.subject}" and remove it from Inbox?`,
      confirmLabel: 'Archive',
      tone: 'primary',
      run: async () => {
        await this.gmail.modifyLabels(msg.id, [], ['INBOX']);
        this.messages.update((list) => list.filter((m) => m.id !== msg.id));
        this.selectedSummary.set(null);
        this.selectedMessage.set(null);
        this.statusMessage.set(`Archived "${msg.subject}".`);
      },
    });
  }

  requestTrash(msg: GmailMessageSummary): void {
    this.pendingConfirm.set({
      title: 'Move Message to Trash',
      message: `Move "${msg.subject}" to Gmail Trash?`,
      confirmLabel: 'Move to Trash',
      tone: 'danger',
      run: async () => {
        await this.gmail.trashMessage(msg.id);
        this.messages.update((list) => list.filter((m) => m.id !== msg.id));
        this.selectedSummary.set(null);
        this.selectedMessage.set(null);
        this.statusMessage.set(`Moved "${msg.subject}" to Trash.`);
      },
    });
  }

  requestUntrash(msg: GmailMessageSummary): void {
    this.pendingConfirm.set({
      title: 'Restore Message',
      message: `Restore "${msg.subject}" from Gmail Trash?`,
      confirmLabel: 'Restore',
      tone: 'primary',
      run: async () => {
        await this.gmail.untrashMessage(msg.id);
        this.messages.update((list) => list.filter((m) => m.id !== msg.id));
        this.selectedSummary.set(null);
        this.selectedMessage.set(null);
        this.statusMessage.set(`Restored "${msg.subject}".`);
      },
    });
  }

  requestPermanentDelete(msg: GmailMessageSummary): void {
    this.pendingConfirm.set({
      title: 'Delete Message Permanently',
      message: `Permanently delete "${msg.subject}"? This cannot be undone.`,
      confirmLabel: 'Delete Permanently',
      tone: 'danger',
      run: async () => {
        await this.gmail.deleteMessagePermanently(msg.id);
        this.messages.update((list) => list.filter((m) => m.id !== msg.id));
        this.selectedSummary.set(null);
        this.selectedMessage.set(null);
        this.statusMessage.set(`Permanently deleted "${msg.subject}".`);
      },
    });
  }

  openCompose(): void {
    this.composeTo.set('');
    this.composeCc.set('');
    this.composeSubject.set('');
    this.composeBody.set('');
    this.composeError.set(null);
    this.showComposeModal.set(true);
  }

  insertOltSummary(): void {
    const summary = [
      `OLT Operations Snapshot (${new Date().toISOString()})`,
      `OLTs online: ${this.oltData.onlineOltCount()} / ${this.oltData.olts().length}`,
      `OLTs offline: ${this.oltData.offlineOltCount()}`,
      `ONUs online: ${this.oltData.onlineOnuCount()} / ${this.oltData.onus().length}`,
      `ONUs offline: ${this.oltData.offlineOnuCount()}`,
    ].join('\n');
    this.composeBody.update((prev) => (prev.trim() ? `${prev}\n\n${summary}` : summary));
    if (!this.composeSubject().trim()) {
      this.composeSubject.set('OLT Operations Status Summary');
    }
  }

  requestSaveDraft(): void {
    this.composeError.set(null);
    const to = this.composeTo().trim();
    const cc = this.composeCc().trim();
    if (to && !isValidEmailRecipientList(to)) {
      this.composeError.set('Enter valid recipient email address(es) in To.');
      return;
    }
    if (cc && !isValidEmailRecipientList(cc)) {
      this.composeError.set('Enter valid email address(es) in Cc.');
      return;
    }
    const payload = {
      to,
      cc: cc || undefined,
      subject: this.composeSubject().trim() || '(No subject)',
      body: this.composeBody(),
    };
    this.showComposeModal.set(false);
    this.pendingConfirm.set({
      title: 'Save Gmail Draft',
      message: `Save "${payload.subject}" as a draft in Gmail?`,
      confirmLabel: 'Save Draft',
      tone: 'primary',
      run: async () => {
        await this.gmail.createDraft(payload);
        this.statusMessage.set(`Saved draft "${payload.subject}" in Gmail.`);
        if (this.activeFolder() === 'DRAFT') {
          await this.loadMessages();
        }
      },
    });
  }

  requestSendEmail(): void {
    this.composeError.set(null);
    const to = this.composeTo().trim();
    const cc = this.composeCc().trim();
    if (!isValidEmailRecipientList(to)) {
      this.composeError.set('Enter at least one valid recipient email address in To.');
      return;
    }
    if (cc && !isValidEmailRecipientList(cc)) {
      this.composeError.set('Enter valid email address(es) in Cc.');
      return;
    }
    const payload = {
      to,
      cc: cc || undefined,
      subject: this.composeSubject().trim() || '(No subject)',
      body: this.composeBody(),
    };
    this.showComposeModal.set(false);
    this.pendingConfirm.set({
      title: 'Send Email via Gmail',
      message: `Send "${payload.subject}" to ${payload.to}${payload.cc ? ` (Cc: ${payload.cc})` : ''}?`,
      confirmLabel: 'Send Email',
      tone: 'primary',
      run: async () => {
        await this.gmail.sendEmail(payload);
        this.statusMessage.set(`Sent "${payload.subject}" to ${payload.to}.`);
        if (this.activeFolder() === 'SENT') {
          await this.loadMessages();
        }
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
    if (err instanceof GmailUnauthorizedError) {
      this.authNotice.set(err.message);
      this.errorMessage.set(null);
      return;
    }
    this.errorMessage.set(err instanceof Error ? err.message : 'Gmail request failed.');
  }

  formatDate(ms: number): string {
    if (!ms || !Number.isFinite(ms)) return '';
    return new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  }
}
