"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  EntryReasonCode,
  extractRegNoFromQR,
  formatCutoffDisplay,
  formatEntryReason,
  formatLateDuration,
  formatYearLabel,
  getISTParts,
  parseRegisterNumber,
} from "@backend/shared/auParser";
import { downloadCsv, excelText } from "@/lib/csvExport";
import { ConfirmModal } from "@/features/shared/ConfirmModal";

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

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playBeepAndBuzz(type: "success" | "duplicate" | "error") {
  // Haptic vibration feedback (mobile)
  try {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      if (type === "success") {
        navigator.vibrate(80); // Crisp short buzz on scan
      } else if (type === "duplicate") {
        navigator.vibrate([260, 80, 260]); // Longer distinct buzz when already logged
      } else {
        navigator.vibrate(320);
      }
    }
  } catch {
    // Ignore vibration errors
  }

  // Loud, clear Web Audio beep
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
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
  } catch {
    // Ignore audio errors
  }
}

export function ScannerView({
  cacheScope,
  username,
  cutoffTime: initialCutoff,
  deptMap: initialDeptMap,
  initialTodayKey,
}: ScannerViewProps) {
  const idbStudentsKey = `gatepass_students_${cacheScope}_v3`;
  const idbQueueKey = `gatepass_offline_queue_${cacheScope}_v3`;
  const idbConfigKey = `gatepass_config_${cacheScope}_v3`;
  const [istClock, setIstClock] = useState("");
  const [todayDateKey, setTodayDateKey] = useState(initialTodayKey);
  const [cutoffTime, setCutoffTime] = useState(initialCutoff);
  const [deptMap, setDeptMap] = useState<Record<string, string>>(initialDeptMap);

  const [isOnline, setIsOnline] = useState(true);
  const [queuedCount, setQueuedCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);

  const [entries, setEntries] = useState<TodayEntry[]>([]);
  const [byRegNo, setByRegNo] = useState<Record<string, CachedStudent>>({});

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>(
    []
  );
  const [activeCameraIdx, setActiveCameraIdx] = useState(0);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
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
  const entriesEpochRef = useRef(0);
  const [toast, setToast] = useState<ToastState | null>(null);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  const getActiveVideoTrack = (): MediaStreamTrack | null => {
    const videoEl = document.querySelector(
      "#qr-reader-viewport video"
    ) as HTMLVideoElement | null;
    const stream = videoEl?.srcObject as MediaStream | null;
    return stream?.getVideoTracks()?.[0] || null;
  };

  const safelyStopScanner = useCallback(async () => {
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

    const instance = scannerRef.current;
    if (!instance) {
      isScanningRef.current = false;
      setCameraActive(false);
      setTorchOn(false);
      setTorchSupported(false);
      setZoomRange(null);
      return;
    }

    try {
      if (isScanningRef.current || instance.isScanning) {
        await Promise.resolve(instance.stop()).catch(() => {});
      }
      instance.clear();
    } catch {
      // Safe guard
    } finally {
      scannerRef.current = null;
      isScanningRef.current = false;
      setCameraActive(false);
      setTorchOn(false);
      setTorchSupported(false);
      setZoomRange(null);
      setZoomLevel(1);
    }
  }, []);

  const showToast = useCallback(
    (next: ToastState, options?: { silentAudio?: boolean }) => {
      setToast(next);
      if (!options?.silentAudio) {
        playBeepAndBuzz(next.type);
      }
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setToast(null), 3000);
    },
    []
  );

  useEffect(() => {
    setIsOnline(navigator.onLine);
    const unlockAudio = () => {
      getAudioContext();
    };
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    return () => window.removeEventListener("pointerdown", unlockAudio);
  }, []);

  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setIstClock(
        new Intl.DateTimeFormat("en-IN", {
          timeZone: "Asia/Kolkata",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        }).format(now)
      );
      const currentKey = getISTParts(now).dateKey;
      setTodayDateKey((prev) => {
        if (prev !== currentKey) {
          setEntries([]);
          return currentKey;
        }
        return prev;
      });
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

  const refreshTodayEntries = useCallback(async () => {
    if (!navigator.onLine) return;
    const epochBefore = entriesEpochRef.current;
    try {
      const todayRes = await fetch("/api/attendance?range=today", {
        cache: "no-store",
      });
      if (todayRes.ok && entriesEpochRef.current === epochBefore) {
        const todayData = await todayRes.json();
        setEntries(todayData.entries || []);
      }
    } catch {
      // Offline fallback active
    }
  }, []);

  const loadCacheAndToday = useCallback(async () => {
    try {
      const cached = await get<Record<string, CachedStudent>>(idbStudentsKey);
      if (cached) setByRegNo(cached);
      const q = (await get<QueuedEntry[]>(idbQueueKey)) || [];
      setQueuedCount(q.length);
      const cfg = await get<{
        cutoffTime: string;
        deptMap: Record<string, string>;
      }>(idbConfigKey);
      if (cfg) {
        setCutoffTime(cfg.cutoffTime);
        setDeptMap(cfg.deptMap);
      }
    } catch {
      // Ignore IDB errors
    }

    if (!navigator.onLine) return;

    const epochBefore = entriesEpochRef.current;
    try {
      const [cacheRes, todayRes] = await Promise.all([
        fetch("/api/students/cache", { cache: "no-store" }),
        fetch("/api/attendance?range=today", { cache: "no-store" }),
      ]);
      if (cacheRes.ok) {
        const cacheData = await cacheRes.json();
        const map: Record<string, CachedStudent> = cacheData.students || {};
        setByRegNo(map);
        if (cacheData.cutoffTime) setCutoffTime(cacheData.cutoffTime);
        if (cacheData.deptMap) setDeptMap(cacheData.deptMap);
        await set(idbStudentsKey, map);
        await set(idbConfigKey, {
          cutoffTime: cacheData.cutoffTime || initialCutoff,
          deptMap: cacheData.deptMap || initialDeptMap,
        });
      }
      if (todayRes.ok && entriesEpochRef.current === epochBefore) {
        const todayData = await todayRes.json();
        setEntries(todayData.entries || []);
      }
    } catch {
      // Offline fallback active
    }
  }, [idbConfigKey, idbQueueKey, idbStudentsKey, initialCutoff, initialDeptMap]);

  const flushOfflineQueue = useCallback(async () => {
    if (!navigator.onLine || isSyncing) return;
    const queue = (await get<QueuedEntry[]>(idbQueueKey)) || [];
    if (queue.length === 0) {
      setQueuedCount(0);
      return;
    }

    setIsSyncing(true);
    try {
      const res = await fetch("/api/attendance/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: queue }),
      });
      if (res.ok) {
        await set(idbQueueKey, []);
        setQueuedCount(0);
        entriesEpochRef.current += 1;
        await refreshTodayEntries();
        notifyAttendanceSync();
      }
    } finally {
      setIsSyncing(false);
    }
  }, [idbQueueKey, isSyncing, refreshTodayEntries]);

  useEffect(() => {
    loadCacheAndToday();
  }, [loadCacheAndToday]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      flushOfflineQueue();
      loadCacheAndToday();
    };
    const onOffline = () => setIsOnline(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        flushOfflineQueue();
        refreshTodayEntries();
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);

    // Offline queue auto-sync every 5s; lightweight today's list refresh every 10s
    const syncTimer = setInterval(() => {
      if (navigator.onLine) flushOfflineQueue();
    }, 5000);
    const refreshTimer = setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        refreshTodayEntries();
      }
    }, 10000);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      clearInterval(syncTimer);
      clearInterval(refreshTimer);
    };
  }, [flushOfflineQueue, loadCacheAndToday, refreshTodayEntries]);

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
    ) => {
      const queue = (await get<QueuedEntry[]>(idbQueueKey)) || [];
      const dup = queue.find((q) => q.regNo === regNo && q.dateKey === dateKey);
      if (dup) {
        showToast({
          type: "duplicate",
          message: `Already logged today at ${
            getISTParts(new Date(dup.timestamp)).timeFormatted
          }`,
        });
        return;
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
      setQueuedCount(nextQueue.length);

      entriesEpochRef.current += 1;
      setEntries((prev) => [
        {
          id: `offline-${regNo}-${Date.now()}`,
          ...item,
          recordedBy: username,
        },
        ...prev,
      ]);

      showToast({
        type: "success",
        message: `${studentName} • ${department} ${formatYearLabel(
          yearOfStudy
        )} • ${formatLateDuration(minutesLate)} late (Queued)`,
      });
    },
    [idbQueueKey, showToast, username]
  );

  const recordByRegNo = useCallback(
    async (regNo: string, entryReason: EntryReasonCode = "QR_SCAN") => {
      const now = new Date();
      const { dateKey } = getISTParts(now);

      const existingLocal = entries.find(
        (e) => e.regNo === regNo && e.dateKey === dateKey
      );
      if (existingLocal) {
        showToast({
          type: "duplicate",
          message: `Already logged today at ${
            getISTParts(new Date(existingLocal.timestamp)).timeFormatted
          }`,
        });
        return;
      }

      const parsed = parseRegisterNumber(regNo, deptMap, now);
      if (!parsed) {
        showToast({
          type: "error",
          message: "Invalid 12-digit Register Number",
        });
        return;
      }

      const cached = byRegNo[regNo];
      const studentName = cached?.name || "UNREGISTERED";
      const department = cached?.department || parsed.department;
      const yearOfStudy = parsed.yearOfStudy;
      const minutesLate = calculateMinutesLate(now, cutoffTime);

      if (!navigator.onLine) {
        await queueOffline(
          regNo,
          studentName,
          department,
          yearOfStudy,
          minutesLate,
          now,
          dateKey,
          entryReason
        );
        return;
      }

      try {
        const res = await fetch("/api/attendance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            regNo,
            timestamp: now.toISOString(),
            entryReason,
          }),
        });

        const data = await res.json();
        if (res.status === 409) {
          showToast({
            type: "duplicate",
            message: `Already logged today at ${
              data.existingTimestamp
                ? getISTParts(new Date(data.existingTimestamp)).timeFormatted
                : "earlier today"
            }`,
          });
          return;
        }
        if (!res.ok) {
          showToast({
            type: "error",
            message: data.error || "Failed to record attendance",
          });
          return;
        }

        const created: TodayEntry = data.entry;
        entriesEpochRef.current += 1;
        setEntries((prev) => [created, ...prev]);
        notifyAttendanceSync();
        showToast({
          type: "success",
          message: `${created.studentName} • ${
            created.department
          } ${formatYearLabel(created.yearOfStudy)} • ${formatLateDuration(
            created.minutesLate
          )} late`,
        });
      } catch {
        await queueOffline(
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
    },
    [byRegNo, cutoffTime, deptMap, entries, queueOffline, showToast]
  );

  const handleQrDecoded = useCallback(
    (decodedText: string) => {
      const nowMs = Date.now();
      if (
        lastScanRef.current.value === decodedText &&
        nowMs - lastScanRef.current.time < 2500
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
      recordByRegNo(extracted.regNo);
    },
    [recordByRegNo, showToast]
  );

  useEffect(() => {
    onQrScanRef.current = handleQrDecoded;
  }, [handleQrDecoded]);

  const inspectTrackCapabilities = useCallback(() => {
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
      setTorchOn(next);
    } catch {
      showToast({ type: "error", message: "Flashlight unavailable on this camera" });
    }
  };

  const cycleZoom = async () => {
    const track = getActiveVideoTrack();
    if (!track || !zoomRange) return;
    const steps = [1, 1.5, 2].filter((z) => z <= zoomRange.max);
    const nextZoom =
      steps[(steps.indexOf(zoomLevel) + 1) % steps.length] || 1;
    try {
      await track.applyConstraints({
        advanced: [{ zoom: nextZoom } as MediaTrackConstraintSet],
      });
      setZoomLevel(nextZoom);
    } catch {
      // Ignore unsupported zoom
    }
  };

  const startCameraWithDevice = useCallback(
    async (explicitIdx?: number) => {
      setCameraError("");
      await safelyStopScanner();

      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import(
          "html5-qrcode"
        );

        let cameraTarget: string | { facingMode: string } = {
          facingMode: "environment",
        };

        try {
          const detected = await Html5Qrcode.getCameras();
          if (detected.length > 0) {
            const list = detected.map((d) => ({
              id: d.id,
              label: d.label || "Camera",
            }));
            setCameras(list);
            if (typeof explicitIdx === "number" && list[explicitIdx]) {
              setActiveCameraIdx(explicitIdx);
              cameraTarget = list[explicitIdx].id;
            } else {
              const backIdx = list.findIndex((c) =>
                /back|rear|environment/i.test(c.label)
              );
              const chosenIdx = backIdx >= 0 ? backIdx : 0;
              setActiveCameraIdx(chosenIdx);
              cameraTarget = list[chosenIdx].id;
            }
          }
        } catch {
          // Use facingMode fallback
        }

        const html5QrCode = new Html5Qrcode("qr-reader-viewport", {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          verbose: false,
        });
        scannerRef.current = html5QrCode;

        await html5QrCode.start(
          cameraTarget,
          {
            fps: 24,
            disableFlip: false,
            videoConstraints: {
              ...(typeof cameraTarget === "string"
                ? { deviceId: { exact: cameraTarget } }
                : { facingMode: { ideal: "environment" } }),
              width: { min: 720, ideal: 1920 },
              height: { min: 720, ideal: 1080 },
            },
          },
          (decodedText) => onQrScanRef.current(decodedText),
          () => {}
        );
        isScanningRef.current = true;
        setCameraActive(true);
        setTimeout(inspectTrackCapabilities, 300);
      } catch (err) {
        scannerRef.current = null;
        isScanningRef.current = false;
        setCameraActive(false);
        setCameraError(
          err instanceof Error
            ? err.message
            : "Unable to access camera. Use Manual Register No input."
        );
      }
    },
    [inspectTrackCapabilities, safelyStopScanner]
  );

  const didAutoStartRef = useRef(false);

  useEffect(() => {
    if (!didAutoStartRef.current) {
      didAutoStartRef.current = true;
      startCameraWithDevice();
    }
    return () => {
      safelyStopScanner();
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

    // Keep offline queue aligned if this entry is still waiting to sync
    try {
      const queue = (await get<QueuedEntry[]>(idbQueueKey)) || [];
      let touched = false;
      const updatedQueue = queue.map((q) => {
        if (q.regNo === entry.regNo && q.dateKey === entry.dateKey) {
          touched = true;
          return { ...q, entryReason: nextReason };
        }
        return q;
      });
      if (touched) {
        await set(idbQueueKey, updatedQueue);
      }
    } catch {
      // Ignore IDB errors
    }

    try {
      if (navigator.onLine) {
        const res = await fetch("/api/attendance/reason", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: entry.id,
            regNo: entry.regNo,
            dateKey: entry.dateKey,
            entryReason: nextReason,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          // Revert cleanly on API error
          entriesEpochRef.current += 1;
          setEntries((prev) =>
            prev.map((item) =>
              item.id === entry.id ||
              (item.regNo === entry.regNo && item.dateKey === entry.dateKey)
                ? { ...item, entryReason: previousReason }
                : item
            )
          );
          showToast(
            {
              type: "error",
              message: data.error || "Failed to update entry reason",
            },
            { silentAudio: true }
          );
          return;
        }
        if (data.entry) {
          entriesEpochRef.current += 1;
          setEntries((prev) =>
            prev.map((item) =>
              item.id === entry.id || item.regNo === data.entry.regNo
                ? data.entry
                : item
            )
          );
        }
        notifyAttendanceSync();
      }
      showToast(
        {
          type: "success",
          message: `Updated ${entry.studentName} → ${formatEntryReason(
            nextReason
          )}`,
        },
        { silentAudio: true }
      );
    } catch {
      showToast(
        {
          type: "success",
          message: `Updated offline queue → ${formatEntryReason(nextReason)}`,
        },
        { silentAudio: true }
      );
    } finally {
      setReasonBusy(false);
      setConfirmReasonEntry(null);
    }
  }, [confirmReasonEntry, idbQueueKey, reasonBusy, showToast]);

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
      await recordByRegNo(cleaned, manualReason);
      setManualRegNo("");
    } finally {
      setSubmittingManual(false);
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
      {/* Compact Phone-First Status Bar */}
      <div className="bw-card grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between p-3">
        <div className="flex items-center gap-1.5 text-xs font-mono font-medium text-[#09090B]">
          <Clock className="h-3.5 w-3.5 text-[#3F3F46] shrink-0" />
          <span className="truncate">{istClock || "--:--:--"} IST</span>
        </div>

        <div className="flex items-center justify-end sm:justify-start">
          <span className="rounded-md border border-[#E5E7EB] bg-[#FAFAFA] px-2 py-0.5 text-xs sm:text-xs font-mono font-medium text-[#09090B]">
            Cutoff: {formatCutoffDisplay(cutoffTime)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isOnline ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
              <Wifi className="h-3 w-3" />
              <span>
                Online
                {queuedCount > 0 ? ` · ${queuedCount}` : ""}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
              <WifiOff className="h-3 w-3" />
              <span>Queued: {queuedCount}</span>
            </span>
          )}

          {isOnline && queuedCount > 0 && (
            <button
              type="button"
              onClick={flushOfflineQueue}
              disabled={isSyncing}
              className="btn-white inline-flex h-6 items-center gap-1 px-2 text-xs"
            >
              <RefreshCw
                className={`h-3 w-3 ${isSyncing ? "animate-spin" : ""}`}
              />
              <span>Sync</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-end">
          <span className="rounded-md bg-[#09090B] px-2.5 py-0.5 text-xs font-mono font-medium text-white">
            Today: {entries.length}
          </span>
        </div>
      </div>

      {toast && (
        <div
          role="alert"
          className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm font-medium shadow-sm ${
            toast.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : toast.type === "duplicate"
              ? "border-amber-200 bg-amber-50 text-amber-900"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
        >
          {toast.type === "success" && (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
          )}
          {toast.type === "duplicate" && (
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
          )}
          {toast.type === "error" && (
            <XCircle className="h-5 w-5 shrink-0 text-red-600" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {/* Main Grid */}
      <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-12">
        {/* Camera Scanner */}
        <div className="bw-card lg:col-span-7 p-3 sm:p-5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-sm font-semibold text-[#09090B]">
                QR ID Card Scanner
              </h1>
              <p className="truncate text-xs sm:text-xs text-[#3F3F46]">
                HD continuous autofocus · works at distance
              </p>
            </div>

            <button
              type="button"
              onClick={
                cameraActive
                  ? safelyStopScanner
                  : () => startCameraWithDevice()
              }
              className={`inline-flex h-10 sm:h-11 shrink-0 items-center gap-1.5 px-3.5 text-xs ${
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
                  <span>Start Camera</span>
                </>
              )}
            </button>
          </div>

          {/* Phone-fitted Viewfinder */}
          <div className="relative overflow-hidden rounded-xl border border-[#E5E7EB] bg-[#09090B] h-[48vh] min-h-[280px] max-h-[420px] flex items-center justify-center">
            <div
              id="qr-reader-viewport"
              className={cameraActive ? "h-full w-full" : "hidden"}
            />

            {!cameraActive && (
              <div className="flex flex-col items-center justify-center p-5 text-center text-white/80">
                <Camera className="mb-2 h-8 w-8 text-white/50" />
                <p className="text-sm font-medium text-white">
                  Camera is paused
                </p>
                <p className="mt-1 max-w-xs text-xs text-white/60">
                  Tap &ldquo;Start Camera&rdquo; to scan ID cards, or enter the
                  12-digit Register No below.
                </p>
                {cameraError && (
                  <p className="mt-3 rounded-md bg-red-500/20 px-3 py-1.5 text-xs text-red-200">
                    {cameraError}
                  </p>
                )}
              </div>
            )}

            {/* Google Pay-style Corner Bracket Reticle + Floating Flash/Zoom/Switch HUD */}
            {cameraActive && (
              <>
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="relative h-56 w-56 sm:h-64 sm:w-64">
                    <span className="absolute left-0 top-0 h-8 w-8 rounded-tl-xl border-l-4 border-t-4 border-white/95" />
                    <span className="absolute right-0 top-0 h-8 w-8 rounded-tr-xl border-r-4 border-t-4 border-white/95" />
                    <span className="absolute bottom-0 left-0 h-8 w-8 rounded-bl-xl border-b-4 border-l-4 border-white/95" />
                    <span className="absolute bottom-0 right-0 h-8 w-8 rounded-br-xl border-b-4 border-r-4 border-white/95" />
                  </div>
                </div>

                {/* Bottom HUD Controls (Flash, Zoom, Switch Camera) */}
                <div className="absolute bottom-3 left-0 right-0 flex items-center justify-center gap-2 px-3">
                  {torchSupported && (
                    <button
                      type="button"
                      onClick={toggleTorch}
                      className={`inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium backdrop-blur-md transition-all ${
                        torchOn
                          ? "bg-amber-400 text-[#09090B] shadow-md"
                          : "bg-black/60 text-white border border-white/25"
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
                      className="inline-flex h-10 items-center gap-1.5 rounded-full border border-white/25 bg-black/60 px-3.5 text-xs font-mono font-medium text-white backdrop-blur-md"
                    >
                      <ZoomIn className="h-4 w-4" />
                      <span>{zoomLevel}x</span>
                    </button>
                  )}

                  {cameras.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        startCameraWithDevice(
                          (activeCameraIdx + 1) % cameras.length
                        )
                      }
                      className="inline-flex h-10 items-center gap-1.5 rounded-full border border-white/25 bg-black/60 px-3.5 text-xs font-medium text-white backdrop-blur-md"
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

        {/* Manual 12-Digit Register No Fallback */}
        <div className="bw-card lg:col-span-5 p-3.5 sm:p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#09090B]">
                <Keyboard className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#09090B]">
                  Manual Register Number
                </h2>
                <p className="text-xs sm:text-xs text-[#3F3F46]">
                  Select reason and enter 12-digit Register No
                </p>
              </div>
            </div>

            <form onSubmit={handleManualSubmit} className="mt-3 space-y-2.5">
              <div>
                <span className="mb-1.5 block text-xs font-medium text-[#3F3F46]">
                  Reason for Manual Entry
                </span>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] p-1">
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
                      className={`rounded-md px-2.5 py-2 text-xs font-medium transition-all ${
                        manualReason === code
                          ? "bg-[#09090B] text-white shadow-sm"
                          : "text-[#3F3F46] hover:text-[#09090B]"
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
                maxLength={12}
                value={manualRegNo}
                onChange={(e) => setManualRegNo(e.target.value)}
                placeholder="Enter 12-digit Register No (e.g. 950024104006)"
                className="bw-input h-12 w-full px-3.5 font-mono text-sm"
              />

              {manualPreview && (
                <div className="rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] px-3 py-2 text-xs">
                  <span className="font-semibold text-[#09090B]">
                    {manualPreview.name}
                  </span>
                  <span className="ml-2 font-mono text-[#3F3F46]">
                    {manualPreview.department}
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={submittingManual || !manualRegNo.trim()}
                className="btn-black flex h-12 w-full items-center justify-center px-4 text-sm"
              >
                {submittingManual ? "Recording..." : "Record Late Entry"}
              </button>
            </form>
          </div>

          <div className="mt-3 border-t border-[#E5E7EB] pt-2.5 text-xs text-[#3F3F46]">
            Offline cache:{" "}
            <span className="font-mono font-medium text-[#09090B]">
              {Object.keys(byRegNo).length}
            </span>{" "}
            students ready
          </div>
        </div>
      </div>

      {/* Today's Live List */}
      <div className="bw-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-[#09090B]">
              Today&apos;s Late Entries ({todayDateKey})
            </h2>
            <p className="text-xs text-[#3F3F46]">
              Auto-resets daily at midnight IST
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={entries.length === 0}
            className="btn-white inline-flex h-9 items-center gap-1.5 px-3 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download CSV</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#3F3F46]">
                <th className="px-3 sm:px-4 py-2.5 font-medium">Time</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium">Register No</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium">Name</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium">Dept</th>
                <th className="px-3 sm:px-4 py-2.5 font-medium text-right">
                  Late
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {entries.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-8 text-center text-xs text-[#3F3F46]"
                  >
                    No late entries recorded today yet.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => (
                  <tr
                    key={entry.id}
                    className="transition-colors hover:bg-[#FAFAFA]"
                  >
                    <td className="whitespace-nowrap px-3 sm:px-4 py-2.5 font-mono text-[#3F3F46]">
                      {getISTParts(new Date(entry.timestamp)).timeFormatted}
                    </td>
                    <td className="whitespace-nowrap px-3 sm:px-4 py-2.5 font-mono font-medium text-[#09090B]">
                      {entry.regNo}
                    </td>
                    <td className="px-3 sm:px-4 py-2.5 font-medium text-[#09090B]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {entry.studentName === "UNREGISTERED" ? (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
                            UNREGISTERED
                          </span>
                        ) : (
                          <span>{entry.studentName}</span>
                        )}
                        {entry.entryReason && entry.entryReason !== "QR_SCAN" && (
                          <button
                            type="button"
                            onClick={() => setConfirmReasonEntry(entry)}
                            title="Tap to change reason (asks confirmation)"
                            className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                              entry.entryReason === "NO_ID_CARD"
                                ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                                : "border-[#D4D4D8] bg-[#FAFAFA] text-[#09090B] hover:bg-[#F4F4F5]"
                            }`}
                          >
                            <span>
                              {entry.entryReason === "DAMAGED_QR"
                                ? "Damaged QR"
                                : "No ID Card"}
                            </span>
                            <ArrowLeftRight className="h-2.5 w-2.5 opacity-70" />
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 sm:px-4 py-2.5 text-[#3F3F46]">
                      {entry.department} · {formatYearLabel(entry.yearOfStudy)}
                    </td>
                    <td className="whitespace-nowrap px-3 sm:px-4 py-2.5 text-right font-mono font-medium text-[#09090B]">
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
