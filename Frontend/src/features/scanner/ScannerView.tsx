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
} from "lucide-react";
import {
  calculateMinutesLate,
  extractRegNoFromQR,
  formatCutoffDisplay,
  formatYearLabel,
  getISTParts,
  parseRegisterNumber,
} from "@backend/shared/auParser";
import { downloadCsv, excelText } from "@/lib/csvExport";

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
}

interface ToastState {
  type: "success" | "duplicate" | "error";
  message: string;
}

interface ScannerViewProps {
  username: string;
  cutoffTime: string;
  deptMap: Record<string, string>;
  initialTodayKey: string;
}

const IDB_STUDENTS_KEY = "gatepass_students_v2";
const IDB_QUEUE_KEY = "gatepass_offline_queue_v2";
const IDB_CONFIG_KEY = "gatepass_config_v2";

function playBeep(type: "success" | "duplicate" | "error") {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value =
      type === "success" ? 880 : type === "duplicate" ? 520 : 260;
    gain.gain.value = type === "error" ? 0.15 : 0.12;
    osc.start();
    osc.stop(ctx.currentTime + (type === "success" ? 0.12 : 0.22));
  } catch {
    // Ignore audio errors
  }
}

export function ScannerView({
  username,
  cutoffTime: initialCutoff,
  deptMap: initialDeptMap,
  initialTodayKey,
}: ScannerViewProps) {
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

  const [manualRegNo, setManualRegNo] = useState("");
  const [submittingManual, setSubmittingManual] = useState(false);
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

  const safelyStopScanner = useCallback(async () => {
    const instance = scannerRef.current;
    if (!instance) {
      isScanningRef.current = false;
      setCameraActive(false);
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
    }
  }, []);

  const showToast = useCallback((next: ToastState) => {
    setToast(next);
    playBeep(next.type);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => {
    setIsOnline(navigator.onLine);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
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

  const loadCacheAndToday = useCallback(async () => {
    try {
      const cached = await get<Record<string, CachedStudent>>(IDB_STUDENTS_KEY);
      if (cached) setByRegNo(cached);
      const q = (await get<QueuedEntry[]>(IDB_QUEUE_KEY)) || [];
      setQueuedCount(q.length);
      const cfg = await get<{
        cutoffTime: string;
        deptMap: Record<string, string>;
      }>(IDB_CONFIG_KEY);
      if (cfg) {
        setCutoffTime(cfg.cutoffTime);
        setDeptMap(cfg.deptMap);
      }
    } catch {
      // Ignore IDB errors
    }

    if (!navigator.onLine) return;

    try {
      const [cacheRes, todayRes] = await Promise.all([
        fetch("/api/students/cache"),
        fetch("/api/attendance?range=today"),
      ]);
      if (cacheRes.ok) {
        const cacheData = await cacheRes.json();
        const map: Record<string, CachedStudent> = cacheData.students || {};
        setByRegNo(map);
        if (cacheData.cutoffTime) setCutoffTime(cacheData.cutoffTime);
        if (cacheData.deptMap) setDeptMap(cacheData.deptMap);
        await set(IDB_STUDENTS_KEY, map);
        await set(IDB_CONFIG_KEY, {
          cutoffTime: cacheData.cutoffTime || initialCutoff,
          deptMap: cacheData.deptMap || initialDeptMap,
        });
      }
      if (todayRes.ok) {
        const todayData = await todayRes.json();
        setEntries(todayData.entries || []);
      }
    } catch {
      // Offline fallback active
    }
  }, [initialCutoff, initialDeptMap]);

  const flushOfflineQueue = useCallback(async () => {
    if (!navigator.onLine || isSyncing) return;
    const queue = (await get<QueuedEntry[]>(IDB_QUEUE_KEY)) || [];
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
        await set(IDB_QUEUE_KEY, []);
        setQueuedCount(0);
        const todayRes = await fetch("/api/attendance?range=today");
        if (todayRes.ok) {
          const todayData = await todayRes.json();
          setEntries(todayData.entries || []);
        }
      }
    } finally {
      setIsSyncing(false);
    }
  }, [isSyncing]);

  useEffect(() => {
    loadCacheAndToday();
  }, [loadCacheAndToday]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      flushOfflineQueue();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const interval = setInterval(() => {
      if (navigator.onLine) flushOfflineQueue();
    }, 30000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      clearInterval(interval);
    };
  }, [flushOfflineQueue]);

  const queueOffline = useCallback(
    async (
      regNo: string,
      studentName: string,
      department: string,
      yearOfStudy: number,
      minutesLate: number,
      now: Date,
      dateKey: string
    ) => {
      const queue = (await get<QueuedEntry[]>(IDB_QUEUE_KEY)) || [];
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
      };
      const nextQueue = [...queue, item];
      await set(IDB_QUEUE_KEY, nextQueue);
      setQueuedCount(nextQueue.length);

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
        )} • ${minutesLate} mins late (Queued)`,
      });
    },
    [showToast, username]
  );

  const recordByRegNo = useCallback(
    async (regNo: string) => {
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
          dateKey
        );
        return;
      }

      try {
        const res = await fetch("/api/attendance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ regNo, timestamp: now.toISOString() }),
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
        setEntries((prev) => [created, ...prev]);
        showToast({
          type: "success",
          message: `${created.studentName} • ${
            created.department
          } ${formatYearLabel(created.yearOfStudy)} • ${
            created.minutesLate
          } mins late`,
        });
      } catch {
        await queueOffline(
          regNo,
          studentName,
          department,
          yearOfStudy,
          minutesLate,
          now,
          dateKey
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
            fps: 15,
            qrbox: (vw: number, vh: number) => {
              const size = Math.max(
                180,
                Math.min(280, Math.floor(Math.min(vw, vh) * 0.72))
              );
              return { width: size, height: size };
            },
            aspectRatio: 1.0,
            disableFlip: false,
          },
          (decodedText) => onQrScanRef.current(decodedText),
          () => {}
        );
        isScanningRef.current = true;
        setCameraActive(true);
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
    [safelyStopScanner]
  );

  useEffect(() => {
    return () => {
      safelyStopScanner();
    };
  }, [safelyStopScanner]);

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
      await recordByRegNo(cleaned);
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
      "Minutes Late",
    ];
    const rows = entries.map((e) => [
      excelText(e.dateKey),
      getISTParts(new Date(e.timestamp)).timeFormatted,
      excelText(e.regNo),
      e.studentName,
      e.department,
      formatYearLabel(e.yearOfStudy),
      e.minutesLate,
    ]);
    downloadCsv(`Late_Attendance_${todayDateKey}.csv`, headers, rows);
  };

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-4 sm:px-6 sm:py-6 space-y-4">
      {/* Top Status Bar */}
      <div className="bw-card grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between p-3.5">
        <div className="flex items-center gap-2 text-xs font-mono font-medium text-[#09090B]">
          <Clock className="h-3.5 w-3.5 text-[#71717A]" />
          <span>{istClock || "--:--:--"} IST</span>
        </div>

        <div className="flex items-center justify-end sm:justify-start">
          <span className="rounded-md border border-[#E5E7EB] bg-[#FAFAFA] px-2.5 py-1 text-xs font-mono font-medium text-[#09090B]">
            Cutoff: {formatCutoffDisplay(cutoffTime)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {isOnline ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
              <Wifi className="h-3 w-3" />
              <span>
                Online
                {queuedCount > 0 ? ` · Syncing (${queuedCount})` : ""}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
              <WifiOff className="h-3 w-3" />
              <span>Offline — Queued: {queuedCount}</span>
            </span>
          )}

          {isOnline && queuedCount > 0 && (
            <button
              type="button"
              onClick={flushOfflineQueue}
              disabled={isSyncing}
              className="btn-white inline-flex h-7 items-center gap-1 px-2 text-xs"
            >
              <RefreshCw
                className={`h-3 w-3 ${isSyncing ? "animate-spin" : ""}`}
              />
              <span>Sync</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-end">
          <span className="rounded-md bg-[#09090B] px-2.5 py-1 text-xs font-mono font-medium text-white">
            Today: {entries.length}
          </span>
        </div>
      </div>

      {toast && (
        <div
          role="alert"
          className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium shadow-sm ${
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
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="bw-card lg:col-span-7 p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-sm font-semibold text-[#09090B]">
                QR ID Card Scanner
              </h1>
              <p className="text-xs text-[#71717A]">
                Point camera at Anna University Student ID QR
              </p>
            </div>

            <div className="flex items-center gap-2">
              {cameraActive && cameras.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    startCameraWithDevice((activeCameraIdx + 1) % cameras.length)
                  }
                  className="btn-white inline-flex h-11 items-center gap-1.5 px-3 text-xs"
                  title="Switch Camera"
                >
                  <SwitchCamera className="h-4 w-4" />
                  <span className="hidden sm:inline">Switch</span>
                </button>
              )}

              <button
                type="button"
                onClick={
                  cameraActive
                    ? safelyStopScanner
                    : () => startCameraWithDevice()
                }
                className={`inline-flex h-11 items-center gap-2 px-4 text-xs ${
                  cameraActive ? "btn-white" : "btn-black"
                }`}
              >
                {cameraActive ? (
                  <>
                    <CameraOff className="h-4 w-4" />
                    <span>Stop Camera</span>
                  </>
                ) : (
                  <>
                    <Camera className="h-4 w-4" />
                    <span>Start Camera</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="relative overflow-hidden rounded-lg border border-[#E5E7EB] bg-[#09090B] min-h-[260px] flex items-center justify-center">
            <div
              id="qr-reader-viewport"
              className={cameraActive ? "w-full" : "hidden"}
            />
            {!cameraActive && (
              <div className="flex flex-col items-center justify-center p-6 text-center text-white/80">
                <Camera className="mb-2 h-8 w-8 text-white/50" />
                <p className="text-sm font-medium text-white">
                  Camera is paused
                </p>
                <p className="mt-1 max-w-xs text-xs text-white/60">
                  Tap &ldquo;Start Camera&rdquo; to scan ID cards or enter the
                  12-digit Register No manually.
                </p>
                {cameraError && (
                  <p className="mt-3 rounded-md bg-red-500/20 px-3 py-1.5 text-xs text-red-200">
                    {cameraError}
                  </p>
                )}
              </div>
            )}

            {cameraActive && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="relative h-52 w-52">
                  <span className="absolute left-0 top-0 h-6 w-6 border-l-2 border-t-2 border-white" />
                  <span className="absolute right-0 top-0 h-6 w-6 border-r-2 border-t-2 border-white" />
                  <span className="absolute bottom-0 left-0 h-6 w-6 border-b-2 border-l-2 border-white" />
                  <span className="absolute bottom-0 right-0 h-6 w-6 border-b-2 border-r-2 border-white" />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Manual 12-Digit Register No Fallback */}
        <div className="bw-card lg:col-span-5 p-4 sm:p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] text-[#09090B]">
                <Keyboard className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#09090B]">
                  Manual Register Number
                </h2>
                <p className="text-xs text-[#71717A]">
                  For damaged QR or lost ID card
                </p>
              </div>
            </div>

            <form onSubmit={handleManualSubmit} className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor="manual-reg-input"
                  className="mb-1.5 block text-xs font-medium text-[#09090B]"
                >
                  12-Digit Register Number
                </label>
                <input
                  id="manual-reg-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={12}
                  value={manualRegNo}
                  onChange={(e) => setManualRegNo(e.target.value)}
                  placeholder="e.g. 950024104006"
                  className="bw-input h-12 w-full px-3.5 font-mono text-sm"
                />
              </div>

              {manualPreview && (
                <div className="rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] px-3 py-2 text-xs">
                  <span className="font-semibold text-[#09090B]">
                    {manualPreview.name}
                  </span>
                  <span className="ml-2 font-mono text-[#71717A]">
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

          <div className="mt-4 border-t border-[#E5E7EB] pt-3 text-[11px] text-[#71717A]">
            Offline cache loaded:{" "}
            <span className="font-mono font-medium text-[#09090B]">
              {Object.keys(byRegNo).length}
            </span>{" "}
            students
          </div>
        </div>
      </div>

      {/* Today's Live List */}
      <div className="bw-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] px-4 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#09090B]">
              Today&apos;s Late Entries ({todayDateKey})
            </h2>
            <p className="text-xs text-[#71717A]">
              Auto-resets daily at midnight IST
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={entries.length === 0}
            className="btn-white inline-flex h-10 items-center gap-1.5 px-3.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download Today&apos;s CSV</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#FAFAFA] text-[#71717A]">
                <th className="px-4 py-2.5 font-medium">Time</th>
                <th className="px-4 py-2.5 font-medium">Register No</th>
                <th className="px-4 py-2.5 font-medium">Student Name</th>
                <th className="px-4 py-2.5 font-medium">Dept / Yr</th>
                <th className="px-4 py-2.5 font-medium text-right">Late</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {entries.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-8 text-center text-xs text-[#71717A]"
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
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-[#71717A]">
                      {getISTParts(new Date(entry.timestamp)).timeFormatted}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono font-medium text-[#09090B]">
                      {entry.regNo}
                    </td>
                    <td className="px-4 py-3 font-medium text-[#09090B]">
                      {entry.studentName === "UNREGISTERED" ? (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          UNREGISTERED
                        </span>
                      ) : (
                        entry.studentName
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-[#71717A]">
                      {entry.department} · {formatYearLabel(entry.yearOfStudy)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-medium text-[#09090B]">
                      {entry.minutesLate}m
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
