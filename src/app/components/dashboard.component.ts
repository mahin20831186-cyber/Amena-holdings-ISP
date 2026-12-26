import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { Subscription } from 'rxjs';
import {
  Unsubscribe,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AuthenticationService,
  DEVELOPER_ADMIN_EMAILS,
  LicenseStatus,
  UserLicenseRecord,
  evaluateLicenseStatus,
  isDeveloperAdminEmail,
} from '../authentication.service';
import {
  OperationType,
  getFirebaseClient,
  handleFirestoreError,
  sanitizeId,
  truncStr,
} from '../firebase';
import { HubDeviceRecord, OltDataService, OltDeviceStatus } from '../olt-data.service';
import { PwaInstallButtonComponent } from './pwa-install-button.component';

export interface SystemAlertItem {
  id: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical';
  acknowledged: boolean;
  time: number;
}

export interface OltConnectionErrorEntry {
  ts: number;
  host: string;
  brand: string;
  protocol: string;
  action: string;
  error: string;
}

type DashboardSectionId = 'metrics' | 'license' | 'operations' | 'onus' | 'admin' | 'olt-log';

interface CombinedOltRow {
  kind: 'olt' | 'device';
  id: string;
  orderKey: string;
  name: string;
  brand: string;
  host: string;
  port: string;
  protocolOrMode: string;
  statusText: string;
  statusTone: 'online' | 'offline' | 'unknown';
}

interface ActivePointerDrag {
  scope: 'section' | 'olt';
  key: string;
  pointerId: number;
  startY: number;
  lastY: number;
  moved: boolean;
}

const DEFAULT_SECTION_ORDER: DashboardSectionId[] = [
  'metrics',
  'license',
  'operations',
  'onus',
  'admin',
  'olt-log',
];

const SECTION_ORDER_KEY = 'ah_dash_section_order_v1';
const OLT_ORDER_KEY = 'ah_dash_olt_order_v1';

const SUPPORTED_OLT_BRANDS = [
  'BD PON',
  'V-SOL',
  'C-DATA',
  'Corelink',
  'DBcone',
  'MikroTik',
  'Huawei',
  'ZTE',
  'Generic',
];

function buildLicenseId(uid: string): string {
  const cleaned = sanitizeId(uid, 'USR').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return sanitizeId(`LIC_${cleaned.slice(0, 12)}`, 'LIC_USER');
}

export function moveVisibleSectionInOrder(
  order: readonly DashboardSectionId[],
  id: DashboardSectionId,
  dir: -1 | 1,
  includeAdmin: boolean,
): DashboardSectionId[] {
  const list = [...order];
  const visible = list.filter((sec) => sec !== 'admin' || includeAdmin);
  const vIdx = visible.indexOf(id);
  const vTarget = vIdx + dir;
  if (vIdx === -1 || vTarget < 0 || vTarget >= visible.length) {
    return list;
  }
  const targetId = visible[vTarget];
  const idxA = list.indexOf(id);
  const idxB = list.indexOf(targetId);
  if (idxA === -1 || idxB === -1) return list;
  [list[idxA], list[idxB]] = [list[idxB], list[idxA]];
  return list;
}

export function moveOrderKeyInList(
  keys: readonly string[],
  orderKey: string,
  dir: -1 | 1,
): string[] {
  const list = [...keys];
  const idx = list.indexOf(orderKey);
  const target = idx + dir;
  if (idx === -1 || target < 0 || target >= list.length) {
    return list;
  }
  [list[idx], list[target]] = [list[target], list[idx]];
  return list;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-dashboard',
  imports: [MatIconModule, RouterLink, PwaInstallButtonComponent],
  template: `
    <div class="min-h-dvh bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header class="sticky top-0 z-20 border-b border-black/5 bg-white/95 backdrop-blur dark:border-white/10 dark:bg-zinc-900/95">
        <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div class="flex items-center gap-3">
            <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-600 text-white shadow-sm">
              <mat-icon>router</mat-icon>
            </div>
            <div>
              <h1 class="text-lg font-bold tracking-tight">OLT Operations Dashboard</h1>
              <p class="text-xs text-slate-500 dark:text-zinc-400">
                Amena Holdings · Real-time OLT reachability, active ONUs, and license control
              </p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              (click)="resetSectionOrder()"
              class="touch-manipulation inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
              title="Reset Dashboard Layout Order"
            >
              <mat-icon class="text-sm">restart_alt</mat-icon>
              <span>Reset Layout</span>
            </button>
            <a
              routerLink="/"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <mat-icon class="text-base">hub</mat-icon>
              <span>OLT Hub</span>
            </a>
            <a
              routerLink="/drive"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-sm font-medium text-sky-800 shadow-sm transition hover:bg-sky-100 dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-200 dark:hover:bg-sky-950/80"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">cloud</mat-icon>
              <span>Drive</span>
            </a>
            <a
              routerLink="/docs"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-sm font-medium text-indigo-800 shadow-sm transition hover:bg-indigo-100 dark:border-indigo-800/60 dark:bg-indigo-950/50 dark:text-indigo-200 dark:hover:bg-indigo-950/80"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">description</mat-icon>
              <span>Docs</span>
            </a>
            <a
              routerLink="/gmail"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm font-medium text-rose-800 shadow-sm transition hover:bg-rose-100 dark:border-rose-800/60 dark:bg-rose-950/50 dark:text-rose-200 dark:hover:bg-rose-950/80"
            >
              <mat-icon class="!h-4 !w-4 shrink-0 !text-[18px] leading-4">mail</mat-icon>
              <span>Gmail</span>
            </a>
            <app-pwa-install-button />
            <a
              routerLink="/analytics"
              class="touch-manipulation inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-emerald-700"
            >
              <mat-icon class="text-base">analytics</mat-icon>
              <span>Analytics</span>
            </a>
          </div>
        </div>
      </header>

      <main class="mx-auto max-w-6xl space-y-6 px-4 py-6 pb-16 sm:px-6">
        @if (oltData.error() || alertsError()) {
          <div class="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/50 dark:text-rose-200" role="alert">
            <div class="flex items-center gap-2">
              <mat-icon class="text-base text-rose-600 dark:text-rose-400">error_outline</mat-icon>
              <span>{{ oltData.error() || alertsError() }}</span>
            </div>
            <button
              type="button"
              (click)="clearSyncErrors()"
              class="rounded-lg border border-rose-300 bg-white/80 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-white dark:border-rose-700 dark:bg-zinc-900 dark:text-rose-200"
            >
              Dismiss
            </button>
          </div>
        }
        @for (sectionId of sectionOrder(); track sectionId) {
          @if (sectionId === 'metrics') {
            <section
              [attr.data-drag-section]="'metrics'"
              class="relative touch-pan-y transition-shadow"
              [class.ring-2]="draggingKey() === 'sec:metrics'"
              [class.ring-sky-500]="draggingKey() === 'sec:metrics'"
              [class.rounded-2xl]="draggingKey() === 'sec:metrics'"
              [class.shadow-lg]="draggingKey() === 'sec:metrics'"
            >
              <div class="mb-2 flex items-center justify-between">
                <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  <button
                    type="button"
                    aria-label="Drag Core Metrics section"
                    (pointerdown)="startPointerDrag($event, 'section', 'metrics')"
                    class="touch-none inline-flex h-8 w-8 cursor-grab select-none items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
                    title="Drag up or down to reorder"
                  >
                    <mat-icon class="text-base">drag_indicator</mat-icon>
                  </button>
                  <span>Live Network Overview</span>
                </div>
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    [disabled]="isSectionFirst('metrics')"
                    (click)="moveSection('metrics', -1)"
                    class="touch-manipulation rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                    title="Move section up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionLast('metrics')"
                    (click)="moveSection('metrics', 1)"
                    class="touch-manipulation rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                    title="Move section down"
                  >
                    ↓
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div class="rounded-2xl border border-black/5 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900">
                  <div class="flex items-center justify-between text-slate-500 dark:text-zinc-400">
                    <span class="text-xs font-semibold uppercase tracking-wider">Active ONUs</span>
                    <mat-icon class="text-emerald-600">check_circle</mat-icon>
                  </div>
                  <div class="mt-3 text-3xl font-bold tabular-nums">{{ oltData.onlineOnuCount() }}</div>
                  <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                    {{ oltData.offlineOnuCount() }} offline · {{ oltData.onus().length }} total tracked
                  </p>
                </div>

                <div class="rounded-2xl border border-black/5 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900">
                  <div class="flex items-center justify-between text-slate-500 dark:text-zinc-400">
                    <span class="text-xs font-semibold uppercase tracking-wider">OLT Online</span>
                    <mat-icon class="text-sky-600">dns</mat-icon>
                  </div>
                  <div class="mt-3 text-3xl font-bold tabular-nums">{{ oltData.onlineOltCount() }}</div>
                  <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                    {{ oltData.offlineOltCount() }} offline · {{ oltData.totalDeviceCount() }} registered devices
                  </p>
                </div>

                <div class="rounded-2xl border border-black/5 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900">
                  <div class="flex items-center justify-between text-slate-500 dark:text-zinc-400">
                    <span class="text-xs font-semibold uppercase tracking-wider">System Alerts</span>
                    <mat-icon class="text-amber-600">notifications_active</mat-icon>
                  </div>
                  <div class="mt-3 text-3xl font-bold tabular-nums">{{ openAlertCount() }}</div>
                  <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                    {{ alerts().length }} total alerts recorded
                  </p>
                </div>

                <div class="rounded-2xl border border-black/5 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900">
                  <div class="flex items-center justify-between text-slate-500 dark:text-zinc-400">
                    <span class="text-xs font-semibold uppercase tracking-wider">Account Sync</span>
                    <mat-icon class="text-indigo-600">verified_user</mat-icon>
                  </div>
                  <div class="mt-3 truncate text-lg font-semibold">
                    {{ signedInEmail() || 'Sign in required' }}
                  </div>
                  <p class="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                    @if (auth.isAuthenticated()) {
                      License: <span class="font-semibold">{{ currentLicenseStatus() }}</span>
                    } @else {
                      Sign in with Google to sync OLT data
                    }
                  </p>
                  <div class="mt-3 flex flex-wrap gap-2">
                    @if (auth.isAuthenticated()) {
                      <button
                        type="button"
                        (click)="signOut()"
                        [disabled]="auth.loading()"
                        class="touch-manipulation inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <mat-icon class="text-sm">logout</mat-icon>
                        <span>{{ auth.loading() ? 'Signing out...' : 'Sign out' }}</span>
                      </button>
                    } @else {
                      <button
                        type="button"
                        (click)="signIn()"
                        [disabled]="auth.loading()"
                        class="touch-manipulation inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60"
                      >
                        <mat-icon class="text-sm">login</mat-icon>
                        <span>{{ auth.loading() ? 'Connecting...' : 'Sign in with Google' }}</span>
                      </button>
                    }
                  </div>
                  @if (auth.error(); as authErr) {
                    <p class="mt-2 text-xs font-medium text-rose-600 dark:text-rose-400">{{ authErr }}</p>
                  }
                </div>
              </div>
            </section>
          }

          @if (sectionId === 'license') {
            <section
              [attr.data-drag-section]="'license'"
              class="touch-pan-y rounded-2xl border border-black/5 bg-white p-5 shadow-sm transition-shadow dark:border-white/10 dark:bg-zinc-900"
              [class.ring-2]="draggingKey() === 'sec:license'"
              [class.ring-sky-500]="draggingKey() === 'sec:license'"
              [class.shadow-lg]="draggingKey() === 'sec:license'"
            >
              <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-2.5">
                  <button
                    type="button"
                    aria-label="Drag License Card section"
                    (pointerdown)="startPointerDrag($event, 'section', 'license')"
                    class="touch-none inline-flex h-8 w-8 cursor-grab select-none items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
                    title="Drag up or down to reorder"
                  >
                    <mat-icon class="text-base">drag_indicator</mat-icon>
                  </button>
                  <div>
                    <h2 class="text-base font-semibold">License Card & Google Account</h2>
                    <p class="text-xs text-slate-500 dark:text-zinc-400">
                      @if (auth.isDeveloperAdmin()) {
                        Developer / Administrator Account · Permanent ACTIVE
                      } @else {
                        Verified Google identity, license ID, and administrator approval status
                      }
                    </p>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <span
                    class="rounded-md px-2.5 py-1 text-xs font-bold uppercase tracking-wide"
                    [class.bg-emerald-100]="currentLicenseStatus() === 'ACTIVE'"
                    [class.text-emerald-800]="currentLicenseStatus() === 'ACTIVE'"
                    [class.bg-amber-100]="currentLicenseStatus() === 'PENDING' || currentLicenseStatus() === 'INACTIVE'"
                    [class.text-amber-800]="currentLicenseStatus() === 'PENDING' || currentLicenseStatus() === 'INACTIVE'"
                    [class.bg-rose-100]="currentLicenseStatus() === 'DEACTIVATED' || currentLicenseStatus() === 'EXPIRED'"
                    [class.text-rose-800]="currentLicenseStatus() === 'DEACTIVATED' || currentLicenseStatus() === 'EXPIRED'"
                  >
                    {{ currentLicenseStatus() }}
                  </span>
                  <button
                    type="button"
                    (click)="refreshSelfLicense()"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Refresh
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionFirst('license')"
                    (click)="moveSection('license', -1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionLast('license')"
                    (click)="moveSection('license', 1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section down"
                  >
                    ↓
                  </button>
                </div>
              </div>

              @if (!auth.isAuthenticated()) {
                <div class="rounded-xl border border-dashed border-slate-200 p-5 text-sm text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                  Sign in with Google to inspect your License ID, Google UID, and activation status.
                </div>
              } @else {
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <div class="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                    <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Account Name</div>
                    <div class="mt-1 truncate text-sm font-semibold">{{ selfLicense()?.displayName || auth.displayName() || 'Operator' }}</div>
                  </div>
                  <div class="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                    <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Google Email</div>
                    <div class="mt-1 truncate text-sm font-semibold">{{ selfLicense()?.email || auth.email() || '-' }}</div>
                  </div>
                  <div class="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                    <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Google UID</div>
                    <div class="mt-1 truncate font-mono text-xs">{{ auth.uid() || '-' }}</div>
                  </div>
                  <div class="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                    <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">License ID</div>
                    <div class="mt-1 truncate font-mono text-xs font-semibold">{{ selfLicense()?.licenseId || (auth.isDeveloperAdmin() ? 'DEV_ADMIN_PERMANENT' : buildLid(auth.uid() || '')) }}</div>
                  </div>
                  <div class="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                    <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Activation Date</div>
                    <div class="mt-1 text-xs font-medium">{{ formatDateDisplay(selfLicense()?.activationDate) }}</div>
                  </div>
                  <div class="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                    <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Expiry Date</div>
                    <div class="mt-1 text-xs font-medium">
                      @if (auth.isDeveloperAdmin() || selfLicense()?.permanent) {
                        Permanent (Never Expires)
                      } @else {
                        {{ formatDateDisplay(selfLicense()?.expiryDate || selfLicense()?.expires) }}
                      }
                    </div>
                  </div>
                </div>
              }
            </section>
          }

          @if (sectionId === 'operations') {
            <section
              [attr.data-drag-section]="'operations'"
              class="touch-pan-y transition-shadow"
              [class.ring-2]="draggingKey() === 'sec:operations'"
              [class.ring-sky-500]="draggingKey() === 'sec:operations'"
              [class.rounded-2xl]="draggingKey() === 'sec:operations'"
              [class.shadow-lg]="draggingKey() === 'sec:operations'"
            >
              <div class="mb-2 flex items-center justify-between">
                <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  <button
                    type="button"
                    aria-label="Drag OLT Hardware and Alerts section"
                    (pointerdown)="startPointerDrag($event, 'section', 'operations')"
                    class="touch-none inline-flex h-8 w-8 cursor-grab select-none items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
                    title="Drag up or down to reorder"
                  >
                    <mat-icon class="text-base">drag_indicator</mat-icon>
                  </button>
                  <span>OLT Devices & Operational Alerts</span>
                </div>
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    [disabled]="isSectionFirst('operations')"
                    (click)="moveSection('operations', -1)"
                    class="touch-manipulation rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                    title="Move section up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionLast('operations')"
                    (click)="moveSection('operations', 1)"
                    class="touch-manipulation rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                    title="Move section down"
                  >
                    ↓
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <!-- OLT Status & Inline Editor -->
                <div class="rounded-2xl border border-black/5 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900">
                  <div class="mb-4 flex items-center justify-between gap-2">
                    <div>
                      <h2 class="text-base font-semibold">OLT Hardware Status</h2>
                      <p class="text-xs text-slate-500 dark:text-zinc-400">Drag handle to reorder OLTs · Edit, Save, or Delete</p>
                    </div>
                    <mat-icon class="text-slate-400">settings_ethernet</mat-icon>
                  </div>

                  @if (actionMessage(); as msg) {
                    <div class="mb-3 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-medium text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200">
                      {{ msg }}
                    </div>
                  }

                  @if (orderedOltRows().length === 0) {
                    <div class="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                      No synced OLT devices yet. Sign in with Google and add an OLT device inside OLT Hub.
                    </div>
                  } @else {
                    <div class="divide-y divide-slate-100 dark:divide-zinc-800">
                      @for (row of orderedOltRows(); track row.orderKey) {
                        <div
                          [attr.data-drag-olt]="row.orderKey"
                          class="touch-pan-y rounded-xl py-3 transition-colors"
                          [class.bg-sky-50/70]="draggingKey() === 'olt:' + row.orderKey"
                          [class.ring-1]="draggingKey() === 'olt:' + row.orderKey"
                          [class.ring-sky-400]="draggingKey() === 'olt:' + row.orderKey"
                          [class.dark:bg-sky-950/30]="draggingKey() === 'olt:' + row.orderKey"
                        >
                          @if (editingOltKey() === row.orderKey) {
                            <div class="space-y-2 rounded-xl border border-sky-200 bg-slate-50 p-3 dark:border-sky-900/50 dark:bg-zinc-950">
                              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <label class="text-xs font-medium">
                                  OLT Name
                                  <input
                                    type="text"
                                    [value]="editDraft().name"
                                    (input)="updateEditField('name', $any($event.target).value)"
                                    class="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                                  />
                                </label>
                                <label class="text-xs font-medium">
                                  Brand
                                  <select
                                    [value]="editDraft().brand"
                                    (change)="updateEditField('brand', $any($event.target).value)"
                                    class="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                                  >
                                    @for (b of supportedBrands; track b) {
                                      <option [value]="b">{{ b }}</option>
                                    }
                                  </select>
                                </label>
                                <label class="text-xs font-medium">
                                  IP / Host
                                  <input
                                    type="text"
                                    [value]="editDraft().host"
                                    (input)="updateEditField('host', $any($event.target).value)"
                                    class="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                                  />
                                </label>
                                <label class="text-xs font-medium">
                                  Port
                                  <input
                                    type="text"
                                    [value]="editDraft().port"
                                    (input)="updateEditField('port', $any($event.target).value)"
                                    class="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                                  />
                                </label>
                              </div>
                              <div class="flex flex-wrap justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  (click)="cancelEditOlt()"
                                  class="touch-manipulation rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  [disabled]="busyAction()"
                                  (click)="saveEditOlt(row)"
                                  class="touch-manipulation rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                                >
                                  {{ busyAction() ? 'Saving...' : 'Save' }}
                                </button>
                              </div>
                            </div>
                          } @else {
                            <div class="flex items-center justify-between gap-2">
                              <div class="flex min-w-0 items-center gap-2">
                                <button
                                  type="button"
                                  aria-label="Reorder OLT"
                                  (pointerdown)="startPointerDrag($event, 'olt', row.orderKey)"
                                  class="touch-none inline-flex h-8 w-8 shrink-0 cursor-grab select-none items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
                                >
                                  <mat-icon class="text-sm">drag_indicator</mat-icon>
                                </button>
                                <div class="min-w-0">
                                  <p class="truncate text-sm font-semibold">{{ row.name }}</p>
                                  <p class="truncate text-xs text-slate-500 dark:text-zinc-400">
                                    {{ row.brand }} · {{ row.host }}{{ row.port ? ':' + row.port : '' }} · {{ row.protocolOrMode }} · {{ getOltOnuCount(row) }} ONUs
                                  </p>
                                </div>
                              </div>
                              <div class="flex shrink-0 items-center gap-1.5">
                                <span
                                  class="mr-1 text-xs font-semibold"
                                  [class.text-emerald-600]="row.statusTone === 'online'"
                                  [class.text-rose-600]="row.statusTone === 'offline'"
                                  [class.text-sky-600]="row.statusTone === 'unknown'"
                                >
                                  {{ row.statusText }}
                                </span>
                                <button
                                  type="button"
                                  [disabled]="isOltFirst(row.orderKey)"
                                  (click)="moveOltRow(row.orderKey, -1)"
                                  class="touch-manipulation rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                                  title="Move up"
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  [disabled]="isOltLast(row.orderKey)"
                                  (click)="moveOltRow(row.orderKey, 1)"
                                  class="touch-manipulation rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                                  title="Move down"
                                >
                                  ↓
                                </button>
                                <button
                                  type="button"
                                  (click)="beginEditOlt(row)"
                                  class="touch-manipulation rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                                >
                                  Edit
                                </button>
                                @if (confirmDeleteKey() === row.orderKey) {
                                  <button
                                    type="button"
                                    [disabled]="busyAction()"
                                    (click)="deleteOltRow(row)"
                                    class="touch-manipulation rounded-md bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    (click)="confirmDeleteKey.set(null)"
                                    class="touch-manipulation rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 dark:border-zinc-700 dark:text-zinc-300"
                                  >
                                    Cancel
                                  </button>
                                } @else {
                                  <button
                                    type="button"
                                    (click)="confirmDeleteKey.set(row.orderKey)"
                                    class="touch-manipulation rounded-md border border-rose-200 px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/30"
                                  >
                                    Delete
                                  </button>
                                }
                              </div>
                            </div>
                          }
                        </div>
                      }
                    </div>
                  }
                </div>

                <!-- Recent System Alerts -->
                <div class="rounded-2xl border border-black/5 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900">
                  <div class="mb-4 flex items-center justify-between">
                    <div>
                      <h2 class="text-base font-semibold">Recent System Alerts</h2>
                      <p class="text-xs text-slate-500 dark:text-zinc-400">Latest optical power, offline, and OLT warnings</p>
                    </div>
                    <mat-icon class="text-slate-400">warning_amber</mat-icon>
                  </div>

                  @if (alerts().length === 0) {
                    <div class="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                      No active system alerts recorded.
                    </div>
                  } @else {
                    <div class="divide-y divide-slate-100 dark:divide-zinc-800">
                      @for (alert of alerts().slice(0, 8); track alert.id) {
                        <div class="flex items-start justify-between gap-3 py-3">
                          <div class="min-w-0">
                            <p class="truncate text-sm font-semibold" [class.opacity-60]="alert.acknowledged">{{ alert.title }}</p>
                            <p class="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">{{ alert.message }}</p>
                          </div>
                          <div class="flex shrink-0 items-center gap-1.5">
                            <span
                              class="text-xs font-semibold uppercase"
                              [class.text-rose-600]="alert.severity === 'critical'"
                              [class.text-amber-600]="alert.severity === 'warning'"
                              [class.text-sky-600]="alert.severity === 'info'"
                            >
                              {{ alert.severity }}
                            </span>
                            <button
                              type="button"
                              (click)="toggleAcknowledgeAlert(alert)"
                              class="touch-manipulation rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-200"
                            >
                              {{ alert.acknowledged ? 'Reopen' : 'Ack' }}
                            </button>
                            <button
                              type="button"
                              (click)="deleteAlert(alert.id)"
                              class="touch-manipulation rounded-md border border-rose-200 px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      }
                    </div>
                  }
                </div>
              </div>
            </section>
          }

          @if (sectionId === 'onus') {
            <section
              [attr.data-drag-section]="'onus'"
              class="touch-pan-y rounded-2xl border border-black/5 bg-white p-5 shadow-sm transition-shadow dark:border-white/10 dark:bg-zinc-900"
              [class.ring-2]="draggingKey() === 'sec:onus'"
              [class.ring-sky-500]="draggingKey() === 'sec:onus'"
              [class.shadow-lg]="draggingKey() === 'sec:onus'"
            >
              <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-2.5">
                  <button
                    type="button"
                    aria-label="Drag ONU Telemetry section"
                    (pointerdown)="startPointerDrag($event, 'section', 'onus')"
                    class="touch-none inline-flex h-8 w-8 cursor-grab select-none items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
                    title="Drag up or down to reorder"
                  >
                    <mat-icon class="text-base">drag_indicator</mat-icon>
                  </button>
                  <div>
                    <h2 class="text-base font-semibold">Live ONU Optical Power & Distance Telemetry</h2>
                    <p class="text-xs text-slate-500 dark:text-zinc-400">
                      Live laser signal (RX/TX dBm), optical ranging distance, MAC addresses, and ONU deletion
                    </p>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <span class="rounded-lg bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 dark:bg-sky-950/50 dark:text-sky-300">
                    {{ filteredOnus().length }} / {{ oltData.onus().length }} ONUs
                  </span>
                  <button
                    type="button"
                    [disabled]="isSectionFirst('onus')"
                    (click)="moveSection('onus', -1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionLast('onus')"
                    (click)="moveSection('onus', 1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section down"
                  >
                    ↓
                  </button>
                </div>
              </div>

              <!-- Search & Filters -->
              <div class="mb-4 flex flex-wrap items-center gap-3">
                <input
                  type="search"
                  placeholder="Filter by ONU name, ID, MAC address, PON, or OLT..."
                  [value]="onuSearch()"
                  (input)="onuSearch.set($any($event.target).value)"
                  class="min-w-[240px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                />
                <select
                  [value]="onuStatusFilter()"
                  (change)="onuStatusFilter.set($any($event.target).value)"
                  class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                >
                  <option value="ALL">All Statuses ({{ oltData.onus().length }})</option>
                  <option value="online">Online Only ({{ oltData.onlineOnuCount() }})</option>
                  <option value="offline">Offline Only ({{ oltData.offlineOnuCount() }})</option>
                  <option value="warning">Low Optical Signal (&lt; -25 dBm)</option>
                </select>
              </div>

              @if (filteredOnus().length === 0) {
                <div class="rounded-xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                  @if (oltData.onus().length === 0) {
                    No live ONU telemetry synced yet. Open OLT Hub to connect your OLT and automatically pull live ONU optical signals and distances.
                  } @else {
                    No ONUs match your search or filter criteria.
                  }
                </div>
              } @else {
                <div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-zinc-800">
                  <table class="w-full text-left text-xs">
                    <thead class="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600 dark:border-zinc-800 dark:bg-zinc-800/60 dark:text-zinc-300">
                      <tr>
                        <th class="px-3.5 py-2.5">ONU / Client</th>
                        <th class="px-3.5 py-2.5">PON Port</th>
                        <th class="px-3.5 py-2.5">MAC / Serial</th>
                        <th class="px-3.5 py-2.5">Laser Signal (RX)</th>
                        <th class="px-3.5 py-2.5">Distance</th>
                        <th class="px-3.5 py-2.5">Status</th>
                        <th class="px-3.5 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100 dark:divide-zinc-800">
                      @for (onu of filteredOnus(); track onu.key) {
                        <tr class="hover:bg-slate-50/60 dark:hover:bg-zinc-800/40">
                          <td class="px-3.5 py-2.5">
                            <div class="font-semibold text-slate-800 dark:text-zinc-100">{{ onu.name || onu.onu_id }}</div>
                            <div class="text-[11px] text-slate-400 dark:text-zinc-500">{{ onu.olt || 'Default OLT' }} · ID: {{ onu.onu_id }}</div>
                          </td>
                          <td class="px-3.5 py-2.5 font-mono text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                            {{ onu.pon }}
                          </td>
                          <td class="px-3.5 py-2.5 font-mono text-[11px] text-slate-600 dark:text-zinc-300">
                            {{ onu.mac || 'N/A' }}
                          </td>
                          <td class="px-3.5 py-2.5">
                            @let health = getLaserClass(onu.rx);
                            <span class="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold" [class]="health.bg + ' ' + health.text">
                              <span>{{ formatLaserRx(onu.rx) }}</span>
                              <span class="text-[9px] font-normal uppercase opacity-75">({{ health.label }})</span>
                            </span>
                          </td>
                          <td class="px-3.5 py-2.5 font-mono text-[11px] font-semibold text-slate-700 dark:text-zinc-300">
                            {{ formatDistance(onu.distance) }}
                          </td>
                          <td class="px-3.5 py-2.5">
                            <span
                              class="inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                              [class.bg-emerald-100]="onu.status === 'online'"
                              [class.text-emerald-800]="onu.status === 'online'"
                              [class.dark:bg-emerald-950/60]="onu.status === 'online'"
                              [class.dark:text-emerald-300]="onu.status === 'online'"
                              [class.bg-rose-100]="onu.status === 'offline'"
                              [class.text-rose-800]="onu.status === 'offline'"
                              [class.dark:bg-rose-950/60]="onu.status === 'offline'"
                              [class.dark:text-rose-300]="onu.status === 'offline'"
                              [class.bg-slate-100]="onu.status === 'unknown'"
                              [class.text-slate-700]="onu.status === 'unknown'"
                            >
                              {{ onu.status }}
                            </span>
                          </td>
                          <td class="px-3.5 py-2.5 text-right">
                            @if (confirmDeleteOnuKey() === onu.key) {
                              <div class="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  [disabled]="busyAction()"
                                  (click)="deleteOnu(onu.key)"
                                  class="touch-manipulation rounded-md bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  (click)="confirmDeleteOnuKey.set(null)"
                                  class="touch-manipulation rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 dark:border-zinc-700 dark:text-zinc-300"
                                >
                                  Cancel
                                </button>
                              </div>
                            } @else {
                              <button
                                type="button"
                                (click)="confirmDeleteOnuKey.set(onu.key)"
                                class="touch-manipulation rounded-md border border-rose-200 px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/30"
                                title="Delete ONU record from database"
                              >
                                🗑️ Delete
                              </button>
                            }
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            </section>
          }

          @if (sectionId === 'admin' && auth.isDeveloperAdmin()) {
            <section
              [attr.data-drag-section]="'admin'"
              class="touch-pan-y rounded-2xl border border-amber-200/80 bg-white p-5 shadow-sm transition-shadow dark:border-amber-900/50 dark:bg-zinc-900"
              [class.ring-2]="draggingKey() === 'sec:admin'"
              [class.ring-sky-500]="draggingKey() === 'sec:admin'"
              [class.shadow-lg]="draggingKey() === 'sec:admin'"
            >
              <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-2.5">
                  <button
                    type="button"
                    aria-label="Drag Developer Admin License Management section"
                    (pointerdown)="startPointerDrag($event, 'section', 'admin')"
                    class="touch-none inline-flex h-8 w-8 cursor-grab select-none items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
                  >
                    <mat-icon class="text-base">drag_indicator</mat-icon>
                  </button>
                  <div>
                    <h2 class="text-base font-semibold">Developer Admin · License Management</h2>
                    <p class="text-xs text-slate-500 dark:text-zinc-400">
                      Approve, deactivate, revoke, and manage user expiry dates across all Google accounts
                    </p>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    (click)="loadAdminLicenses()"
                    [disabled]="adminLoading()"
                    class="touch-manipulation rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-700"
                  >
                    {{ adminLoading() ? 'Loading...' : 'Sync Users' }}
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionFirst('admin')"
                    (click)="moveSection('admin', -1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionLast('admin')"
                    (click)="moveSection('admin', 1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section down"
                  >
                    ↓
                  </button>
                </div>
              </div>

              <div class="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  type="search"
                  placeholder="Search email, name, UID, or License ID..."
                  [value]="adminSearch()"
                  (input)="adminSearch.set($any($event.target).value)"
                  class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                />
                <select
                  [value]="adminStatusFilter()"
                  (change)="adminStatusFilter.set($any($event.target).value)"
                  class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                >
                  <option value="ALL">All License Statuses</option>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="PENDING">PENDING</option>
                  <option value="INACTIVE">INACTIVE</option>
                  <option value="DEACTIVATED">DEACTIVATED</option>
                  <option value="EXPIRED">EXPIRED</option>
                </select>
                <div class="flex items-center gap-2">
                  <label for="admin-expiry-date" class="text-xs font-medium text-slate-500 whitespace-nowrap">Expiry Date:</label>
                  <input
                    id="admin-expiry-date"
                    type="date"
                    [value]="adminExpiryDate()"
                    (input)="adminExpiryDate.set($any($event.target).value)"
                    class="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </div>
              </div>

              @if (adminNotice(); as notice) {
                <p class="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
                  {{ notice }}
                </p>
              }

              @if (filteredAdminLicenses().length === 0) {
                <div class="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                  No matching Google account licenses found. Click Sync Users to refresh records.
                </div>
              } @else {
                <div class="divide-y divide-slate-100 dark:divide-zinc-800">
                  @for (lic of filteredAdminLicenses(); track lic.uid) {
                    <div class="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div class="min-w-0">
                        <div class="flex items-center gap-2">
                          <span class="truncate text-sm font-semibold">{{ lic.displayName || lic.email || lic.uid }}</span>
                          <span
                            class="rounded px-2 py-0.5 text-[10px] font-bold uppercase"
                            [class.bg-emerald-100]="lic.status === 'ACTIVE'"
                            [class.text-emerald-800]="lic.status === 'ACTIVE'"
                            [class.bg-amber-100]="lic.status === 'PENDING' || lic.status === 'INACTIVE'"
                            [class.text-amber-800]="lic.status === 'PENDING' || lic.status === 'INACTIVE'"
                            [class.bg-rose-100]="lic.status === 'DEACTIVATED' || lic.status === 'EXPIRED'"
                            [class.text-rose-800]="lic.status === 'DEACTIVATED' || lic.status === 'EXPIRED'"
                          >
                            {{ lic.status }}
                          </span>
                        </div>
                        <p class="truncate text-xs text-slate-500 dark:text-zinc-400">
                          {{ lic.email || 'no-email' }} · {{ lic.licenseId || buildLid(lic.uid) }} ·
                          {{ lic.permanent ? 'Permanent' : 'Exp: ' + formatDateDisplay(lic.expiryDate || lic.expires) }}
                        </p>
                      </div>

                      <div class="flex flex-wrap items-center gap-1.5">
                        @if (isDevAdminRecord(lic)) {
                          <span class="text-xs font-semibold text-emerald-600 dark:text-emerald-400">Permanent Admin</span>
                        } @else {
                          <button
                            type="button"
                            [disabled]="busyAction()"
                            (click)="applyAdminLicenseAction(lic, 'approve')"
                            class="touch-manipulation rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            [disabled]="busyAction()"
                            (click)="applyAdminLicenseAction(lic, 'set_expiry')"
                            class="touch-manipulation rounded-lg border border-sky-200 px-2.5 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-50 dark:border-sky-900/60 dark:text-sky-300"
                          >
                            Set Expiry
                          </button>
                          <button
                            type="button"
                            [disabled]="busyAction()"
                            (click)="applyAdminLicenseAction(lic, 'deactivate')"
                            class="touch-manipulation rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
                          >
                            Deactivate
                          </button>
                          <button
                            type="button"
                            [disabled]="busyAction()"
                            (click)="applyAdminLicenseAction(lic, 'revoke')"
                            class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-300"
                          >
                            Revoke
                          </button>
                        }
                      </div>
                    </div>
                  }
                </div>
              }
            </section>
          }

          @if (sectionId === 'olt-log') {
            <section
              [attr.data-drag-section]="'olt-log'"
              class="touch-pan-y rounded-2xl border border-black/5 bg-white p-5 shadow-sm transition-shadow dark:border-white/10 dark:bg-zinc-900"
              [class.ring-2]="draggingKey() === 'sec:olt-log'"
              [class.ring-sky-500]="draggingKey() === 'sec:olt-log'"
              [class.shadow-lg]="draggingKey() === 'sec:olt-log'"
            >
              <div class="mb-4 flex items-center justify-between gap-2">
                <div class="flex items-center gap-2.5">
                  <button
                    type="button"
                    aria-label="Drag OLT Connection Log section"
                    (pointerdown)="startPointerDrag($event, 'section', 'olt-log')"
                    class="touch-none inline-flex h-8 w-8 cursor-grab select-none items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
                  >
                    <mat-icon class="text-base">drag_indicator</mat-icon>
                  </button>
                  <div>
                    <h2 class="text-base font-semibold">OLT Connection Log</h2>
                    <p class="text-xs text-slate-500 dark:text-zinc-400">
                      Real OLT polling timeouts, authentication errors, and reachability failures
                    </p>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    (click)="refreshOltErrorLogs()"
                    [disabled]="oltLogsLoading()"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    {{ oltLogsLoading() ? 'Loading...' : 'Refresh Log' }}
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionFirst('olt-log')"
                    (click)="moveSection('olt-log', -1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    [disabled]="isSectionLast('olt-log')"
                    (click)="moveSection('olt-log', 1)"
                    class="touch-manipulation rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-300"
                    title="Move section down"
                  >
                    ↓
                  </button>
                </div>
              </div>

              @if (oltErrorLogs().length === 0) {
                <div class="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                  No OLT connection failures recorded on this server session.
                </div>
              } @else {
                <div class="divide-y divide-slate-100 dark:divide-zinc-800">
                  @for (entry of oltErrorLogs().slice(0, 12); track entry.ts + '_' + entry.host + '_' + entry.action) {
                    <div class="flex flex-wrap items-start justify-between gap-2 py-2.5">
                      <div class="min-w-0">
                        <p class="text-xs font-semibold">
                          {{ entry.brand }} · {{ entry.host }} ({{ entry.protocol }} / {{ entry.action }})
                        </p>
                        <p class="mt-0.5 text-xs text-rose-600 dark:text-rose-400">{{ entry.error }}</p>
                      </div>
                      <span class="shrink-0 font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                        {{ formatTimestamp(entry.ts) }}
                      </span>
                    </div>
                  }
                </div>
              }
            </section>
          }
        }
      </main>
    </div>
  `,
})
export class DashboardComponent implements OnDestroy {
  private readonly platformId = inject(PLATFORM_ID);
  readonly auth = inject(AuthenticationService);
  readonly oltData = inject(OltDataService);

  readonly supportedBrands = SUPPORTED_OLT_BRANDS;
  readonly alerts = signal<SystemAlertItem[]>([]);
  readonly sectionOrder = signal<DashboardSectionId[]>([...DEFAULT_SECTION_ORDER]);
  readonly oltOrder = signal<string[]>([]);
  readonly selfLicense = signal<UserLicenseRecord | null>(null);
  readonly adminLicenses = signal<UserLicenseRecord[]>([]);
  readonly oltErrorLogs = signal<OltConnectionErrorEntry[]>([]);

  readonly adminLoading = signal(false);
  readonly oltLogsLoading = signal(false);
  readonly busyAction = signal(false);
  readonly actionMessage = signal<string | null>(null);
  readonly adminNotice = signal<string | null>(null);
  readonly alertsError = signal<string | null>(null);

  readonly editingOltKey = signal<string | null>(null);
  readonly confirmDeleteKey = signal<string | null>(null);
  readonly editDraft = signal({
    name: '',
    brand: 'BD PON',
    host: '',
    port: '80',
  });

  readonly adminSearch = signal('');
  readonly adminStatusFilter = signal('ALL');
  readonly adminExpiryDate = signal('');

  readonly onuSearch = signal('');
  readonly onuStatusFilter = signal<'ALL' | 'online' | 'offline' | 'warning'>('ALL');
  readonly confirmDeleteOnuKey = signal<string | null>(null);

  readonly filteredOnus = computed(() => {
    const list = this.oltData.onus();
    const q = this.onuSearch().trim().toLowerCase();
    const filter = this.onuStatusFilter();

    return list.filter((onu) => {
      if (filter === 'online' && onu.status !== 'online') return false;
      if (filter === 'offline' && onu.status !== 'offline') return false;
      if (filter === 'warning') {
        const rx = onu.rx;
        if (typeof rx !== 'number' || rx > -25) return false;
      }
      if (!q) return true;
      const hay = `${onu.name || ''} ${onu.onu_id || ''} ${onu.mac || ''} ${onu.pon || ''} ${onu.olt || ''}`.toLowerCase();
      return hay.includes(q);
    });
  });

  readonly draggingKey = signal<string | null>(null);
  private activeDrag: ActivePointerDrag | null = null;
  private dragHandleEl: HTMLElement | null = null;
  private suppressClickUntil = 0;

  readonly visibleSections = computed<DashboardSectionId[]>(() => {
    const showAdmin = this.auth.isDeveloperAdmin();
    return this.sectionOrder().filter((id) => id !== 'admin' || showAdmin);
  });
  readonly signedInEmail = computed(() => this.auth.email() ?? '');
  readonly openAlertCount = computed(
    () => this.alerts().filter((a) => !a.acknowledged).length,
  );
  readonly currentLicenseStatus = computed<LicenseStatus>(() => {
    if (this.auth.isDeveloperAdmin()) {
      return 'ACTIVE';
    }
    return evaluateLicenseStatus(
      this.selfLicense(),
      this.auth.email(),
      this.auth.emailVerified(),
    );
  });

  readonly orderedOltRows = computed<CombinedOltRow[]>(() => {
    const legacyRows: CombinedOltRow[] = this.oltData.olts().map((o: OltDeviceStatus) => ({
      kind: 'olt',
      id: o.id,
      orderKey: `olt:${o.id}`,
      name: o.name,
      brand: o.brand,
      host: o.host,
      port: o.port || '',
      protocolOrMode: o.proto?.toUpperCase() || 'HTTP',
      statusText: o.status === 'online' ? 'Online' : o.status === 'offline' ? 'Offline' : 'Unknown',
      statusTone: o.status,
    }));

    const hubRows: CombinedOltRow[] = this.oltData.hubDevices().map((d: HubDeviceRecord) => ({
      kind: 'device',
      id: d.id,
      orderKey: `device:${d.id}`,
      name: d.Name,
      brand: d.Brand,
      host: d.IP,
      port: d.Port || '',
      protocolOrMode: d.Protocol || 'SNMP',
      statusText: d.Type || 'EPON',
      statusTone: 'unknown',
    }));

    const all = [...legacyRows, ...hubRows];
    const order = this.oltOrder();
    if (order.length === 0) return all;

    const indexMap = new Map<string, number>();
    order.forEach((k, idx) => indexMap.set(k, idx));

    return [...all].sort((a, b) => {
      const ia = indexMap.get(a.orderKey) ?? Number.MAX_SAFE_INTEGER;
      const ib = indexMap.get(b.orderKey) ?? Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return a.name.localeCompare(b.name);
    });
  });

  readonly filteredAdminLicenses = computed(() => {
    const q = this.adminSearch().trim().toLowerCase();
    const statusFilter = this.adminStatusFilter();
    return this.adminLicenses().filter((lic) => {
      const matchesStatus = statusFilter === 'ALL' || lic.status === statusFilter;
      if (!matchesStatus) return false;
      if (!q) return true;
      const hay = `${lic.displayName || ''} ${lic.email || ''} ${lic.uid} ${lic.licenseId || ''}`.toLowerCase();
      return hay.includes(q);
    });
  });

  private authSub: Subscription | null = null;
  private unsubAlerts: Unsubscribe | null = null;

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.restoreSavedOrders();
      void this.refreshOltErrorLogs();

      const client = getFirebaseClient();
      if (client) {
        this.authSub = this.auth.user$.subscribe((user) => {
          this.unsubAlerts?.();
          this.unsubAlerts = null;
          if (!user) {
            this.alerts.set([]);
            this.alertsError.set(null);
            this.selfLicense.set(null);
            this.adminLicenses.set([]);
            return;
          }

          this.alertsError.set(null);
          this.unsubAlerts = onSnapshot(
            query(collection(client.db, 'alerts'), where('ownerId', '==', user.uid)),
            (snap) => {
              this.alertsError.set(null);
              const items = snap.docs
                .map((d) => ({
                  id: d.id,
                  ...(d.data() as Omit<SystemAlertItem, 'id'>),
                }))
                .sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
              this.alerts.set(items);
            },
            (err) => {
              const msg = err instanceof Error ? err.message : String(err);
              console.error('Firestore onSnapshot error (alerts):', msg);
              this.alertsError.set(msg);
            },
          );

          void this.refreshSelfLicense();
          if (this.auth.isDeveloperAdmin()) {
            void this.loadAdminLicenses();
          }
        });
      }
    }
  }

  buildLid(uid: string): string {
    return buildLicenseId(uid);
  }

  isDevAdminRecord(lic: UserLicenseRecord): boolean {
    return Boolean(lic.isAdmin || isDeveloperAdminEmail(lic.email));
  }

  formatDateDisplay(raw?: string | null): string {
    const text = String(raw || '').trim();
    if (!text) return 'Not Set';
    const ms = Date.parse(text);
    if (!Number.isFinite(ms)) return text;
    return new Date(ms).toLocaleDateString();
  }

  formatTimestamp(ts: number): string {
    if (!ts) return '-';
    return new Date(ts).toLocaleString();
  }

  clearSyncErrors(): void {
    this.oltData.error.set(null);
    this.alertsError.set(null);
  }

  signIn(): void {
    if (this.shouldSuppressClick()) return;
    void this.auth.signInWithGoogle().catch(() => undefined);
  }

  signOut(): void {
    if (this.shouldSuppressClick()) return;
    void this.auth.signOut().catch(() => undefined);
  }

  isSectionFirst(id: DashboardSectionId): boolean {
    const vis = this.visibleSections();
    return vis.length === 0 || vis[0] === id;
  }

  isSectionLast(id: DashboardSectionId): boolean {
    const vis = this.visibleSections();
    return vis.length === 0 || vis[vis.length - 1] === id;
  }

  isOltFirst(orderKey: string): boolean {
    const rows = this.orderedOltRows();
    return rows.length === 0 || rows[0].orderKey === orderKey;
  }

  isOltLast(orderKey: string): boolean {
    const rows = this.orderedOltRows();
    return rows.length === 0 || rows[rows.length - 1].orderKey === orderKey;
  }

  getOltOnuCount(row: CombinedOltRow): number {
    const normName = row.name.toLowerCase();
    const normHost = row.host.toLowerCase();
    return this.oltData.onus().filter((o) => {
      if (!o.olt) return false;
      const l = o.olt.toLowerCase();
      return l === normName || l === normHost || l.includes(normName) || normName.includes(l);
    }).length;
  }

  formatLaserRx(rx?: number): string {
    if (typeof rx !== 'number' || !Number.isFinite(rx) || rx === 0) return 'N/A';
    return `${rx.toFixed(2)} dBm`;
  }

  getLaserClass(rx?: number): { bg: string; text: string; label: string } {
    if (typeof rx !== 'number' || !Number.isFinite(rx) || rx === 0) {
      return { bg: 'bg-slate-100 dark:bg-zinc-800', text: 'text-slate-600 dark:text-zinc-400', label: 'Pending' };
    }
    if (rx >= -19) {
      return { bg: 'bg-emerald-100 dark:bg-emerald-950/60', text: 'text-emerald-800 dark:text-emerald-300', label: 'Optimal' };
    }
    if (rx >= -24) {
      return { bg: 'bg-sky-100 dark:bg-sky-950/60', text: 'text-sky-800 dark:text-sky-300', label: 'Good' };
    }
    if (rx >= -27) {
      return { bg: 'bg-amber-100 dark:bg-amber-950/60', text: 'text-amber-800 dark:text-amber-300', label: 'Warning' };
    }
    return { bg: 'bg-rose-100 dark:bg-rose-950/60', text: 'text-rose-800 dark:text-rose-300', label: 'Critical Low' };
  }

  formatDistance(dist?: number): string {
    if (typeof dist !== 'number' || !Number.isFinite(dist) || dist <= 0) return 'N/A';
    if (dist >= 1000) return `${(dist / 1000).toFixed(2)} km`;
    return `${Math.round(dist)} m`;
  }

  async deleteOnu(key: string): Promise<void> {
    if (this.shouldSuppressClick() || this.busyAction()) return;
    this.busyAction.set(true);
    try {
      const ok = await this.oltData.deleteOnuRecord(key);
      if (ok) {
        this.confirmDeleteOnuKey.set(null);
        this.actionMessage.set(`Deleted ONU record (${key}).`);
      } else {
        this.actionMessage.set(`Failed to delete ONU record.`);
      }
    } finally {
      this.busyAction.set(false);
    }
  }

  private readonly onWindowPointerMove = (event: PointerEvent): void => {
    const drag = this.activeDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();

    if (!drag.moved && Math.abs(event.clientY - drag.startY) >= 5) {
      drag.moved = true;
    }

    if (typeof window !== 'undefined') {
      const edge = 72;
      if (event.clientY < edge) {
        window.scrollBy(0, -14);
      } else if (event.clientY > window.innerHeight - edge) {
        window.scrollBy(0, 14);
      }
    }

    if (typeof document !== 'undefined') {
      const attr = drag.scope === 'section' ? 'data-drag-section' : 'data-drag-olt';
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(`[${attr}]`));
      const idx = nodes.findIndex((el) => el.getAttribute(attr) === drag.key);
      if (idx !== -1) {
        const prevEl = idx > 0 ? nodes[idx - 1] : null;
        const nextEl = idx < nodes.length - 1 ? nodes[idx + 1] : null;
        let dir: -1 | 1 | 0 = 0;

        if (prevEl) {
          const prevRect = prevEl.getBoundingClientRect();
          if (event.clientY < prevRect.top + prevRect.height * 0.58) {
            dir = -1;
          }
        }
        if (dir === 0 && nextEl) {
          const nextRect = nextEl.getBoundingClientRect();
          if (event.clientY > nextRect.top + nextRect.height * 0.42) {
            dir = 1;
          }
        }

        if (dir !== 0) {
          drag.lastY = event.clientY;
          drag.moved = true;
          if (drag.scope === 'section') {
            this.moveSection(drag.key as DashboardSectionId, dir, true);
          } else {
            this.moveOltRow(drag.key, dir, true);
          }
          return;
        }
      }
    }

    const deltaY = event.clientY - drag.lastY;
    if (Math.abs(deltaY) >= 48) {
      const direction: -1 | 1 = deltaY < 0 ? -1 : 1;
      drag.lastY = event.clientY;
      drag.moved = true;
      if (drag.scope === 'section') {
        this.moveSection(drag.key as DashboardSectionId, direction, true);
      } else {
        this.moveOltRow(drag.key, direction, true);
      }
    }
  };

  private readonly onWindowPointerEnd = (event: PointerEvent): void => {
    const drag = this.activeDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.finishPointerDrag();
  };

  private readonly onWindowBlur = (): void => {
    if (this.activeDrag) {
      this.finishPointerDrag();
    }
  };

  startPointerDrag(
    event: PointerEvent,
    scope: 'section' | 'olt',
    key: string,
  ): void {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();

    this.cleanupWindowDragListeners();

    if (typeof window !== 'undefined') {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Ignore selection clear error
      }
    }

    const target = event.currentTarget as HTMLElement | null;
    this.dragHandleEl = target;
    if (target?.setPointerCapture) {
      try {
        target.setPointerCapture(event.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    }

    this.activeDrag = {
      scope,
      key,
      pointerId: event.pointerId,
      startY: event.clientY,
      lastY: event.clientY,
      moved: false,
    };
    this.draggingKey.set(`${scope}:${key}`);

    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onWindowPointerMove, { passive: false });
      window.addEventListener('pointerup', this.onWindowPointerEnd);
      window.addEventListener('pointercancel', this.onWindowPointerEnd);
      window.addEventListener('blur', this.onWindowBlur);
    }
  }

  private finishPointerDrag(): void {
    const drag = this.activeDrag;
    const handle = this.dragHandleEl;
    if (drag && handle?.hasPointerCapture && handle.hasPointerCapture(drag.pointerId)) {
      try {
        handle.releasePointerCapture(drag.pointerId);
      } catch {
        // Ignore release errors
      }
    }
    if (drag?.moved) {
      this.suppressClickUntil = Date.now() + 260;
    }
    this.activeDrag = null;
    this.dragHandleEl = null;
    this.draggingKey.set(null);
    this.cleanupWindowDragListeners();
  }

  private cleanupWindowDragListeners(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerEnd);
    window.removeEventListener('pointercancel', this.onWindowPointerEnd);
    window.removeEventListener('blur', this.onWindowBlur);
  }

  moveSection(id: DashboardSectionId, dir: -1 | 1, bypassSuppress = false): void {
    if (!bypassSuppress && this.shouldSuppressClick()) return;
    const current = this.sectionOrder();
    const next = moveVisibleSectionInOrder(
      current,
      id,
      dir,
      this.auth.isDeveloperAdmin(),
    );
    if (next.every((val, i) => val === current[i])) return;
    this.sectionOrder.set(next);
    this.persistOrder(SECTION_ORDER_KEY, next);
  }

  resetSectionOrder(): void {
    if (this.shouldSuppressClick()) return;
    this.sectionOrder.set([...DEFAULT_SECTION_ORDER]);
    this.oltOrder.set([]);
    if (isPlatformBrowser(this.platformId)) {
      localStorage.removeItem(SECTION_ORDER_KEY);
      localStorage.removeItem(OLT_ORDER_KEY);
    }
  }

  moveOltRow(orderKey: string, dir: -1 | 1, bypassSuppress = false): void {
    if (!bypassSuppress && this.shouldSuppressClick()) return;
    const currentKeys = this.orderedOltRows().map((r) => r.orderKey);
    const nextKeys = moveOrderKeyInList(currentKeys, orderKey, dir);
    if (nextKeys.every((val, i) => val === currentKeys[i])) return;
    this.oltOrder.set(nextKeys);
    this.persistOrder(OLT_ORDER_KEY, nextKeys);
  }

  beginEditOlt(row: CombinedOltRow): void {
    if (this.shouldSuppressClick()) return;
    this.confirmDeleteKey.set(null);
    this.editingOltKey.set(row.orderKey);
    this.editDraft.set({
      name: row.name,
      brand: row.brand,
      host: row.host,
      port: row.port,
    });
  }

  cancelEditOlt(): void {
    this.editingOltKey.set(null);
  }

  updateEditField(field: 'name' | 'brand' | 'host' | 'port', value: string): void {
    this.editDraft.update((prev) => ({ ...prev, [field]: value }));
  }

  async saveEditOlt(row: CombinedOltRow): Promise<void> {
    if (this.shouldSuppressClick() || this.busyAction()) return;
    const client = getFirebaseClient();
    const user = this.auth.user();
    if (!client || !user) return;

    const draft = this.editDraft();
    const nextName = truncStr(draft.name.trim() || draft.host.trim() || 'OLT', 128);
    const nextBrand = truncStr(draft.brand.trim() || 'Generic', 64);
    const nextHost = truncStr(draft.host.trim(), 255);
    const nextPort = truncStr(draft.port.trim(), 16);
    if (!nextHost) {
      this.actionMessage.set('Host / IP address is required.');
      return;
    }

    this.busyAction.set(true);
    this.actionMessage.set(null);
    try {
      if (row.kind === 'olt') {
        await updateDoc(doc(client.db, 'olts', row.id), {
          name: nextName,
          brand: nextBrand,
          host: nextHost,
          port: nextPort,
          updatedAt: serverTimestamp(),
        });
      } else {
        if (nextHost.toLowerCase() === 'demo.local') {
          this.actionMessage.set('Demo OLT cannot overwrite real OLT storage.');
          return;
        }
        await updateDoc(doc(client.db, 'devices', row.id), {
          Name: nextName,
          Brand: nextBrand,
          IP: nextHost,
          Port: nextPort,
          updatedAt: serverTimestamp(),
        });
      }
      this.editingOltKey.set(null);
      this.actionMessage.set(`Saved changes for ${nextName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.actionMessage.set(`Save failed: ${msg}`);
    } finally {
      this.busyAction.set(false);
    }
  }

  async deleteOltRow(row: CombinedOltRow): Promise<void> {
    if (this.shouldSuppressClick() || this.busyAction()) return;
    const client = getFirebaseClient();
    const user = this.auth.user();
    if (!client || !user) return;

    this.busyAction.set(true);
    this.actionMessage.set(null);
    try {
      await deleteDoc(doc(client.db, row.kind === 'olt' ? 'olts' : 'devices', row.id));
      this.confirmDeleteKey.set(null);
      this.actionMessage.set(`Deleted ${row.name}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.actionMessage.set(`Delete failed: ${msg}`);
    } finally {
      this.busyAction.set(false);
    }
  }

  async toggleAcknowledgeAlert(alert: SystemAlertItem): Promise<void> {
    if (this.shouldSuppressClick()) return;
    const client = getFirebaseClient();
    if (!client || !this.auth.user()) return;
    try {
      await updateDoc(doc(client.db, 'alerts', alert.id), {
        acknowledged: !alert.acknowledged,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `alerts/${alert.id}`);
    }
  }

  async deleteAlert(alertId: string): Promise<void> {
    if (this.shouldSuppressClick()) return;
    const client = getFirebaseClient();
    if (!client || !this.auth.user()) return;
    try {
      await deleteDoc(doc(client.db, 'alerts', alertId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `alerts/${alertId}`);
    }
  }

  async refreshSelfLicense(): Promise<void> {
    const user = this.auth.user();
    if (!user) return;

    if (this.auth.isDeveloperAdmin()) {
      this.selfLicense.set({
        uid: user.uid,
        licenseId: 'DEV_ADMIN_PERMANENT',
        email: (user.email || '').toLowerCase(),
        displayName: user.displayName || 'Developer Admin',
        status: 'ACTIVE',
        active: true,
        permanent: true,
        type: 'developer_permanent',
        activationDate: user.metadata?.creationTime || new Date().toISOString(),
        expiryDate: '',
        isAdmin: true,
      });
      return;
    }

    const client = getFirebaseClient();
    if (!client) return;
    const uid = sanitizeId(user.uid, 'user');
    try {
      const ref = doc(client.db, 'licenses', uid);
      let snap = await getDoc(ref).catch(() => null);
      if ((!snap || !snap.exists()) && user.emailVerified) {
        const nextEmail = truncStr((user.email || `${uid}@users.local`).toLowerCase(), 254);
        const nextName = truncStr(user.displayName || 'Operator', 128);
        await setDoc(ref, {
          uid,
          licenseId: buildLicenseId(uid),
          email: nextEmail,
          displayName: nextName,
          status: 'INACTIVE',
          active: false,
          permanent: false,
          type: 'pending_approval',
          maxOlt: 0,
          updatedAt: serverTimestamp(),
        }).catch(() => undefined);
        snap = await getDoc(ref).catch(() => null);
      }

      const raw = snap?.exists() ? (snap.data() as Record<string, unknown>) : null;
      const email = String(raw?.['email'] || user.email || '').toLowerCase();
      const status = evaluateLicenseStatus(
        raw as Partial<UserLicenseRecord> | null,
        email,
        user.emailVerified,
      );
      this.selfLicense.set({
        uid,
        licenseId: String(raw?.['licenseId'] || buildLicenseId(uid)),
        email,
        displayName: String(raw?.['displayName'] || user.displayName || 'Operator'),
        status,
        active: status === 'ACTIVE',
        permanent: Boolean(raw?.['permanent']),
        type: String(raw?.['type'] || ''),
        activationDate: String(raw?.['activationDate'] || ''),
        expiryDate: String(raw?.['expiryDate'] || raw?.['expires'] || ''),
        expires: String(raw?.['expires'] || raw?.['expiryDate'] || ''),
        maxOlt: typeof raw?.['maxOlt'] === 'number' ? raw['maxOlt'] : 0,
        approvedBy: String(raw?.['approvedBy'] || ''),
      });
    } catch {
      // Keep previous self-license state if network read fails
    }
  }

  async loadAdminLicenses(): Promise<void> {
    if (!this.auth.isDeveloperAdmin()) return;
    const client = getFirebaseClient();
    if (!client) return;

    this.adminLoading.set(true);
    this.adminNotice.set(null);
    try {
      const [licSnap, userSnap, accSnap] = await Promise.all([
        getDocs(collection(client.db, 'licenses')).catch(() => null),
        getDocs(collection(client.db, 'users')).catch(() => null),
        getDocs(collection(client.db, 'accessUsers')).catch(() => null),
      ]);

      const merged = new Map<string, UserLicenseRecord>();
      const accessByUid = new Map<string, string>();
      accSnap?.docs.forEach((d) => {
        const data = d.data() as Record<string, unknown>;
        const targetUid = sanitizeId(String(data['uid'] || d.id), d.id);
        accessByUid.set(targetUid, String(data['status'] || ''));
        merged.set(targetUid, {
          uid: targetUid,
          licenseId: buildLicenseId(targetUid),
          email: String(data['email'] || '').toLowerCase(),
          displayName: '',
          status: evaluateLicenseStatus(null, String(data['email'] || ''), true, Date.now(), String(data['status'] || '')),
          active: String(data['status'] || '') === 'approved',
        });
      });

      userSnap?.docs.forEach((d) => {
        const data = d.data() as Record<string, unknown>;
        const targetUid = sanitizeId(String(data['uid'] || d.id), d.id);
        const prev = merged.get(targetUid);
        const email = String(data['email'] || prev?.email || '').toLowerCase();
        const displayName = String(data['displayName'] || prev?.displayName || '');
        const accStatus = accessByUid.get(targetUid);
        merged.set(targetUid, {
          ...(prev || { uid: targetUid }),
          uid: targetUid,
          licenseId: prev?.licenseId || buildLicenseId(targetUid),
          email,
          displayName,
          status: evaluateLicenseStatus(prev, email, true, Date.now(), accStatus),
        });
      });

      licSnap?.docs.forEach((d) => {
        const data = d.data() as Record<string, unknown>;
        const targetUid = sanitizeId(String(data['uid'] || d.id), d.id);
        const prev = merged.get(targetUid);
        const email = String(data['email'] || prev?.email || '').toLowerCase();
        const displayName = String(data['displayName'] || prev?.displayName || '');
        const rec: UserLicenseRecord = {
          uid: targetUid,
          licenseId: String(data['licenseId'] || prev?.licenseId || buildLicenseId(targetUid)),
          email,
          displayName,
          active: Boolean(data['active']),
          permanent: Boolean(data['permanent']),
          type: String(data['type'] || ''),
          activationDate: String(data['activationDate'] || ''),
          expiryDate: String(data['expiryDate'] || data['expires'] || ''),
          expires: String(data['expires'] || data['expiryDate'] || ''),
          maxOlt: typeof data['maxOlt'] === 'number' ? data['maxOlt'] : 0,
          approvedBy: String(data['approvedBy'] || ''),
          isAdmin: isDeveloperAdminEmail(email),
        };
        rec.status = evaluateLicenseStatus(rec, email, true, Date.now(), accessByUid.get(targetUid));
        merged.set(targetUid, rec);
      });

      const list = Array.from(merged.values()).sort((a, b) =>
        (a.email || a.uid).localeCompare(b.email || b.uid),
      );
      this.adminLicenses.set(list);
    } finally {
      this.adminLoading.set(false);
    }
  }

  async applyAdminLicenseAction(
    target: UserLicenseRecord,
    action: 'approve' | 'deactivate' | 'revoke' | 'set_expiry',
  ): Promise<void> {
    if (this.shouldSuppressClick() || this.busyAction()) return;
    if (!this.auth.isDeveloperAdmin()) return;
    const client = getFirebaseClient();
    const adminUser = this.auth.user();
    if (!client || !adminUser) return;

    const uid = sanitizeId(target.uid, 'user');
    const targetEmail = truncStr(String(target.email || `${uid}@users.local`).toLowerCase(), 254);
    if (isDeveloperAdminEmail(targetEmail)) {
      this.adminNotice.set('Developer Admin accounts remain permanently ACTIVE.');
      return;
    }

    const pickedDate = this.adminExpiryDate().trim();
    const expiryIso =
      action === 'set_expiry' || (action === 'approve' && pickedDate)
        ? pickedDate
          ? new Date(`${pickedDate}T23:59:59.000Z`).toISOString()
          : ''
        : '';

    if (action === 'set_expiry' && !pickedDate) {
      this.adminNotice.set('Pick a calendar expiry date before clicking Set Expiry.');
      return;
    }

    const nextStatus: LicenseStatus =
      action === 'approve'
        ? 'ACTIVE'
        : action === 'set_expiry'
          ? Date.parse(expiryIso) <= Date.now()
            ? 'EXPIRED'
            : 'ACTIVE'
          : action === 'deactivate'
            ? 'DEACTIVATED'
            : 'INACTIVE';

    const permanent = nextStatus === 'ACTIVE' && !expiryIso;
    const maxOlt = nextStatus === 'ACTIVE' ? Math.max(5, target.maxOlt || 5) : 0;

    this.busyAction.set(true);
    this.adminNotice.set(null);
    try {
      await setDoc(doc(client.db, 'licenses', uid), {
        uid,
        licenseId: target.licenseId || buildLicenseId(uid),
        email: targetEmail,
        displayName: truncStr(target.displayName || 'Operator', 128),
        status: nextStatus,
        active: nextStatus === 'ACTIVE',
        permanent,
        type: nextStatus === 'ACTIVE' ? (permanent ? 'permanent' : 'timed') : nextStatus.toLowerCase(),
        activationDate:
          nextStatus === 'ACTIVE'
            ? target.activationDate || new Date().toISOString()
            : target.activationDate || '',
        expiryDate: permanent ? '' : expiryIso,
        expires: permanent ? '' : expiryIso,
        maxOlt,
        approvedBy: truncStr(adminUser.email || DEVELOPER_ADMIN_EMAILS[0], 254),
        updatedAt: serverTimestamp(),
      });

      const mappedAccess =
        nextStatus === 'ACTIVE'
          ? 'approved'
          : nextStatus === 'DEACTIVATED'
            ? 'rejected'
            : 'pending';
      await setDoc(doc(client.db, 'accessUsers', uid), {
        uid,
        email: targetEmail,
        status: mappedAccess,
        limit: maxOlt,
        add: nextStatus === 'ACTIVE',
        edit: nextStatus === 'ACTIVE',
        del: false,
        ts: Date.now(),
        updatedAt: serverTimestamp(),
      });

      if (nextStatus === 'ACTIVE') {
        await setDoc(doc(client.db, 'perms', uid), {
          uid,
          email: targetEmail,
          limit: maxOlt,
          add: true,
          edit: true,
          del: false,
          pons: [1, 2, 3, 4],
          updatedAt: serverTimestamp(),
        });
      }

      this.adminNotice.set(`Updated ${targetEmail} -> ${nextStatus}.`);
      await this.loadAdminLicenses();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.adminNotice.set(`License update failed: ${msg}`);
    } finally {
      this.busyAction.set(false);
    }
  }

  async refreshOltErrorLogs(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    this.oltLogsLoading.set(true);
    try {
      const res = await fetch('/api/olt/errors');
      if (res.ok) {
        const json = (await res.json()) as { errors?: OltConnectionErrorEntry[] };
        this.oltErrorLogs.set(Array.isArray(json.errors) ? json.errors : []);
      }
    } catch {
      // Keep previously loaded logs if network call fails
    } finally {
      this.oltLogsLoading.set(false);
    }
  }

  private shouldSuppressClick(): boolean {
    return Date.now() < this.suppressClickUntil;
  }

  private restoreSavedOrders(): void {
    try {
      const rawSections = localStorage.getItem(SECTION_ORDER_KEY);
      if (rawSections) {
        const parsed = JSON.parse(rawSections) as unknown;
        if (Array.isArray(parsed)) {
          const valid = DEFAULT_SECTION_ORDER.filter((id) => parsed.includes(id));
          const ordered = parsed.filter((id): id is DashboardSectionId =>
            DEFAULT_SECTION_ORDER.includes(id as DashboardSectionId),
          );
          for (const id of valid) {
            if (!ordered.includes(id)) ordered.push(id);
          }
          if (ordered.length === DEFAULT_SECTION_ORDER.length) {
            this.sectionOrder.set(ordered);
          }
        }
      }
    } catch {
      // ignore corrupted layout preference
    }
    try {
      const rawOlts = localStorage.getItem(OLT_ORDER_KEY);
      if (rawOlts) {
        const parsed = JSON.parse(rawOlts) as unknown[];
        if (Array.isArray(parsed)) {
          this.oltOrder.set(parsed.map((x) => String(x)));
        }
      }
    } catch {
      // ignore corrupted OLT order preference
    }
  }

  private persistOrder(key: string, values: string[]): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      localStorage.setItem(key, JSON.stringify(values));
    } catch {
      // ignore storage quota failure
    }
  }

  ngOnDestroy(): void {
    this.cleanupWindowDragListeners();
    this.authSub?.unsubscribe();
    this.unsubAlerts?.();
  }
}
