import {
  Injectable,
  OnDestroy,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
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
import { Subscription } from 'rxjs';
import { AuthenticationService } from './authentication.service';
import {
  OperationType,
  getFirebaseClient,
  handleFirestoreError,
  sanitizeId,
  truncStr,
} from './firebase';

export type DeviceStatusValue = 'online' | 'offline' | 'unknown';

export interface OltDeviceStatus {
  id: string;
  ownerId: string;
  brand: string;
  mode?: string;
  name: string;
  host: string;
  port?: string;
  proto: 'http' | 'https';
  username?: string;
  location?: string;
  snmpEnabled: boolean;
  status: DeviceStatusValue;
  latencyMs?: number;
  lastPingAt?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface HubDeviceRecord {
  id: string;
  ownerId: string;
  Name: string;
  IP: string;
  Port?: string;
  Community?: string;
  Brand: string;
  Group?: string;
  Type?: string;
  Protocol: 'HTTP' | 'HTTPS' | 'SNMP' | 'Telnet' | 'SSH';
  Username?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OnuDeviceStatus {
  key: string;
  ownerId: string;
  name: string;
  onu_id: string;
  olt?: string;
  pon: string;
  mac?: string;
  status: DeviceStatusValue;
  rx?: number;
  tx?: number;
  distance?: number;
  since: number;
  seen: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

@Injectable({
  providedIn: 'root',
})
export class OltDataService implements OnDestroy {
  private platformId = inject(PLATFORM_ID);
  private authService = inject(AuthenticationService);

  readonly olts = signal<OltDeviceStatus[]>([]);
  readonly hubDevices = signal<HubDeviceRecord[]>([]);
  readonly onus = signal<OnuDeviceStatus[]>([]);
  readonly loading = signal<boolean>(false);
  readonly error = signal<string | null>(null);
  readonly lastUpdatedAt = signal<number | null>(null);

  readonly onlineOltCount = computed(
    () => this.olts().filter((o) => o.status === 'online').length,
  );
  readonly offlineOltCount = computed(
    () => this.olts().filter((o) => o.status === 'offline').length,
  );
  readonly onlineOnuCount = computed(
    () => this.onus().filter((o) => o.status === 'online').length,
  );
  readonly offlineOnuCount = computed(
    () => this.onus().filter((o) => o.status === 'offline').length,
  );
  readonly totalDeviceCount = computed(
    () => this.olts().length + this.hubDevices().length,
  );

  private authSub: Subscription | null = null;
  private unsubOlts: Unsubscribe | null = null;
  private unsubDevices: Unsubscribe | null = null;
  private unsubOnus: Unsubscribe | null = null;

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.authSub = this.authService.user$.subscribe((user) => {
        if (user) {
          this.watchOltDeviceStatuses(user.uid);
          this.watchOnus(user.uid);
        } else {
          this.stopWatchers();
          this.olts.set([]);
          this.hubDevices.set([]);
          this.onus.set([]);
        }
      });
    }
  }

  async fetchOltDeviceStatuses(
    explicitUid?: string,
  ): Promise<{ olts: OltDeviceStatus[]; devices: HubDeviceRecord[] }> {
    if (!isPlatformBrowser(this.platformId)) {
      return { olts: [], devices: [] };
    }
    const client = getFirebaseClient();
    const uid = explicitUid || client?.auth.currentUser?.uid;
    if (!client || !uid) {
      return { olts: [], devices: [] };
    }

    this.loading.set(true);
    this.error.set(null);
    try {
      const [oltSnap, devSnap] = await Promise.all([
        getDocs(
          query(collection(client.db, 'olts'), where('ownerId', '==', uid)),
        ),
        getDocs(
          query(collection(client.db, 'devices'), where('ownerId', '==', uid)),
        ),
      ]);

      const olts = oltSnap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as Omit<OltDeviceStatus, 'id'>) }),
      );
      const devices = devSnap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as Omit<HubDeviceRecord, 'id'>) }),
      );

      this.olts.set(olts);
      this.hubDevices.set(devices);
      this.lastUpdatedAt.set(Date.now());
      return { olts, devices };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.error.set(msg);
      handleFirestoreError(err, OperationType.LIST, 'olts|devices');
    } finally {
      this.loading.set(false);
    }
  }

  watchOltDeviceStatuses(explicitUid?: string): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const client = getFirebaseClient();
    const uid = explicitUid || client?.auth.currentUser?.uid;
    if (!client || !uid) return;

    this.unsubOlts?.();
    this.unsubDevices?.();

    this.unsubOlts = onSnapshot(
      query(collection(client.db, 'olts'), where('ownerId', '==', uid)),
      (snap) => {
        this.olts.set(
          snap.docs.map(
            (d) => ({ id: d.id, ...(d.data() as Omit<OltDeviceStatus, 'id'>) }),
          ),
        );
        this.lastUpdatedAt.set(Date.now());
      },
      (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Firestore onSnapshot error (olts):', msg);
        this.error.set(msg);
      },
    );

    this.unsubDevices = onSnapshot(
      query(collection(client.db, 'devices'), where('ownerId', '==', uid)),
      (snap) => {
        this.hubDevices.set(
          snap.docs.map(
            (d) => ({ id: d.id, ...(d.data() as Omit<HubDeviceRecord, 'id'>) }),
          ),
        );
        this.lastUpdatedAt.set(Date.now());
      },
      (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Firestore onSnapshot error (devices):', msg);
        this.error.set(msg);
      },
    );
  }

  async fetchOnus(explicitUid?: string): Promise<OnuDeviceStatus[]> {
    if (!isPlatformBrowser(this.platformId)) return [];
    const client = getFirebaseClient();
    const uid = explicitUid || client?.auth.currentUser?.uid;
    if (!client || !uid) return [];

    try {
      const snap = await getDocs(
        query(collection(client.db, 'onus'), where('ownerId', '==', uid)),
      );
      const list = snap.docs.map(
        (d) => ({ key: d.id, ...(d.data() as Omit<OnuDeviceStatus, 'key'>) }),
      );
      this.onus.set(list);
      this.lastUpdatedAt.set(Date.now());
      return list;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.error.set(msg);
      handleFirestoreError(err, OperationType.LIST, 'onus');
    }
  }

  watchOnus(explicitUid?: string): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const client = getFirebaseClient();
    const uid = explicitUid || client?.auth.currentUser?.uid;
    if (!client || !uid) return;

    this.unsubOnus?.();
    this.unsubOnus = onSnapshot(
      query(collection(client.db, 'onus'), where('ownerId', '==', uid)),
      (snap) => {
        this.onus.set(
          snap.docs.map(
            (d) => ({
              key: d.id,
              ...(d.data() as Omit<OnuDeviceStatus, 'key'>),
            }),
          ),
        );
        this.lastUpdatedAt.set(Date.now());
      },
      (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Firestore onSnapshot error (onus):', msg);
        this.error.set(msg);
      },
    );
  }

  async getOltStatusById(oltId: string): Promise<OltDeviceStatus | null> {
    if (!isPlatformBrowser(this.platformId)) return null;
    const client = getFirebaseClient();
    const uid = client?.auth.currentUser?.uid;
    if (!client || !uid) return null;

    const cleanId = sanitizeId(oltId, 'olt');
    try {
      const snap = await getDoc(doc(client.db, 'olts', cleanId));
      if (!snap.exists()) return null;
      return { id: snap.id, ...(snap.data() as Omit<OltDeviceStatus, 'id'>) };
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `olts/${cleanId}`);
    }
  }

  async updateOltStatus(
    oltId: string,
    status: DeviceStatusValue,
    latencyMs?: number,
  ): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    const client = getFirebaseClient();
    const uid = client?.auth.currentUser?.uid;
    if (!client || !uid) return;

    const cleanId = sanitizeId(oltId, 'olt');
    const payload: Record<string, unknown> = {
      status,
      lastPingAt: Date.now(),
      updatedAt: serverTimestamp(),
    };
    if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
      payload['latencyMs'] = Math.max(0, Math.round(latencyMs));
    }
    try {
      await updateDoc(doc(client.db, 'olts', cleanId), payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `olts/${cleanId}`);
    }
  }

  async upsertOnuRecord(onu: {
    key: string;
    name: string;
    onu_id: string;
    olt?: string;
    pon: string;
    mac?: string;
    status: DeviceStatusValue;
    rx?: number;
    tx?: number;
    distance?: number;
    since: number;
    seen: number;
  }): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    const client = getFirebaseClient();
    const uid = client?.auth.currentUser?.uid;
    if (!client || !uid) return;

    const cleanKey = sanitizeId(onu.key, 'onu');
    const ref = doc(client.db, 'onus', cleanKey);
    try {
      const existing = await getDoc(ref);
      const baseData: Record<string, unknown> = {
        key: cleanKey,
        ownerId: uid,
        name: truncStr(onu.name, 128),
        onu_id: truncStr(onu.onu_id, 64),
        pon: truncStr(onu.pon, 32),
        status: onu.status,
        since: Number(onu.since) || Date.now(),
        seen: Number(onu.seen) || Date.now(),
        updatedAt: serverTimestamp(),
      };
      if (onu.olt) baseData['olt'] = truncStr(onu.olt, 128);
      if (onu.mac) baseData['mac'] = truncStr(onu.mac, 32);
      if (typeof onu.rx === 'number' && Number.isFinite(onu.rx)) {
        baseData['rx'] = onu.rx;
      }
      if (typeof onu.tx === 'number' && Number.isFinite(onu.tx)) {
        baseData['tx'] = onu.tx;
      }
      if (typeof onu.distance === 'number' && Number.isFinite(onu.distance)) {
        baseData['distance'] = Math.max(0, onu.distance);
      }

      if (existing.exists()) {
        await updateDoc(ref, baseData);
      } else {
        await setDoc(ref, {
          ...baseData,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `onus/${cleanKey}`);
    }
  }

  async deleteOnuRecord(onuKey: string): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId)) return false;
    const client = getFirebaseClient();
    const uid = client?.auth.currentUser?.uid;
    if (!client || !uid) return false;

    const cleanKey = sanitizeId(onuKey.replace(/[^a-zA-Z0-9_-]/g, '_'), 'onu');
    try {
      await deleteDoc(doc(client.db, 'onus', cleanKey));
      this.onus.update((list) => list.filter((o) => o.key !== cleanKey && o.key !== onuKey));
      this.lastUpdatedAt.set(Date.now());
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `onus/${cleanKey}`);
      return false;
    }
  }

  stopWatchers(): void {
    this.unsubOlts?.();
    this.unsubDevices?.();
    this.unsubOnus?.();
    this.unsubOlts = null;
    this.unsubDevices = null;
    this.unsubOnus = null;
  }

  ngOnDestroy(): void {
    this.authSub?.unsubscribe();
    this.authSub = null;
    this.stopWatchers();
  }
}
