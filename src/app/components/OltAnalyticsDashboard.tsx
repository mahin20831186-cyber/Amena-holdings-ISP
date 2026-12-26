import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface PortBandwidthSample {
  port: string;
  status: string;
  inMb: number;
  outMb: number;
  rxMbps: number;
  txMbps: number;
  utilizationPct: number;
}

export interface TelemetrySample {
  ts: string;
  label: string;
  onuOnline: number;
  onuOffline: number;
  onuTotal: number;
  regSuccessRate: number | null;
  totalBandwidthMbps: number;
  utilizationPct: number;
  ports: PortBandwidthSample[];
}

export interface AnalyticsApiResponse {
  ok: boolean;
  isDemo: boolean;
  hasRecordedHistory: boolean;
  host?: string;
  port?: number;
  brand?: string;
  ports: string[];
  samples: TelemetrySample[];
}

export interface LiveOltSnapshot {
  overview?: {
    onuOnline?: number | null;
    onuOffline?: number | null;
    onuTotal?: number | null;
    cpu?: number | null;
    mem?: number | null;
  } | null;
  tables?: {
    title?: string;
    columns?: string[];
    rows?: string[][];
  }[];
  onus?: { status?: string }[];
}

export interface OltAnalyticsDashboardProps {
  embedded?: boolean;
  host?: string;
  port?: number;
  brand?: string;
  deviceName?: string;
  isDemo?: boolean;
  theme?: 'light' | 'dark';
  liveSnapshot?: LiveOltSnapshot | null;
  onBack?: () => void;
}

type TimeRangeHours = 24 | 12 | 6;

function extractSnapshotSample(snapshot: LiveOltSnapshot | null | undefined): TelemetrySample | null {
  if (!snapshot) return null;
  const ov = snapshot.overview || {};
  const onus = Array.isArray(snapshot.onus) ? snapshot.onus : [];
  const onuTotal =
    typeof ov.onuTotal === 'number'
      ? ov.onuTotal
      : onus.length;
  const onuOnline =
    typeof ov.onuOnline === 'number'
      ? ov.onuOnline
      : onus.filter((o) => o?.status === 'Online').length;
  const onuOffline = Math.max(0, onuTotal - onuOnline);
  const regSuccessRate =
    onuTotal > 0 ? Math.round((onuOnline / onuTotal) * 1000) / 10 : null;

  const tables = Array.isArray(snapshot.tables) ? snapshot.tables : [];
  const ifaceTable =
    tables.find((t) =>
      Array.isArray(t?.rows) &&
      t.rows.length > 0 &&
      /interface|pon|port/i.test(`${t?.title || ''} ${(t?.columns || []).join(' ')}`),
    ) || tables[0];

  const ports: PortBandwidthSample[] = [];
  if (ifaceTable && Array.isArray(ifaceTable.rows)) {
    for (const row of ifaceTable.rows.slice(0, 16)) {
      const cells = Array.isArray(row) ? row.map((c) => String(c ?? '').trim()) : [];
      const portName =
        cells.find((c) => /(pon|ge|xge|sfp|eth|uplink)/i.test(c)) ||
        cells[1] ||
        cells[0];
      if (!portName) continue;
      const status = cells.find((c) => /^(up|down|online|offline)$/i.test(c)) || 'Unknown';
      const nums = cells
        .slice(1)
        .map((c) => parseFloat(c.replace(/[^0-9.-]/g, '')))
        .filter((n) => Number.isFinite(n) && n >= 0);
      const inMb = nums.length >= 2 ? nums[nums.length - 2] : nums[0] ?? 0;
      const outMb = nums.length >= 2 ? nums[nums.length - 1] : 0;
      ports.push({
        port: portName,
        status,
        inMb,
        outMb,
        rxMbps: 0,
        txMbps: 0,
        utilizationPct: 0,
      });
    }
  }

  if (onuTotal === 0 && ports.length === 0) return null;

  const now = new Date();
  const label = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return {
    ts: now.toISOString(),
    label,
    onuOnline,
    onuOffline,
    onuTotal,
    regSuccessRate,
    totalBandwidthMbps: 0,
    utilizationPct: 0,
    ports,
  };
}

export const OltAnalyticsDashboard: React.FC<OltAnalyticsDashboardProps> = ({
  embedded = false,
  host = '',
  port = 80,
  brand = 'Generic',
  deviceName = '',
  isDemo = false,
  theme = 'light',
  liveSnapshot = null,
  onBack,
}) => {
  const [rangeHours, setRangeHours] = useState<TimeRangeHours>(24);
  const [selectedPort, setSelectedPort] = useState<string>('ALL');
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [data, setData] = useState<AnalyticsApiResponse | null>(null);

  const effectiveIsDemo =
    Boolean(isDemo) ||
    host.trim().toLowerCase() === 'demo.local' ||
    brand.trim().toLowerCase() === 'demo';

  const fetchAnalytics = useCallback(async () => {
    if (!effectiveIsDemo && !host.trim()) {
      setData(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (effectiveIsDemo) {
        qs.set('isDemo', '1');
      } else {
        qs.set('host', host.trim());
        qs.set('port', String(port || 80));
        qs.set('brand', brand || 'Generic');
      }
      const res = await fetch(`/api/olt/analytics?${qs.toString()}`);
      const json = (await res.json()) as AnalyticsApiResponse;
      if (!res.ok || !json.ok) {
        throw new Error('Failed to load 24h analytics');
      }
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch telemetry');
    } finally {
      setLoading(false);
    }
  }, [brand, effectiveIsDemo, host, port]);

  useEffect(() => {
    void fetchAnalytics();
  }, [fetchAnalytics]);

  useEffect(() => {
    setSelectedPort('ALL');
  }, [host, port, brand, effectiveIsDemo]);

  useEffect(() => {
    const id = window.setInterval(() => {
      void fetchAnalytics();
    }, 30000);
    return () => window.clearInterval(id);
  }, [fetchAnalytics]);

  const samples = useMemo<TelemetrySample[]>(() => {
    const backendSamples = Array.isArray(data?.samples) ? data.samples : [];
    const snap = !effectiveIsDemo ? extractSnapshotSample(liveSnapshot) : null;
    let combined = backendSamples;

    if (snap) {
      const last = backendSamples[backendSamples.length - 1];
      const shouldAppend =
        !last || Date.now() - Date.parse(last.ts) > 25_000;
      if (shouldAppend) {
        combined = [...backendSamples, snap];
      }
    }

    if (!combined.length) return [];

    const cutoffMs = Date.now() - rangeHours * 3600_000;
    const filtered = combined.filter((s) => {
      const t = Date.parse(s.ts);
      return Number.isNaN(t) ? true : t >= cutoffMs;
    });
    return filtered.length ? filtered : combined;
  }, [data?.samples, effectiveIsDemo, liveSnapshot, rangeHours]);

  const availablePorts = useMemo<string[]>(() => {
    const set = new Set<string>(data?.ports || []);
    for (const s of samples) {
      for (const p of s.ports || []) {
        if (p.port) set.add(p.port);
      }
    }
    return Array.from(set);
  }, [data?.ports, samples]);

  const chartSeries = useMemo(() => {
    return samples.map((s) => {
      if (selectedPort !== 'ALL') {
        const match = s.ports.find((p) => p.port === selectedPort);
        const rx = match ? match.rxMbps : 0;
        const tx = match ? match.txMbps : 0;
        return {
          label: s.label,
          rxMbps: rx,
          txMbps: tx,
          totalMbps: Math.round((rx + tx) * 10) / 10,
          utilizationPct: match ? match.utilizationPct : 0,
          onuOnline: s.onuOnline,
          onuOffline: s.onuOffline,
          onuTotal: s.onuTotal,
          regSuccessRate: s.regSuccessRate ?? 0,
        };
      }
      // Exclude uplink double-counting on aggregate PON ports if PON ports exist
      const ponPorts = s.ports.filter((p) => /pon/i.test(p.port));
      const activePorts = ponPorts.length ? ponPorts : s.ports;
      const rxSum = Math.round(activePorts.reduce((a, p) => a + p.rxMbps, 0) * 10) / 10;
      const txSum = Math.round(activePorts.reduce((a, p) => a + p.txMbps, 0) * 10) / 10;
      return {
        label: s.label,
        rxMbps: rxSum,
        txMbps: txSum,
        totalMbps: Math.round((rxSum + txSum) * 10) / 10 || s.totalBandwidthMbps,
        utilizationPct: s.utilizationPct,
        onuOnline: s.onuOnline,
        onuOffline: s.onuOffline,
        onuTotal: s.onuTotal,
        regSuccessRate: s.regSuccessRate ?? 0,
      };
    });
  }, [samples, selectedPort]);

  const latestPoint = chartSeries[chartSeries.length - 1] || null;
  const peakBandwidth = useMemo(() => {
    if (!chartSeries.length) return 0;
    return Math.max(...chartSeries.map((c) => c.totalMbps));
  }, [chartSeries]);

  const avgRegRate = useMemo(() => {
    const valid = chartSeries.filter((c) => c.onuTotal > 0);
    if (!valid.length) return null;
    const sum = valid.reduce((acc, c) => acc + c.regSuccessRate, 0);
    return Math.round((sum / valid.length) * 10) / 10;
  }, [chartSeries]);

  const latestPortBreakdown = useMemo<PortBandwidthSample[]>(() => {
    const last = samples[samples.length - 1];
    return last?.ports || [];
  }, [samples]);

  const isDark = theme === 'dark';
  const palette = isDark
    ? {
        bg: '#121316',
        card: '#1c1e23',
        border: '#2c2f36',
        text: '#eceef2',
        muted: '#9aa0ac',
        grid: '#272a32',
        rx: '#38bdf8',
        tx: '#818cf8',
        online: '#22c55e',
        offline: '#ef4444',
        rate: '#38bdf8',
        chipBg: '#252830',
        chipActiveBg: '#0b8fb5',
        chipActiveText: '#ffffff',
      }
    : {
        bg: '#f4f4f4',
        card: '#ffffff',
        border: '#e2e2e2',
        text: '#1c1b1f',
        muted: '#64748b',
        grid: '#edf0f5',
        rx: '#0b8fb5',
        tx: '#4f46e5',
        online: '#16a34a',
        offline: '#dc2626',
        rate: '#0b8fb5',
        chipBg: '#f1f5f9',
        chipActiveBg: '#0b8fb5',
        chipActiveText: '#ffffff',
      };

  const titleLabel = effectiveIsDemo
    ? 'Demo OLT · Simulated 24h Telemetry'
    : deviceName || host || 'OLT Telemetry';

  const hasBandwidthRates = chartSeries.some((p) => p.rxMbps > 0 || p.txMbps > 0);

  return (
    <div
      style={{
        background: embedded ? 'transparent' : palette.bg,
        color: palette.text,
        minHeight: embedded ? 'auto' : '100dvh',
        padding: embedded ? '0px' : '18px 16px calc(28px + env(safe-area-inset-bottom, 0px))',
        fontFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
        boxSizing: 'border-box',
      }}
    >
      <div style={{ maxWidth: '1040px', margin: '0 auto' }}>
        {!embedded && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              flexWrap: 'wrap',
              marginBottom: '16px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
              {onBack && (
                <button
                  type="button"
                  onClick={onBack}
                  style={{
                    border: `1px solid ${palette.border}`,
                    background: palette.card,
                    color: palette.text,
                    borderRadius: '10px',
                    padding: '8px 12px',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  ← Panel
                </button>
              )}
              <div style={{ minWidth: 0 }}>
                <h1
                  style={{
                    margin: 0,
                    fontSize: '20px',
                    fontWeight: 700,
                    letterSpacing: '-0.02em',
                    color: palette.text,
                  }}
                >
                  24h OLT Bandwidth &amp; ONU Registration
                </h1>
                <div
                  style={{
                    fontSize: '13px',
                    color: palette.muted,
                    marginTop: '2px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {titleLabel}
                  {!effectiveIsDemo && host ? ` · ${host}:${port} · ${brand}` : ''}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Filter Toolbar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
            marginBottom: '14px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {([24, 12, 6] as TimeRangeHours[]).map((h) => {
              const active = rangeHours === h;
              return (
                <button
                  key={h}
                  type="button"
                  onClick={() => setRangeHours(h)}
                  style={{
                    border: `1px solid ${active ? palette.chipActiveBg : palette.border}`,
                    background: active ? palette.chipActiveBg : palette.card,
                    color: active ? palette.chipActiveText : palette.text,
                    borderRadius: '10px',
                    padding: '6px 12px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Last {h}h
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <select
              aria-label="Select OLT port"
              value={selectedPort}
              onChange={(e) => setSelectedPort(e.target.value)}
              style={{
                border: `1px solid ${palette.border}`,
                background: palette.card,
                color: palette.text,
                borderRadius: '10px',
                padding: '6px 10px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <option value="ALL">All PON Ports</option>
              {availablePorts.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void fetchAnalytics()}
              disabled={loading}
              style={{
                border: `1px solid ${palette.border}`,
                background: palette.card,
                color: palette.text,
                borderRadius: '10px',
                padding: '6px 12px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: loading ? 'wait' : 'pointer',
                opacity: loading ? 0.7 : 1,
              }}
            >
              {loading ? 'Syncing…' : '↻ Refresh'}
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '10px',
            marginBottom: '14px',
          }}
        >
          <div
            style={{
              background: palette.card,
              border: `1px solid ${palette.border}`,
              borderRadius: '14px',
              padding: '12px 14px',
            }}
          >
            <div style={{ fontSize: '11px', fontWeight: 600, color: palette.muted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Active Throughput
            </div>
            <div
              style={{
                fontSize: '20px',
                fontWeight: 700,
                marginTop: '4px',
                fontVariantNumeric: 'tabular-nums',
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
              }}
            >
              {latestPoint ? `${latestPoint.totalMbps.toFixed(1)} Mbps` : '0.0 Mbps'}
            </div>
            <div style={{ fontSize: '12px', color: palette.muted, marginTop: '2px', fontVariantNumeric: 'tabular-nums' }}>
              Peak {peakBandwidth.toFixed(1)} Mbps
            </div>
          </div>

          <div
            style={{
              background: palette.card,
              border: `1px solid ${palette.border}`,
              borderRadius: '14px',
              padding: '12px 14px',
            }}
          >
            <div style={{ fontSize: '11px', fontWeight: 600, color: palette.muted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Port Utilization
            </div>
            <div
              style={{
                fontSize: '20px',
                fontWeight: 700,
                marginTop: '4px',
                fontVariantNumeric: 'tabular-nums',
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                color: latestPoint && latestPoint.utilizationPct >= 80 ? palette.offline : palette.rx,
              }}
            >
              {latestPoint ? `${latestPoint.utilizationPct.toFixed(1)}%` : '0.0%'}
            </div>
            <div style={{ fontSize: '12px', color: palette.muted, marginTop: '2px' }}>
              {selectedPort === 'ALL' ? 'PON aggregate' : selectedPort}
            </div>
          </div>

          <div
            style={{
              background: palette.card,
              border: `1px solid ${palette.border}`,
              borderRadius: '14px',
              padding: '12px 14px',
            }}
          >
            <div style={{ fontSize: '11px', fontWeight: 600, color: palette.muted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              ONU Registration Rate
            </div>
            <div
              style={{
                fontSize: '20px',
                fontWeight: 700,
                marginTop: '4px',
                fontVariantNumeric: 'tabular-nums',
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                color: palette.online,
              }}
            >
              {latestPoint && latestPoint.onuTotal > 0
                ? `${latestPoint.regSuccessRate.toFixed(1)}%`
                : '—'}
            </div>
            <div style={{ fontSize: '12px', color: palette.muted, marginTop: '2px', fontVariantNumeric: 'tabular-nums' }}>
              {avgRegRate !== null ? `24h avg ${avgRegRate.toFixed(1)}%` : 'Awaiting ONU poll'}
            </div>
          </div>

          <div
            style={{
              background: palette.card,
              border: `1px solid ${palette.border}`,
              borderRadius: '14px',
              padding: '12px 14px',
            }}
          >
            <div style={{ fontSize: '11px', fontWeight: 600, color: palette.muted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Registered ONUs
            </div>
            <div
              style={{
                fontSize: '20px',
                fontWeight: 700,
                marginTop: '4px',
                fontVariantNumeric: 'tabular-nums',
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
              }}
            >
              {latestPoint ? `${latestPoint.onuOnline} / ${latestPoint.onuTotal}` : '0 / 0'}
            </div>
            <div style={{ fontSize: '12px', color: palette.muted, marginTop: '2px', fontVariantNumeric: 'tabular-nums' }}>
              {latestPoint ? `${latestPoint.onuOffline} offline` : 'No device polled'}
            </div>
          </div>
        </div>

        {error && (
          <div
            style={{
              background: isDark ? 'rgba(220,38,38,0.14)' : '#fef2f2',
              border: `1px solid ${isDark ? 'rgba(239,68,68,0.4)' : '#fecaca'}`,
              color: palette.offline,
              borderRadius: '12px',
              padding: '10px 14px',
              fontSize: '13px',
              fontWeight: 600,
              marginBottom: '12px',
            }}
          >
            {error}
          </div>
        )}

        {!effectiveIsDemo && !host.trim() && (
          <div
            style={{
              background: palette.card,
              border: `1px solid ${palette.border}`,
              borderRadius: '16px',
              padding: '28px 18px',
              textAlign: 'center',
              color: palette.muted,
              fontSize: '14px',
            }}
          >
            Select and open an OLT from the panel to inspect its 24-hour port bandwidth utilization and ONU registration history.
          </div>
        )}

        {(effectiveIsDemo || host.trim()) && chartSeries.length === 0 && !loading && (
          <div
            style={{
              background: palette.card,
              border: `1px solid ${palette.border}`,
              borderRadius: '16px',
              padding: '24px 18px',
              textAlign: 'center',
              color: palette.muted,
              fontSize: '13px',
              lineHeight: 1.5,
            }}
          >
            No recorded telemetry intervals yet for <b>{host}</b>. Live samples record automatically every time this OLT is polled.
          </div>
        )}

        {chartSeries.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '14px' }}>
            {/* Chart 1: Port Bandwidth Utilization */}
            <div
              style={{
                background: palette.card,
                border: `1px solid ${palette.border}`,
                borderRadius: '16px',
                padding: '16px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'baseline',
                  gap: '10px',
                  flexWrap: 'wrap',
                  marginBottom: '10px',
                }}
              >
                <div>
                  <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: palette.text }}>
                    OLT Port Bandwidth Utilization (RX / TX Mbps)
                  </h2>
                  <div style={{ fontSize: '12px', color: palette.muted, marginTop: '2px' }}>
                    {selectedPort === 'ALL' ? 'Combined PON traffic' : `Interface ${selectedPort}`} · {chartSeries.length} interval{chartSeries.length === 1 ? '' : 's'}
                    {!hasBandwidthRates && !effectiveIsDemo ? ' · Rate delta calculates from consecutive polls' : ''}
                  </div>
                </div>
              </div>

              <div style={{ width: '100%', height: embedded ? 220 : 270 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartSeries} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                    <defs>
                      <linearGradient id="oltRxFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={palette.rx} stopOpacity={0.32} />
                        <stop offset="95%" stopColor={palette.rx} stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id="oltTxFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={palette.tx} stopOpacity={0.28} />
                        <stop offset="95%" stopColor={palette.tx} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke={palette.grid} strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="label"
                      stroke={palette.muted}
                      tick={{ fontSize: 11, fill: palette.muted }}
                      tickLine={false}
                      axisLine={{ stroke: palette.border }}
                    />
                    <YAxis
                      stroke={palette.muted}
                      tick={{ fontSize: 11, fill: palette.muted }}
                      tickLine={false}
                      axisLine={false}
                      unit="M"
                    />
                    <Tooltip
                      contentStyle={{
                        background: palette.card,
                        border: `1px solid ${palette.border}`,
                        borderRadius: '10px',
                        fontSize: '12px',
                        color: palette.text,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '6px' }} />
                    <Area
                      type="monotone"
                      dataKey="txMbps"
                      name="TX Downstream (Mbps)"
                      stroke={palette.tx}
                      strokeWidth={2}
                      fill="url(#oltTxFill)"
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="rxMbps"
                      name="RX Upstream (Mbps)"
                      stroke={palette.rx}
                      strokeWidth={2}
                      fill="url(#oltRxFill)"
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>

              {latestPortBreakdown.length > 0 && (
                <div
                  style={{
                    marginTop: '12px',
                    paddingTop: '10px',
                    borderTop: `1px solid ${palette.border}`,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                    gap: '8px',
                  }}
                >
                  {latestPortBreakdown.slice(0, 8).map((p) => (
                    <div
                      key={p.port}
                      style={{
                        border: `1px solid ${palette.border}`,
                        borderRadius: '10px',
                        padding: '8px 10px',
                        fontSize: '12px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, color: palette.text }}>{p.port}</div>
                        <div style={{ fontSize: '11px', color: palette.muted }}>
                          {p.status} · ↓{p.txMbps.toFixed(1)} ↑{p.rxMbps.toFixed(1)} Mbps
                        </div>
                      </div>
                      <div
                        style={{
                          fontWeight: 700,
                          fontVariantNumeric: 'tabular-nums',
                          fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                          color: p.utilizationPct >= 80 ? palette.offline : palette.rx,
                        }}
                      >
                        {p.utilizationPct.toFixed(1)}%
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Chart 2: ONU Registration Success Rate */}
            <div
              style={{
                background: palette.card,
                border: `1px solid ${palette.border}`,
                borderRadius: '16px',
                padding: '16px',
              }}
            >
              <div style={{ marginBottom: '10px' }}>
                <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: palette.text }}>
                  ONU Registration Success Rate (Last {rangeHours}h)
                </h2>
                <div style={{ fontSize: '12px', color: palette.muted, marginTop: '2px' }}>
                  Online vs Offline ONUs · Registration rate (%) against 98% SLA target
                </div>
              </div>

              <div style={{ width: '100%', height: embedded ? 220 : 270 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartSeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid stroke={palette.grid} strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="label"
                      stroke={palette.muted}
                      tick={{ fontSize: 11, fill: palette.muted }}
                      tickLine={false}
                      axisLine={{ stroke: palette.border }}
                    />
                    <YAxis
                      yAxisId="count"
                      stroke={palette.muted}
                      tick={{ fontSize: 11, fill: palette.muted }}
                      tickLine={false}
                      axisLine={false}
                      allowDecimals={false}
                    />
                    <YAxis
                      yAxisId="rate"
                      orientation="right"
                      domain={[0, 100]}
                      stroke={palette.rate}
                      tick={{ fontSize: 11, fill: palette.rate }}
                      tickLine={false}
                      axisLine={false}
                      unit="%"
                    />
                    <Tooltip
                      contentStyle={{
                        background: palette.card,
                        border: `1px solid ${palette.border}`,
                        borderRadius: '10px',
                        fontSize: '12px',
                        color: palette.text,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '6px' }} />
                    <ReferenceLine
                      yAxisId="rate"
                      y={98}
                      stroke={palette.muted}
                      strokeDasharray="4 4"
                      label={{ value: '98% SLA', position: 'insideTopRight', fill: palette.muted, fontSize: 10 }}
                    />
                    <Bar
                      yAxisId="count"
                      dataKey="onuOnline"
                      name="Online ONUs"
                      stackId="onu"
                      fill={palette.online}
                      radius={[0, 0, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Bar
                      yAxisId="count"
                      dataKey="onuOffline"
                      name="Offline ONUs"
                      stackId="onu"
                      fill={palette.offline}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Line
                      yAxisId="rate"
                      type="monotone"
                      dataKey="regSuccessRate"
                      name="Reg. Success (%)"
                      stroke={palette.rate}
                      strokeWidth={2.5}
                      dot={{ r: 2.5, fill: palette.rate }}
                      activeDot={{ r: 5 }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default OltAnalyticsDashboard;
