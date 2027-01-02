"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { get, set } from "idb-keyval";
import {
  Camera,
  CameraOff,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Download,
  Keyboard,
  Wifi,
  WifiOff,
  Clock,
  RefreshCw,
  SwitchCamera,
  Flashlight,
  ZoomIn,
  ArrowLeftRight,
} from "lucide-react";
import {
  calculateMinutesLate,
  calculateYearOfStudy,
  EntryReasonCode,
  extractRegNoFromQR,
  formatCutoffDisplay,
  formatEntryReason,
  formatLateDuration,
  formatYearLabel,
  getISTParts,
  parseRegisterNumber,
} from "@backend/shared/auParser";
import { ApiFetchError, apiFetch } from "@/lib/apiClient";
import { downloadCsv, excelText } from "@/lib/csvExport";
import { ConfirmModal } from "@/features/shared/ConfirmModal";
import { usePortalBootstrap } from "@/features/shared/PortalBootstrap";

export interface CachedStudent {
  regNo: string;
  name: string;
  department: string;
  batchYear: number;
}

export interface TodayEntry {
  id: string;
  regNo: string;
  studentName: string;
  department: string;
  yearOfStudy: number;
  timestamp: string;
  dateKey: string;
  minutesLate: number;
  entryReason?: string;
  recordedBy: string;
}

interface QueuedEntry {
  regNo: string;
  studentName: string;
  department: string;
  yearOfStudy: number;
  timestamp: string;
  dateKey: string;
  minutesLate: number;
  entryReason?: EntryReasonCode;
}

interface ToastState {
  type: "success" | "duplicate" | "error";
  message: string;
}

interface ScannerViewProps {
  cacheScope: string;
  username: string;
  cutoffTime: string;
  deptMap: Record<string, string>;
  initialTodayKey: string;
  initialEntries?: TodayEntry[];
  expectServerStream?: boolean;
}

function notifyAttendanceSync() {
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel("gatepass_attendance_sync");
      ch.postMessage({ type: "updated", at: Date.now() });
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel errors
  }
}

function mergeEntriesWithQueue(
  serverEntries: TodayEntry[],
  queue: QueuedEntry[],
  dateKey: string,
  username: string
): TodayEntry[] {
  const byReg = new Map<string, TodayEntry>();
  for (const entry of serverEntries) {
    if (entry.dateKey === dateKey) {
      byReg.set(entry.regNo, entry);
    }
  }
  for (const q of queue) {
    if (q.dateKey === dateKey && !byReg.has(q.regNo)) {
      byReg.set(q.regNo, {
        id: `offline-${q.regNo}-${q.dateKey}`,
        ...q,
        recordedBy: username,
      });
    }
  }
  return Array.from(byReg.values()).sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)
  );
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    const state = sharedAudioCtx.state as string;
    if (state !== "running" && state !== "closed") {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function unlockAudioElement(): boolean {
  try {
    const ctx = getAudioContext();
    if (!ctx) return false;
    if ((ctx.state as string) !== "running") {
      ctx.resume().catch(() => {});
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    }
    return (ctx.state as string) === "running";
  } catch {
    return false;
  }
}

function playBeepAndBuzz(type: "success" | "duplicate" | "error") {
  try {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      if (type === "success") {
        navigator.vibrate(80);
      } else if (type === "duplicate") {
        navigator.vibrate([260, 80, 260]);
      } else {
        navigator.vibrate(320);
      }
    }
  } catch {
    // Ignore vibration errors
  }

  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const triggerTone = () => {
      const now = ctx.currentTime;
      if (type === "success") {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.setValueAtTime(1175, now + 0.08);
        gain.gain.setValueAtTime(0.6, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.22);
        osc.start(now);
        osc.stop(now + 0.22);
      } else if (type === "duplicate") {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(330, now + 0.14);
        gain.gain.setValueAtTime(0.55, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.34);
        osc.start(now);
        osc.stop(now + 0.34);
      } else {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.frequency.setValueAtTime(220, now);
        gain.gain.setValueAtTime(0.6, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.32);
        osc.start(now);
        osc.stop(now + 0.32);
      }
    };

    if ((ctx.state as string) !== "running") {
      ctx.resume().then(triggerTone).catch(() => {});
    } else {
      triggerTone();
    }
  } catch {
    // Ignore audio errors
  }
}

const IstClock = memo(function IstClock({
  initialDateKey,
  onDateChange,
}: {
  initialDateKey: string;
  onDateChange: (nextDateKey: string) => void;
}) {
  const [clockText, setClockText] = useState("");
  const currentKeyRef = useRef(initialDateKey);

  useEffect(() => {
    currentKeyRef.current = initialDateKey;
  }, [initialDateKey]);

  useEffect(() => {
    const formatter = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    });
    const tick = () => {
      const now = new Date();
      setClockText(formatter.format(now));
      const key = getISTParts(now).dateKey;
      if (key !== currentKeyRef.current) {
        currentKeyRef.current = key;
        onDateChange(key);
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [onDateChange]);

  return <span>{clockText || "--:--:--"} IST</span>;
});

export function ScannerView({
  cacheScope,
  username,
  cutoffTime: initialCutoff,
  deptMap: initialDeptMap,
  initialTodayKey,
  initialEntries,
  expectServerStream = false,
}: ScannerViewProps) {
  const portalBootstrap = usePortalBootstrap();
  const portalBootstrapRef = useRef(portalBootstrap);
  portalBootstrapRef.current = portalBootstrap;
  const streamTodayConsumedRef = useRef(false);
  const idbStudentsKey = `gatepass_students_${cacheScope}_v3`;
  const idbQueueKey = `gatepass_offline_queue_${cacheScope}_v3`;
  const idbConfigKey = `gatepass_config_${cacheScope}_v3`;
  const idbTodayKey = `gatepass_today_${cacheScope}_v3`;

  const [todayDateKey, setTodayDateKey] = useState(initialTodayKey);
  const [cutoffTime, setCutoffTime] = useState(initialCutoff);
  const [deptMap, setDeptMap] = useState<Record<string, string>>(initialDeptMap);

  const [isOnline, setIsOnline] = useState(true);
  const [queuedCount, setQueuedCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);

  const [entries, setEntries] = useState<TodayEntry[]>(initialEntries || []);
  const skipInitialTodayFetchRef = useRef(Boolean(initialEntries));
  const [byRegNo, setByRegNo] = useState<Record<string, CachedStudent>>({});

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>(
    []
  );
  const camerasRef = useRef<Array<{ id: string; label: string }>>([]);
  camerasRef.current = cameras;
  const [activeCameraIdx, setActiveCameraIdx] = useState(0);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const torchOnRef = useRef(false);
  torchOnRef.current = torchOn;
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number } | null>(
    null
  );
  const [zoomLevel, setZoomLevel] = useState(1);

  const [manualRegNo, setManualRegNo] = useState("");
  const [manualReason, setManualReason] = useState<"NO_ID_CARD" | "DAMAGED_QR">(
    "NO_ID_CARD"
  );
  const [submittingManual, setSubmittingManual] = useState(false);
  const [confirmReasonEntry, setConfirmReasonEntry] =
    useState<TodayEntry | null>(null);
  const [reasonBusy, setReasonBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const mountedRef = useRef(true);
  const entriesRef = useRef<TodayEntry[]>([]);
  entriesRef.current = entries;
  const entriesEpochRef = useRef(0);
  const lastStudentsFetchRef = useRef(0);
  const todayDateKeyRef = useRef(todayDateKey);
  todayDateKeyRef.current = todayDateKey;

  const isSyncingRef = useRef(false);
  const syncBackoffMsRef = useRef(0);
  const nextSyncAllowedAtRef = useRef(0);
  const idbMutexRef = useRef<Promise<void>>(Promise.resolve());
  const inFlightRegNosRef = useRef<Set<string>>(new Set());

  const toastTimerRef = useRef<number | null>(null);
  const inspectTimerRef = useRef<number | null>(null);
  const nativeDetectorLoopRef = useRef<number | null>(null);
  const cameraStartSeqRef = useRef(0);
  const lastScanRef = useRef<{ value: string; time: number }>({
    value: "",
    time: 0,
  });
  const isScanningRef = useRef(false);
  const onQrScanRef = useRef<(decodedText: string) => void>(() => {});
  const scannerRef = useRef<{
    isScanning?: boolean;
    stop: () => Promise<void>;
    clear: () => void;
  } | null>(null);

  const withQueueLock = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = idbMutexRef.current.then(fn, fn);
    idbMutexRef.current = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }, []);

  const getActiveVideoTrack = (): MediaStreamTrack | null => {
    const videoEl = document.querySelector(
      "#qr-reader-viewport video"
    ) as HTMLVideoElement | null;
    const stream = videoEl?.srcObject as MediaStream | null;
    return stream?.getVideoTracks()?.[0] || null;
  };

  const safelyStopScanner = useCallback(async () => {
    if (inspectTimerRef.current !== null) {
      window.clearTimeout(inspectTimerRef.current);
      inspectTimerRef.current = null;
    }
    if (nativeDetectorLoopRef.current !== null) {
      window.clearInterval(nativeDetectorLoopRef.current);
      nativeDetectorLoopRef.current = null;
    }

    if (torchOnRef.current) {
      const track = getActiveVideoTrack();
      if (track) {
        try {
          await track.applyConstraints({
            advanced: [{ torch: false } as MediaTrackConstraintSet],
          });
        } catch {
          // Ignore torch off errors
        }
      }
    }

    const instance = scannerRef.current;
    scannerRef.current = null;

    if (instance) {
      try {
        if (isScanningRef.current || instance.isScanning) {
          await Promise.resolve(instance.stop()).catch(() => {});
        }
        instance.clear();
      } catch {
        // Safe guard
      }
    }

    isScanningRef.current = false;
    if (mountedRef.current) {
      setCameraActive(false);
      setCameraStarting(false);
      setTorchOn(false);
      setTorchSupported(false);
      setZoomRange(null);
      setZoomLevel(1);
    }
  }, []);

  const showToast = useCallback(
    (next: ToastState, options?: { silentAudio?: boolean }) => {
      if (!mountedRef.current) return;
      setToast(next);
      if (!options?.silentAudio) {
        playBeepAndBuzz(next.type);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setToast(null);
      }, 3200);
    },
    []
  );

  const persistSyncedEntriesCache = useCallback(
    (list: TodayEntry[], dateKey: string) => {
      const serverOnly = list.filter(
        (e) => e.dateKey === dateKey && !e.id.startsWith("offline-")
      );
      void set(idbTodayKey, { dateKey, entries: serverOnly }).catch(() => {});
    },
    [idbTodayKey]
  );

  const refreshTodayEntries = useCallback(async () => {
    if (!navigator.onLine) return;
    const epochBefore = entriesEpochRef.current;
    const activeKey = getISTParts(new Date()).dateKey;
    try {
      const todayData = await apiFetch<{ entries?: TodayEntry[] }>(
        "/api/attendance?range=today",
        { timeoutMs: 8000 }
      );
      const queue = await withQueueLock(async () => {
        return (await get<QueuedEntry[]>(idbQueueKey)) || [];
      }).catch(() => [] as QueuedEntry[]);
      const serverEntries = todayData.entries || [];
      await set(idbTodayKey, { dateKey: activeKey, entries: serverEntries }).catch(
        () => {}
      );
      if (mountedRef.current) {
        if (todayDateKeyRef.current !== activeKey) {
          setTodayDateKey(activeKey);
        }
        if (entriesEpochRef.current === epochBefore) {
          setEntries(
            mergeEntriesWithQueue(serverEntries, queue, activeKey, username)
          );
        }
      }
    } catch {
      // Offline / transient network errors keep cached entries visible
    }
  }, [idbQueueKey, idbTodayKey, username, withQueueLock]);

  const loadCacheAndToday = useCallback(async () => {
    const activeKey = getISTParts(new Date()).dateKey;
    let initialQueue: QueuedEntry[] = [];
    let cachedTodayServer: TodayEntry[] = [];

    try {
      const cached = await get<Record<string, CachedStudent>>(idbStudentsKey);
      if (cached && mountedRef.current) setByRegNo(cached);

      initialQueue = await withQueueLock(async () => {
        return (await get<QueuedEntry[]>(idbQueueKey)) || [];
      });
      if (mountedRef.current) setQueuedCount(initialQueue.length);

      const storedToday = await get<{
        dateKey?: string;
        entries?: TodayEntry[];
      }>(idbTodayKey);
      if (storedToday?.dateKey === activeKey && Array.isArray(storedToday.entries)) {
        cachedTodayServer = storedToday.entries;
      }

      const seedEntries =
        initialEntries &&
        initialEntries.length > 0 &&
        activeKey === initialTodayKey &&
        entriesRef.current.length === 0
          ? initialEntries
          : cachedTodayServer;

      if (mountedRef.current) {
        setTodayDateKey(activeKey);
        setEntries(
          mergeEntriesWithQueue(seedEntries, initialQueue, activeKey, username)
        );
      }

      const cfg = await get<{
        cutoffTime: string;
        deptMap: Record<string, string>;
      }>(idbConfigKey);
      if (cfg && mountedRef.current) {
        setCutoffTime(cfg.cutoffTime);
        setDeptMap(cfg.deptMap);
      }
    } catch {
      // Ignore IDB errors
    }

    if (!navigator.onLine) return;

    const epochBefore = entriesEpochRef.current;
    const unconsumedStream =
      !streamTodayConsumedRef.current && portalBootstrapRef.current?.todayEntries;
    if (unconsumedStream && activeKey === initialTodayKey) {
      streamTodayConsumedRef.current = true;
    }
    const useInitialToday = skipInitialTodayFetchRef.current;
    skipInitialTodayFetchRef.current = false;
    const skipTodayApiFetch = Boolean(
      (useInitialToday && activeKey === initialTodayKey) ||
        (unconsumedStream && activeKey === initialTodayKey) ||
        (expectServerStream &&
          !streamTodayConsumedRef.current &&
          !portalBootstrapRef.current?.failed.todayEntries &&
          activeKey === initialTodayKey)
    );

    try {
      const [cacheData, todayData] = await Promise.all([
        apiFetch<{
          students?: Record<string, CachedStudent>;
          cutoffTime?: string;
          deptMap?: Record<string, string>;
        }>("/api/students/cache", { timeoutMs: 12000 }),
        skipTodayApiFetch
          ? Promise.resolve<{ entries: TodayEntry[] | null }>({
              entries:
                (unconsumedStream && activeKey === initialTodayKey
                  ? unconsumedStream
                  : null) ||
                (useInitialToday && activeKey === initialTodayKey
                  ? initialEntries || []
                  : null),
            })
          : apiFetch<{ entries?: TodayEntry[] }>("/api/attendance?range=today", {
              timeoutMs: 8000,
            }),
      ]);

      lastStudentsFetchRef.current = Date.now();
      const map: Record<string, CachedStudent> = cacheData.students || {};
      if (mountedRef.current) {
        setByRegNo(map);
        if (cacheData.cutoffTime) setCutoffTime(cacheData.cutoffTime);
        if (cacheData.deptMap) setDeptMap(cacheData.deptMap);
      }
      await set(idbStudentsKey, map).catch(() => {});
      await set(idbConfigKey, {
        cutoffTime: cacheData.cutoffTime || initialCutoff,
        deptMap: cacheData.deptMap || initialDeptMap,
      }).catch(() => {});

      if (todayData.entries !== null) {
        const latestQueue = await withQueueLock(async () => {
          return (await get<QueuedEntry[]>(idbQueueKey)) || [];
        }).catch(() => initialQueue);
        const serverEntries = todayData.entries || [];
        await set(idbTodayKey, {
          dateKey: activeKey,
          entries: serverEntries,
        }).catch(() => {});

        if (mountedRef.current && entriesEpochRef.current === epochBefore) {
          setEntries(
            mergeEntriesWithQueue(serverEntries, latestQueue, activeKey, username)
          );
        }
      }
    } catch {
      // Offline fallback active
    }
  }, [
    expectServerStream,
    idbConfigKey,
    idbQueueKey,
    idbStudentsKey,
    idbTodayKey,
    initialCutoff,
    initialDeptMap,
    initialEntries,
    initialTodayKey,
    username,
    withQueueLock,
  ]);

  const handleDateRollover = useCallback(
    async (nextDateKey: string) => {
      entriesEpochRef.current += 1;
      setTodayDateKey(nextDateKey);
      const queue = await withQueueLock(async () => {
        return (await get<QueuedEntry[]>(idbQueueKey)) || [];
      }).catch(() => [] as QueuedEntry[]);
      if (!mountedRef.current) return;
      setEntries(mergeEntriesWithQueue([], queue, nextDateKey, username));
      if (navigator.onLine) {
        void loadCacheAndToday();
      }
    },
    [idbQueueKey, loadCacheAndToday, username, withQueueLock]
  );

  useEffect(() => {
    const streamed = portalBootstrap?.todayEntries;
    if (!streamed || streamTodayConsumedRef.current) return;
    streamTodayConsumedRef.current = true;
    const activeKey = getISTParts(new Date()).dateKey;
    if (activeKey !== initialTodayKey) return;

    void (async () => {
      await set(idbTodayKey, { dateKey: activeKey, entries: streamed }).catch(
        () => {}
      );
      const latestQueue = await withQueueLock(async () => {
        return (await get<QueuedEntry[]>(idbQueueKey)) || [];
      }).catch(() => [] as QueuedEntry[]);
      if (!mountedRef.current) return;
      if (entriesEpochRef.current === 0) {
        setEntries(
          mergeEntriesWithQueue(streamed, latestQueue, activeKey, username)
        );
      } else {
        void refreshTodayEntries();
      }
    })();
  }, [
    idbQueueKey,
    idbTodayKey,
    initialTodayKey,
    portalBootstrap?.todayEntries,
    refreshTodayEntries,
    username,
    withQueueLock,
  ]);

  useEffect(() => {
    if (!expectServerStream || streamTodayConsumedRef.current) return;
    if (portalBootstrap?.failed.todayEntries) {
      streamTodayConsumedRef.current = true;
      void refreshTodayEntries();
      return;
    }
    const timer = window.setTimeout(() => {
      if (!streamTodayConsumedRef.current) {
        streamTodayConsumedRef.current = true;
        void refreshTodayEntries();
      }
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [expectServerStream, portalBootstrap?.failed.todayEntries, refreshTodayEntries]);

  const flushOfflineQueue = useCallback(
    async (force = false) => {
      if (!navigator.onLine || isSyncingRef.current) return;
      if (!force && Date.now() < nextSyncAllowedAtRef.current) return;

      const snapshot = await withQueueLock(async () => {
        return (await get<QueuedEntry[]>(idbQueueKey)) || [];
      }).catch(() => [] as QueuedEntry[]);

      if (snapshot.length === 0) {
        if (mountedRef.current) setQueuedCount(0);
        return;
      }

      isSyncingRef.current = true;
      if (mountedRef.current) setIsSyncing(true);

      let didSync = false;
      let totalSkipped = 0;
      const skippedSamples: string[] = [];
      try {
        // Upload in safe <=500 batches matching backend API limits
        for (let offset = 0; offset < snapshot.length; offset += 500) {
          const batch = snapshot.slice(offset, offset + 500);
          const syncRes = await apiFetch<{
            syncedCount?: number;
            skippedCount?: number;
            skippedRegNos?: string[];
          }>("/api/attendance/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entries: batch }),
            timeoutMs: 15000,
          });
          totalSkipped += syncRes.skippedCount || 0;
          if (Array.isArray(syncRes.skippedRegNos)) {
            skippedSamples.push(...syncRes.skippedRegNos);
          }

          const sentMeta = new Map(
            batch.map((q) => [
              `${q.regNo}:${q.dateKey}`,
              { timestamp: q.timestamp, entryReason: q.entryReason },
            ])
          );
          await withQueueLock(async () => {
            const latest = (await get<QueuedEntry[]>(idbQueueKey)) || [];
            // Preserve any queue item modified concurrently mid-flight (e.g. reason toggle)
            const remaining = latest.filter((q) => {
              const sent = sentMeta.get(`${q.regNo}:${q.dateKey}`);
              if (!sent) return true;
              return (
                sent.timestamp !== q.timestamp ||
                sent.entryReason !== q.entryReason
              );
            });
            await set(idbQueueKey, remaining);
            if (mountedRef.current) setQueuedCount(remaining.length);
          });
          didSync = true;
        }

        syncBackoffMsRef.current = 0;
        nextSyncAllowedAtRef.current = 0;
        entriesEpochRef.current += 1;
        await refreshTodayEntries();
        notifyAttendanceSync();

        if (totalSkipped > 0 && mountedRef.current) {
          showToast(
            {
              type: "error",
              message: `${totalSkipped} offline scan(s) skipped (clock skew or invalid ID${
                skippedSamples.length > 0
                  ? `: ${skippedSamples.slice(0, 3).join(", ")}`
                  : ""
              }).`,
            },
            { silentAudio: true }
          );
        }
      } catch (err) {
        if (err instanceof ApiFetchError && err.redirected) {
          return;
        }
        if (didSync) {
          entriesEpochRef.current += 1;
          await refreshTodayEntries();
          notifyAttendanceSync();
        }
        syncBackoffMsRef.current = syncBackoffMsRef.current
          ? Math.min(60000, syncBackoffMsRef.current * 2)
          : 5000;
        nextSyncAllowedAtRef.current = Date.now() + syncBackoffMsRef.current;
      } finally {
        isSyncingRef.current = false;
        if (mountedRef.current) setIsSyncing(false);
      }
    },
    [idbQueueKey, refreshTodayEntries, showToast, withQueueLock]
  );

  useEffect(() => {
    setIsOnline(navigator.onLine);
    const unlockAudio = () => {
      if (unlockAudioElement()) {
        window.removeEventListener("touchend", unlockAudio);
        window.removeEventListener("click", unlockAudio);
      }
    };
    window.addEventListener("touchend", unlockAudio, { passive: true });
    window.addEventListener("click", unlockAudio, { passive: true });
    return () => {
      window.removeEventListener("touchend", unlockAudio);
      window.removeEventListener("click", unlockAudio);
    };
  }, []);

  useEffect(() => {
    void loadCacheAndToday();
  }, [loadCacheAndToday]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      syncBackoffMsRef.current = 0;
      nextSyncAllowedAtRef.current = 0;
      void flushOfflineQueue(true);
      void loadCacheAndToday();
    };
    const onOffline = () => setIsOnline(false);
    const onVisibility = () => {
      const liveDateKey = getISTParts(new Date()).dateKey;
      if (liveDateKey !== todayDateKeyRef.current) {
        void handleDateRollover(liveDateKey);
      }
      if (document.visibilityState === "visible" && navigator.onLine) {
        void flushOfflineQueue();
        if (Date.now() - lastStudentsFetchRef.current > 20 * 60_000) {
          void loadCacheAndToday();
        } else {
          void refreshTodayEntries();
        }
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);

    const syncTimer = window.setInterval(() => {
      if (navigator.onLine) void flushOfflineQueue();
    }, 5000);
    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        if (Date.now() - lastStudentsFetchRef.current > 20 * 60_000) {
          void loadCacheAndToday();
        } else {
          void refreshTodayEntries();
        }
      }
    }, 10000);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(syncTimer);
      window.clearInterval(refreshTimer);
    };
  }, [flushOfflineQueue, handleDateRollover, loadCacheAndToday, refreshTodayEntries]);

  const queueOffline = useCallback(
    async (
      regNo: string,
      studentName: string,
      department: string,
      yearOfStudy: number,
      minutesLate: number,
      now: Date,
      dateKey: string,
      entryReason: EntryReasonCode
    ): Promise<boolean> => {
      let result: {
        duplicate?: QueuedEntry;
        item?: QueuedEntry;
        nextQueueLength: number;
      };
      try {
        result = await withQueueLock(async () => {
          const queue = (await get<QueuedEntry[]>(idbQueueKey)) || [];
          const dup = queue.find(
            (q) => q.regNo === regNo && q.dateKey === dateKey
          );
          if (dup) {
            return { duplicate: dup, nextQueueLength: queue.length };
          }

          const item: QueuedEntry = {
            regNo,
            studentName,
            department,
            yearOfStudy,
            timestamp: now.toISOString(),
            dateKey,
            minutesLate,
            entryReason,
          };
          const nextQueue = [...queue, item];
          await set(idbQueueKey, nextQueue);
          return { item, nextQueueLength: nextQueue.length };
        });
      } catch {
        showToast({
          type: "error",
          message: "Device storage unavailable — unable to save offline entry.",
        });
        return false;
      }

      if (result.duplicate) {
        showToast({
          type: "duplicate",
          message: `Already logged today at ${
            getISTParts(new Date(result.duplicate.timestamp)).timeFormatted
          }`,
        });
        return false;
      }

      if (!result.item || !mountedRef.current) return false;

      setQueuedCount(result.nextQueueLength);
      entriesEpochRef.current += 1;
      const queuedDisplayEntry: TodayEntry = {
        id: `offline-${regNo}-${dateKey}`,
        ...result.item,
        recordedBy: username,
      };
      setEntries((prev) => {
        if (prev.some((e) => e.regNo === regNo && e.dateKey === dateKey)) {
          return prev;
        }
        return [queuedDisplayEntry, ...prev];
      });

      showToast({
        type: "success",
        message: `${studentName} • ${department} ${formatYearLabel(
          yearOfStudy
        )} • ${formatLateDuration(minutesLate)} late (Queued)`,
      });
      return true;
    },
    [idbQueueKey, showToast, username, withQueueLock]
  );

  const recordByRegNo = useCallback(
    async (
      regNo: string,
      entryReason: EntryReasonCode = "QR_SCAN"
    ): Promise<boolean> => {
      if (inFlightRegNosRef.current.has(regNo)) {
        return false;
      }
      inFlightRegNosRef.current.add(regNo);

      try {
        const now = new Date();
        const { dateKey } = getISTParts(now);

        const existingLocal = entriesRef.current.find(
          (e) => e.regNo === regNo && e.dateKey === dateKey
        );
        if (existingLocal) {
          showToast({
            type: "duplicate",
            message: `Already logged today at ${
              getISTParts(new Date(existingLocal.timestamp)).timeFormatted
            }`,
          });
          return false;
        }

        const parsed = parseRegisterNumber(regNo, deptMap, now);
        if (!parsed) {
          showToast({
            type: "error",
            message: "Invalid 12-digit Register Number",
          });
          return false;
        }

        const cached = byRegNo[regNo];
        const studentName = cached?.name || "UNREGISTERED";
        const department = cached?.department || parsed.department;
        const yearOfStudy = cached
          ? calculateYearOfStudy(cached.batchYear, now)
          : parsed.yearOfStudy;
        const minutesLate = calculateMinutesLate(now, cutoffTime);

        if (!navigator.onLine) {
          return await queueOffline(
            regNo,
            studentName,
            department,
            yearOfStudy,
            minutesLate,
            now,
            dateKey,
            entryReason
          );
        }

        try {
          const data = await apiFetch<{ entry: TodayEntry }>("/api/attendance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              regNo,
              timestamp: now.toISOString(),
              entryReason,
            }),
            timeoutMs: 8000,
          });

          const created = data.entry;
          entriesEpochRef.current += 1;
          setEntries((prev) => {
            if (
              prev.some(
                (e) => e.regNo === created.regNo && e.dateKey === created.dateKey
              )
            ) {
              return prev;
            }
            const next = [created, ...prev];
            persistSyncedEntriesCache(next, dateKey);
            return next;
          });
          notifyAttendanceSync();
          showToast({
            type: "success",
            message: `${created.studentName} • ${
              created.department
            } ${formatYearLabel(created.yearOfStudy)} • ${formatLateDuration(
              created.minutesLate
            )} late`,
          });
          return true;
        } catch (err) {
          if (err instanceof ApiFetchError) {
            if (err.redirected) return false;
            if (err.status === 409) {
              const errData = (err.data || {}) as { existingTimestamp?: string };
              void refreshTodayEntries();
              showToast({
                type: "duplicate",
                message: `Already logged today at ${
                  errData.existingTimestamp
                    ? getISTParts(new Date(errData.existingTimestamp))
                        .timeFormatted
                    : "earlier today"
                }`,
              });
              return false;
            }
            if (err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) {
              showToast({
                type: "error",
                message: err.message || "Failed to record attendance",
              });
              return false;
            }
          }

          return await queueOffline(
            regNo,
            studentName,
            department,
            yearOfStudy,
            minutesLate,
            now,
            dateKey,
            entryReason
          );
        }
      } finally {
        inFlightRegNosRef.current.delete(regNo);
      }
    },
    [byRegNo, cutoffTime, deptMap, persistSyncedEntriesCache, queueOffline, refreshTodayEntries, showToast]
  );

  const handleQrDecoded = useCallback(
    (decodedText: string) => {
      const nowMs = Date.now();
      if (
        lastScanRef.current.value === decodedText &&
        nowMs - lastScanRef.current.time < 3500
      ) {
        return;
      }
      lastScanRef.current = { value: decodedText, time: nowMs };

      const extracted = extractRegNoFromQR(decodedText);
      if (!extracted.valid || !extracted.regNo) {
        showToast({
          type: "error",
          message: extracted.error || "Not a valid Anna University ID QR",
        });
        return;
      }
      void recordByRegNo(extracted.regNo);
    },
    [recordByRegNo, showToast]
  );

  useEffect(() => {
    onQrScanRef.current = handleQrDecoded;
  }, [handleQrDecoded]);

  const inspectTrackCapabilities = useCallback(() => {
    if (!mountedRef.current) return;
    const track = getActiveVideoTrack();
    if (!track || typeof track.getCapabilities !== "function") return;
    const caps = track.getCapabilities() as {
      torch?: boolean;
      zoom?: { min: number; max: number };
      focusMode?: string[];
    };
    setTorchSupported(Boolean(caps.torch));
    if (caps.zoom && caps.zoom.max > 1) {
      setZoomRange({ min: caps.zoom.min || 1, max: Math.min(3, caps.zoom.max) });
    }
    if (caps.focusMode?.includes("continuous")) {
      track
        .applyConstraints({
          advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
        })
        .catch(() => {});
    }
  }, []);

  const toggleTorch = async () => {
    const track = getActiveVideoTrack();
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      if (mountedRef.current) setTorchOn(next);
    } catch {
      showToast({ type: "error", message: "Flashlight unavailable on this camera" });
    }
  };

  const cycleZoom = async () => {
    const track = getActiveVideoTrack();
    if (!track || !zoomRange) return;
    const rawSteps = [zoomRange.min, 1.5, 2, zoomRange.max].filter(
      (z) => z >= zoomRange.min && z <= zoomRange.max
    );
    const steps = Array.from(new Set(rawSteps.map((z) => Number(z.toFixed(1))))).sort(
      (a, b) => a - b
    );
    if (steps.length <= 1) return;
    const nextZoom =
      steps[(steps.indexOf(zoomLevel) + 1) % steps.length] || steps[0];
    try {
      await track.applyConstraints({
        advanced: [{ zoom: nextZoom } as MediaTrackConstraintSet],
      });
      if (mountedRef.current) setZoomLevel(nextZoom);
    } catch {
      // Ignore unsupported zoom
    }
  };

  const startCameraWithDevice = useCallback(
    async (explicitIdx?: number) => {
      const seq = ++cameraStartSeqRef.current;
      setCameraError("");
      setCameraStarting(true);
      await safelyStopScanner();

      if (!mountedRef.current || cameraStartSeqRef.current !== seq) {
        return;
      }

      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import(
          "html5-qrcode"
        );
        if (!mountedRef.current || cameraStartSeqRef.current !== seq) {
          return;
        }

        const currentCameras = camerasRef.current;
        let cameraTarget: string | { facingMode: string } = {
          facingMode: "environment",
        };
        let selectedLabel = "";
        if (typeof explicitIdx === "number" && currentCameras[explicitIdx]) {
          const chosen = currentCameras[explicitIdx];
          setActiveCameraIdx(explicitIdx);
          cameraTarget = chosen.id;
          selectedLabel = chosen.label;
          try {
            window.sessionStorage.setItem("gatepass_cam_id", chosen.id);
          } catch {
            // Ignore sessionStorage errors
          }
        } else {
          try {
            const cachedCamId = window.sessionStorage.getItem("gatepass_cam_id");
            if (cachedCamId) {
              cameraTarget = cachedCamId;
              selectedLabel =
                currentCameras.find((c) => c.id === cachedCamId)?.label || "";
            }
          } catch {
            // Ignore sessionStorage errors
          }
        }

        const isFront = /front|user|selfie|facetime/i.test(selectedLabel);
        const html5QrCode = new Html5Qrcode("qr-reader-viewport", {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          verbose: false,
        });
        scannerRef.current = html5QrCode;

        const runStart = async (
          target: string | { facingMode: string },
          resMode: "hd" | "relaxed" | "bare"
        ) => {
          const baseConstraint =
            typeof target === "string"
              ? { deviceId: { exact: target } }
              : { facingMode: { ideal: "environment" } };

          const videoConstraints =
            resMode === "hd"
              ? {
                  ...baseConstraint,
                  width: { min: 720, ideal: 1920 },
                  height: { min: 720, ideal: 1080 },
                }
              : resMode === "relaxed"
              ? {
                  ...baseConstraint,
                  width: { ideal: 1280 },
                  height: { ideal: 720 },
                }
              : baseConstraint;

          await html5QrCode.start(
            target,
            {
              fps: 12,
              disableFlip: !isFront,
              videoConstraints,
            },
            (decodedText) => onQrScanRef.current(decodedText),
            () => {}
          );
        };

        try {
          await runStart(cameraTarget, "hd");
        } catch (startErr) {
          const errText =
            startErr instanceof Error
              ? `${startErr.name} ${startErr.message}`
              : String(startErr ?? "");

          if (/permission|notallowed|security/i.test(errText)) {
            throw startErr;
          }

          // First relax resolution on the exact chosen camera before switching back to environment
          try {
            await runStart(cameraTarget, "relaxed");
          } catch (relaxedErr) {
            const relText =
              relaxedErr instanceof Error
                ? `${relaxedErr.name} ${relaxedErr.message}`
                : String(relaxedErr ?? "");
            if (/permission|notallowed|security/i.test(relText)) {
              throw relaxedErr;
            }
            if (typeof cameraTarget === "string") {
              try {
                window.sessionStorage.removeItem("gatepass_cam_id");
              } catch {
                // Ignore
              }
              await runStart({ facingMode: "environment" }, "bare");
            } else {
              await runStart({ facingMode: "environment" }, "bare");
            }
          }
        }

        if (!mountedRef.current || cameraStartSeqRef.current !== seq) {
          await Promise.resolve(html5QrCode.stop()).catch(() => {});
          try {
            html5QrCode.clear();
          } catch {
            // Safe guard
          }
          if (scannerRef.current === html5QrCode) {
            scannerRef.current = null;
          }
          return;
        }

        const activeVid = document.querySelector(
          "#qr-reader-viewport video"
        ) as HTMLVideoElement | null;
        if (activeVid && activeVid.paused) {
          try {
            await activeVid.play();
          } catch {
            setCameraError(
              "Autoplay blocked on this device — tap Start Camera to activate preview."
            );
            await Promise.resolve(html5QrCode.stop()).catch(() => {});
            try {
              html5QrCode.clear();
            } catch {}
            scannerRef.current = null;
            setCameraActive(false);
            setCameraStarting(false);
            return;
          }
        }

        isScanningRef.current = true;
        setCameraActive(true);
        setCameraStarting(false);
        inspectTimerRef.current = window.setTimeout(inspectTrackCapabilities, 250);

        // Full-resolution native BarcodeDetector fast-pass directly on <video> (no canvas downscale)
        const BarcodeDetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts?: { formats?: string[] }) => {
              detect: (
                src: HTMLVideoElement
              ) => Promise<Array<{ rawValue?: string }>>;
            };
          }
        ).BarcodeDetector;
        if (BarcodeDetectorCtor) {
          try {
            const detector = new BarcodeDetectorCtor({ formats: ["qr_code"] });
            let busy = false;
            nativeDetectorLoopRef.current = window.setInterval(() => {
              if (busy || !mountedRef.current || !isScanningRef.current) return;
              const vid = document.querySelector(
                "#qr-reader-viewport video"
              ) as HTMLVideoElement | null;
              if (!vid || vid.readyState < 2 || vid.videoWidth === 0) return;
              busy = true;
              void detector
                .detect(vid)
                .then((codes) => {
                  if (codes.length > 0 && codes[0]?.rawValue) {
                    onQrScanRef.current(codes[0].rawValue);
                  }
                })
                .catch(() => {})
                .finally(() => {
                  busy = false;
                });
            }, 90);
          } catch {
            // Native BarcodeDetector fallback handled by html5-qrcode
          }
        }

        // Enumerate devices cleanly without spawning a 2nd competing getUserMedia stream
        if (
          camerasRef.current.length === 0 &&
          typeof navigator !== "undefined" &&
          navigator.mediaDevices?.enumerateDevices
        ) {
          void navigator.mediaDevices
            .enumerateDevices()
            .then((devices) => {
              if (!mountedRef.current) return;
              const list = devices
                .filter((d) => d.kind === "videoinput" && d.deviceId)
                .map((d, idx) => ({
                  id: d.deviceId,
                  label: d.label || `Camera ${idx + 1}`,
                }));
              if (list.length === 0) return;
              setCameras(list);
              if (typeof explicitIdx !== "number") {
                const backIdx = list.findIndex((c) =>
                  /back|rear|environment/i.test(c.label)
                );
                const chosenIdx = backIdx >= 0 ? backIdx : 0;
                setActiveCameraIdx(chosenIdx);
                try {
                  window.sessionStorage.setItem(
                    "gatepass_cam_id",
                    list[chosenIdx].id
                  );
                } catch {
                  // Ignore
                }
              }
            })
            .catch(() => {});
        }
      } catch (err) {
        if (mountedRef.current && cameraStartSeqRef.current === seq) {
          scannerRef.current = null;
          isScanningRef.current = false;
          setCameraActive(false);
          setCameraStarting(false);
          const rawMsg =
            err instanceof Error
              ? `${err.name} ${err.message}`
              : typeof err === "string" && err.trim()
              ? err
              : "Unable to access camera. Use Manual Register No input.";
          setCameraError(
            /permission|notallowed/i.test(rawMsg)
              ? "Camera permission denied. Allow camera access or use Manual Register No below."
              : rawMsg
          );
        }
      }
    },
    [inspectTrackCapabilities, safelyStopScanner]
  );

  useEffect(() => {
    mountedRef.current = true;
    void startCameraWithDevice();
    return () => {
      mountedRef.current = false;
      cameraStartSeqRef.current += 1;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (inspectTimerRef.current !== null) {
        window.clearTimeout(inspectTimerRef.current);
        inspectTimerRef.current = null;
      }
      void safelyStopScanner();
    };
  }, [safelyStopScanner, startCameraWithDevice]);

  const confirmSwitchEntryReason = useCallback(async () => {
    if (!confirmReasonEntry || reasonBusy) return;
    const entry = confirmReasonEntry;
    const previousReason = entry.entryReason;
    const nextReason: "NO_ID_CARD" | "DAMAGED_QR" =
      entry.entryReason === "NO_ID_CARD" ? "DAMAGED_QR" : "NO_ID_CARD";

    setReasonBusy(true);
    entriesEpochRef.current += 1;
    setEntries((prev) =>
      prev.map((item) =>
        item.id === entry.id ||
        (item.regNo === entry.regNo && item.dateKey === entry.dateKey)
          ? { ...item, entryReason: nextReason }
          : item
      )
    );

    const updatedOfflineQueue = await withQueueLock(async () => {
      const queue = (await get<QueuedEntry[]>(idbQueueKey)) || [];
      let touched = false;
      const nextQueue = queue.map((q) => {
        if (q.regNo === entry.regNo && q.dateKey === entry.dateKey) {
          touched = true;
          return { ...q, entryReason: nextReason };
        }
        return q;
      });
      if (touched) {
        await set(idbQueueKey, nextQueue);
      }
      return touched;
    }).catch(() => false);

    const revertLocal = async () => {
      entriesEpochRef.current += 1;
      setEntries((prev) =>
        prev.map((item) =>
          item.id === entry.id ||
          (item.regNo === entry.regNo && item.dateKey === entry.dateKey)
            ? { ...item, entryReason: previousReason }
            : item
        )
      );
      if (updatedOfflineQueue) {
        await withQueueLock(async () => {
          const queue = (await get<QueuedEntry[]>(idbQueueKey)) || [];
          const reverted = queue.map((q) =>
            q.regNo === entry.regNo && q.dateKey === entry.dateKey
              ? { ...q, entryReason: previousReason as EntryReasonCode }
              : q
          );
          await set(idbQueueKey, reverted);
        }).catch(() => {});
      }
    };

    try {
      if (updatedOfflineQueue) {
        if (navigator.onLine) {
          void flushOfflineQueue(true);
        }
        showToast(
          {
            type: "success",
            message: `Updated queued entry → ${formatEntryReason(nextReason)}`,
          },
          { silentAudio: true }
        );
        return;
      }

      if (!navigator.onLine) {
        await revertLocal();
        showToast(
          {
            type: "error",
            message: "Must be online to modify an already-synced entry.",
          },
          { silentAudio: true }
        );
        return;
      }

      const data = await apiFetch<{ entry?: TodayEntry }>(
        "/api/attendance/reason",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: entry.id,
            regNo: entry.regNo,
            dateKey: entry.dateKey,
            entryReason: nextReason,
          }),
          timeoutMs: 8000,
        }
      );

      if (data.entry && mountedRef.current) {
        const updatedEntry = data.entry;
        entriesEpochRef.current += 1;
        setEntries((prev) => {
          const next = prev.map((item) =>
            item.id === entry.id ||
            (item.regNo === updatedEntry.regNo &&
              item.dateKey === updatedEntry.dateKey)
              ? updatedEntry
              : item
          );
          persistSyncedEntriesCache(next, updatedEntry.dateKey);
          return next;
        });
      }
      notifyAttendanceSync();
      showToast(
        {
          type: "success",
          message: `Updated ${entry.studentName} → ${formatEntryReason(
            nextReason
          )}`,
        },
        { silentAudio: true }
      );
    } catch (err) {
      if (err instanceof ApiFetchError && err.redirected) return;
      await revertLocal();
      showToast(
        {
          type: "error",
          message:
            err instanceof Error
              ? err.message
              : "Failed to update entry reason",
        },
        { silentAudio: true }
      );
    } finally {
      if (mountedRef.current) {
        setReasonBusy(false);
        setConfirmReasonEntry(null);
      }
    }
  }, [confirmReasonEntry, flushOfflineQueue, idbQueueKey, reasonBusy, showToast, withQueueLock]);

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualRegNo.trim();
    if (!/^\d{12}$/.test(cleaned)) {
      showToast({
        type: "error",
        message: "Enter a valid 12-digit Register Number",
      });
      return;
    }
    setSubmittingManual(true);
    try {
      const ok = await recordByRegNo(cleaned, manualReason);
      if (ok) {
        setManualRegNo("");
        setManualReason("NO_ID_CARD");
      }
    } finally {
      if (mountedRef.current) setSubmittingManual(false);
    }
  };

  const manualPreview = /^\d{12}$/.test(manualRegNo.trim())
    ? byRegNo[manualRegNo.trim()] || null
    : null;

  const handleDownloadCsv = () => {
    const headers = [
      "Date",
      "Time (IST)",
      "Register No",
      "Student Name",
      "Department",
      "Year",
      "Late Duration",
      "Entry Mode",
    ];
    const rows = entries.map((e) => [
      excelText(e.dateKey),
      getISTParts(new Date(e.timestamp)).timeFormatted,
      excelText(e.regNo),
      e.studentName,
      e.department,
      formatYearLabel(e.yearOfStudy),
      formatLateDuration(e.minutesLate),
      formatEntryReason(e.entryReason),
    ]);
    downloadCsv(`Late_Attendance_${todayDateKey}.csv`, headers, rows);
  };

  return (
    <div className="mx-auto max-w-[1200px] px-3 py-3 sm:px-6 sm:py-6 space-y-3 sm:space-y-4">
      <div className="bw-card grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-center sm:justify-between p-3.5">
        <div className="flex items-center gap-2 text-xs font-mono font-medium text-[#F8FAFC]">
          <Clock className="h-3.5 w-3.5 text-[#22D3EE] shrink-0" />
          <span className="truncate">
            <IstClock
              initialDateKey={todayDateKey}
              onDateChange={handleDateRollover}
            />
          </span>
        </div>

        <div className="flex items-center justify-end sm:justify-start">
          <span className="glass-subcard px-2.5 py-1 text-xs font-mono font-medium text-[#CBD5E1]">
            <span className="text-[#94A3B8]">Cutoff:</span>{" "}
            <span className="text-[#F8FAFC]">
              {formatCutoffDisplay(cutoffTime)}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isOnline ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#34D399]/35 bg-[#34D399]/15 px-2.5 py-1 text-xs font-medium text-[#34D399]">
              <Wifi className="h-3.5 w-3.5 shrink-0" />
              <span>
                Online
                {queuedCount > 0 ? ` · ${queuedCount}` : ""}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FBBF24]/35 bg-[#FBBF24]/15 px-2.5 py-1 text-xs font-medium text-[#FBBF24]">
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              <span>Queued: {queuedCount}</span>
            </span>
          )}

          {isOnline && queuedCount > 0 && (
            <button
              type="button"
              onClick={() => void flushOfflineQueue(true)}
              disabled={isSyncing}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/[0.13] bg-[#131D36]/80 px-3.5 text-xs font-medium text-[#F8FAFC] transition-colors hover:bg-white/[0.06] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`}
              />
              <span>Sync</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-end">
          <span className="glass-subcard border-[#A78BFA]/40 bg-[#A78BFA]/15 px-2.5 py-1 text-xs font-mono font-semibold text-[#F8FAFC]">
            Today: {entries.length}
          </span>
        </div>
      </div>

      {toast && (
        <div
          role="alert"
          className={`bw-card flex items-center gap-3 px-4 py-3 text-xs sm:text-sm font-medium ${
            toast.type === "success"
              ? "border-[#34D399]/35 bg-[#34D399]/15 text-[#34D399]"
              : toast.type === "duplicate"
              ? "border-[#FBBF24]/35 bg-[#FBBF24]/15 text-[#FBBF24]"
              : "border-[#FB7185]/35 bg-[#FB7185]/15 text-[#FB7185]"
          }`}
        >
          {toast.type === "success" && (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-[#34D399]" />
          )}
          {toast.type === "duplicate" && (
            <AlertTriangle className="h-5 w-5 shrink-0 text-[#FBBF24]" />
          )}
          {toast.type === "error" && (
            <XCircle className="h-5 w-5 shrink-0 text-[#FB7185]" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-12">
        <div className="bw-card lg:col-span-7 p-3.5 sm:p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-sm font-semibold text-[#F8FAFC]">
                QR ID Card Scanner
              </h1>
              <p className="truncate text-xs text-[#94A3B8]">
                HD continuous autofocus · works at distance
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                if (cameraActive) {
                  cameraStartSeqRef.current += 1;
                  void safelyStopScanner();
                } else {
                  void startCameraWithDevice();
                }
              }}
              disabled={cameraStarting}
              className={`inline-flex min-h-[44px] h-11 shrink-0 items-center gap-2 px-4 text-xs ${
                cameraActive ? "btn-white" : "btn-black"
              }`}
            >
              {cameraActive ? (
                <>
                  <CameraOff className="h-4 w-4" />
                  <span>Stop</span>
                </>
              ) : (
                <>
                  <Camera className="h-4 w-4" />
                  <span>{cameraStarting ? "Starting..." : "Start Camera"}</span>
                </>
              )}
            </button>
          </div>

          <div
            className={`glass-subcard relative overflow-hidden bg-[#090E1A] h-[48vh] min-h-[280px] max-h-[420px] flex items-center justify-center transition-colors ${
              cameraActive
                ? "border-[#A78BFA]/60 ring-1 ring-[#22D3EE]/35"
                : "border-white/[0.13]"
            }`}
          >
            <div
              id="qr-reader-viewport"
              className={`h-full w-full transition-opacity duration-150 ${
                cameraActive ? "opacity-100" : "opacity-0 pointer-events-none"
              }`}
            />

            {!cameraActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center">
                <div className="glass-subcard mb-3 flex h-12 w-12 items-center justify-center border-white/[0.13] bg-[#182442]/75 text-[#CBD5E1]">
                  <Camera className="h-6 w-6" />
                </div>
                <p className="text-sm font-semibold text-[#F8FAFC]">
                  {cameraStarting ? "Starting camera..." : "Camera is paused"}
                </p>
                <p className="mt-1 max-w-xs text-xs text-[#CBD5E1]">
                  Tap &ldquo;Start Camera&rdquo; to scan ID cards, or enter the
                  12-digit Register No below.
                </p>
                {cameraError && (
                  <div className="mt-3 flex flex-col items-center gap-2.5">
                    <p className="rounded-lg border border-[#FB7185]/35 bg-[#FB7185]/15 px-3 py-2 text-xs font-medium text-[#FB7185]">
                      {cameraError}
                    </p>
                    <button
                      type="button"
                      onClick={() => void startCameraWithDevice()}
                      disabled={cameraStarting}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/[0.13] bg-[#131D36]/80 px-4 text-xs font-medium text-[#F8FAFC] transition-colors hover:bg-white/[0.06] disabled:opacity-50"
                    >
                      <RefreshCw className="h-4 w-4" />
                      <span>Retry Camera</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {cameraActive && (
              <>
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-12">
                  <div className="relative h-48 w-48 sm:h-60 sm:w-60 rounded-2xl border border-white/[0.18] ring-1 ring-[#A78BFA]/30">
                    <span className="absolute -left-px -top-px h-8 w-8 rounded-tl-2xl border-l-[3px] border-t-[3px] border-[#A78BFA]" />
                    <span className="absolute -right-px -top-px h-8 w-8 rounded-tr-2xl border-r-[3px] border-t-[3px] border-[#22D3EE]" />
                    <span className="absolute -bottom-px -left-px h-8 w-8 rounded-bl-2xl border-b-[3px] border-l-[3px] border-[#22D3EE]" />
                    <span className="absolute -bottom-px -right-px h-8 w-8 rounded-br-2xl border-b-[3px] border-r-[3px] border-[#A78BFA]" />
                  </div>
                </div>

                <div className="absolute bottom-3 left-0 right-0 flex flex-wrap items-center justify-center gap-2 px-3">
                  {torchSupported && (
                    <button
                      type="button"
                      onClick={toggleTorch}
                      className={`inline-flex min-h-[44px] h-11 items-center gap-1.5 rounded-full border px-4 text-xs font-medium backdrop-blur-md transition-colors ${
                        torchOn
                          ? "border-[#FBBF24]/50 bg-[#FBBF24]/20 text-[#FBBF24] hover:bg-[#FBBF24]/25"
                          : "border-white/[0.13] bg-[#131D36]/80 text-[#F8FAFC] hover:bg-white/[0.06]"
                      }`}
                    >
                      <Flashlight className="h-4 w-4" />
                      <span>{torchOn ? "Flash On" : "Flash"}</span>
                    </button>
                  )}

                  {zoomRange && (
                    <button
                      type="button"
                      onClick={cycleZoom}
                      className="inline-flex min-h-[44px] h-11 items-center gap-1.5 rounded-full border border-white/[0.13] bg-[#131D36]/80 px-4 text-xs font-mono font-medium text-[#F8FAFC] backdrop-blur-md transition-colors hover:bg-white/[0.06]"
                    >
                      <ZoomIn className="h-4 w-4" />
                      <span>{zoomLevel}x</span>
                    </button>
                  )}

                  {cameras.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        void startCameraWithDevice(
                          (activeCameraIdx + 1) % cameras.length
                        )
                      }
                      className="inline-flex min-h-[44px] h-11 items-center gap-1.5 rounded-full border border-white/[0.13] bg-[#131D36]/80 px-4 text-xs font-medium text-[#F8FAFC] backdrop-blur-md transition-colors hover:bg-white/[0.06]"
                    >
                      <SwitchCamera className="h-4 w-4" />
                      <span>Switch</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="bw-card lg:col-span-5 p-3.5 sm:p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="glass-subcard flex h-9 w-9 shrink-0 items-center justify-center border-white/[0.13] bg-[#182442]/75 text-[#22D3EE]">
                <Keyboard className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  Manual Register Number
                </h2>
                <p className="text-xs text-[#94A3B8]">
                  Select reason and enter 12-digit Register No
                </p>
              </div>
            </div>

            <form onSubmit={handleManualSubmit} className="mt-3.5 space-y-3">
              <div>
                <span className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">
                  Reason for Manual Entry
                </span>
                <div className="glass-subcard grid grid-cols-2 gap-1.5 border-white/[0.13] bg-[#182442]/75 p-1.5">
                  {(
                    [
                      ["NO_ID_CARD", "No ID Card"],
                      ["DAMAGED_QR", "Damaged / Unreadable QR"],
                    ] as const
                  ).map(([code, label]) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => setManualReason(code)}
                      className={`min-h-[44px] flex items-center justify-center rounded-lg border px-2.5 py-2 text-center text-xs font-medium leading-tight transition-all ${
                        manualReason === code
                          ? "border-[#A78BFA] bg-[#A78BFA]/20 text-[#F8FAFC]"
                          : "border-white/[0.13] bg-[#131D36]/80 text-[#CBD5E1] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <input
                id="manual-reg-input"
                type="text"
                inputMode="numeric"
                value={manualRegNo}
                onChange={(e) =>
                  setManualRegNo(e.target.value.replace(/\D/g, "").slice(0, 12))
                }
                placeholder="Enter 12-digit Register No (e.g. 950024104006)"
                className="bw-input h-12 w-full px-3.5 font-mono text-base sm:text-sm"
              />

              {manualPreview && (
                <div className="glass-subcard border-[#22D3EE]/35 bg-[#22D3EE]/15 px-3 py-2.5 text-xs">
                  <span className="font-semibold text-[#F8FAFC]">
                    {manualPreview.name}
                  </span>
                  <span className="ml-2 font-mono text-[#CBD5E1]">
                    {manualPreview.department}
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={submittingManual || !manualRegNo.trim()}
                className="btn-black flex h-12 min-h-[44px] w-full items-center justify-center px-4 text-sm"
              >
                {submittingManual ? "Recording..." : "Record Late Entry"}
              </button>
            </form>
          </div>

          <div className="mt-3.5 border-t border-white/[0.12] pt-3 text-xs text-[#94A3B8]">
            Offline cache:{" "}
            <span className="font-mono font-semibold text-[#F8FAFC]">
              {Object.keys(byRegNo).length}
            </span>{" "}
            students ready
          </div>
        </div>
      </div>

      <div className="bw-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.12] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Today&apos;s Late Entries ({todayDateKey})
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Auto-resets daily at midnight IST
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={entries.length === 0}
            className="btn-white inline-flex min-h-[44px] h-11 items-center gap-1.5 px-3.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download CSV</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-white/[0.12] bg-[#182442]/75 text-[#CBD5E1]">
                <th className="px-3 sm:px-4 py-2.5 font-medium">Time</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium">Register No</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium">Name</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium">Dept</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium text-right">
                  Late
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.1]">
              {entries.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-8 text-center text-xs text-[#94A3B8]"
                  >
                    No late entries recorded today yet.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => (
                  <tr
                    key={entry.id}
                    className="transition-colors hover:bg-white/[0.06]"
                  >
                    <td className="whitespace-nowrap px-3 sm:px-4 py-3 font-mono text-[#CBD5E1]">
                      {getISTParts(new Date(entry.timestamp)).timeFormatted}
                    </td>
                    <td className="whitespace-nowrap px-3 sm:px-4 py-3 font-mono font-medium text-[#F8FAFC]">
                      {entry.regNo}
                    </td>
                    <td className="px-3 sm:px-4 py-3 font-medium text-[#F8FAFC]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {entry.studentName === "UNREGISTERED" ? (
                          <span className="rounded-md border border-[#FBBF24]/35 bg-[#FBBF24]/15 px-2 py-0.5 text-xs font-semibold text-[#FBBF24]">
                            UNREGISTERED
                          </span>
                        ) : (
                          <span>{entry.studentName}</span>
                        )}
                        {entry.id.startsWith("offline-") && (
                          <span className="rounded-md border border-[#FBBF24]/35 bg-[#FBBF24]/15 px-1.5 py-0.5 text-[11px] font-medium text-[#FBBF24]">
                            Queued
                          </span>
                        )}
                        {entry.entryReason && entry.entryReason !== "QR_SCAN" && (
                          <button
                            type="button"
                            onClick={() => setConfirmReasonEntry(entry)}
                            title="Tap to change reason (asks confirmation)"
                            className={`inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                              entry.entryReason === "NO_ID_CARD"
                                ? "border-[#FBBF24]/40 bg-[#FBBF24]/15 text-[#FBBF24] hover:bg-[#FBBF24]/25"
                                : "border-[#A78BFA]/45 bg-[#A78BFA]/20 text-[#F8FAFC] hover:bg-[#A78BFA]/30"
                            }`}
                          >
                            <span>
                              {entry.entryReason === "DAMAGED_QR"
                                ? "Damaged QR"
                                : "No ID Card"}
                            </span>
                            <ArrowLeftRight className="h-3 w-3 opacity-80" />
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 sm:px-4 py-3 text-[#CBD5E1]">
                      {entry.department} · {formatYearLabel(entry.yearOfStudy)}
                    </td>
                    <td className="whitespace-nowrap px-3 sm:px-4 py-3 text-right font-mono font-semibold text-[#F8FAFC]">
                      {formatLateDuration(entry.minutesLate)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(confirmReasonEntry)}
        title="Change Entry Reason?"
        description={
          confirmReasonEntry
            ? `Switch manual entry reason for ${
                confirmReasonEntry.studentName
              } (${confirmReasonEntry.regNo}) from "${formatEntryReason(
                confirmReasonEntry.entryReason
              )}" to "${formatEntryReason(
                confirmReasonEntry.entryReason === "NO_ID_CARD"
                  ? "DAMAGED_QR"
                  : "NO_ID_CARD"
              )}"? This syncs everywhere immediately.`
            : ""
        }
        confirmLabel={
          confirmReasonEntry?.entryReason === "NO_ID_CARD"
            ? "Switch to Damaged QR"
            : "Switch to No ID Card"
        }
        loading={reasonBusy}
        onCancel={() => {
          if (!reasonBusy) setConfirmReasonEntry(null);
        }}
        onConfirm={confirmSwitchEntryReason}
      />
    </div>
  );
}
