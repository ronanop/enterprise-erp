"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Copy,
  Download,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { SetupConfirmDialog } from "@/components/hr/setup/setup-confirm";
import {
  SetupDrawer,
  SetupField,
  SetupInput,
  SetupSelect,
} from "@/components/hr/setup/setup-drawer";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ApiClientError, apiClient, resourceService } from "@/services/api-client";

/** Long ZK pulls bypass Next rewrite (proxy cuts ~60–90s mid-dump). */
function biometricDownloadBaseUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1") {
    // Same hostname as the UI so CORS + bearer auth stay simple.
    return `http://${host}:8000/api/v1`;
  }
  return undefined;
}

const DEVICE_MODELS = [
  {
    value: "fingerprint_k40_zkteco_pro",
    label: "ZKTeco K40 Pro",
    defaultName: "ZKTeco K40 Pro",
    defaultPort: "4370",
  },
  {
    value: "fingerprint_k40_timelabs",
    label: "Fingerprint K40 TimeLabs",
    defaultName: "Fingerprint K40 TimeLabs",
    defaultPort: "4370",
  },
] as const;

type SyncMode = "pull" | "adms" | "both";

type Device = {
  id: string;
  device_code: string;
  device_name: string;
  device_model?: string | null;
  ip_address?: string | null;
  port?: number | null;
  subnet_mask?: string | null;
  gateway?: string | null;
  comm_password?: string | null;
  location_text?: string | null;
  serial_number?: string | null;
  sync_mode?: SyncMode | string | null;
  last_adms_at?: string | null;
  status: string;
  branch_id: string;
  /** Live TCP probe from list API (Active / Inactive column). */
  reachable?: boolean | null;
};

type AdmsSetup = {
  enabled: boolean;
  server_url: string;
  path_hint: string;
  instructions: string[];
};

type Option = { id: string; label: string };

type LiveLogItem = {
  id: string;
  employee_id: string;
  employee_code?: string | null;
  employee_name?: string | null;
  attendance_date: string;
  check_in_at?: string | null;
  check_out_at?: string | null;
  attendance_status: string;
  notes?: string | null;
  updated_at?: string | null;
};

type PunchItem = {
  id: string;
  device_id?: string | null;
  device_code: string;
  employee_id?: string | null;
  employee_code?: string | null;
  employee_name?: string | null;
  employee_code_raw: string;
  punched_at: string;
  attendance_date: string;
  notes?: string | null;
};

type LiveFeed = {
  device: Device;
  reachable: boolean;
  reachability_message: string;
  today_ingested_count: number;
  today_punch_count?: number;
  punches?: PunchItem[];
  ingested_records: LiveLogItem[];
};

/** Live TCP status for the Status column (not the DB enable flag). */
type ConnStatus = "checking" | "connected" | "inactive" | "disabled";

function modelLabel(value?: string | null) {
  return DEVICE_MODELS.find((m) => m.value === value)?.label ?? value ?? "-";
}

function ConnectionStatusBadge({ status }: { status: ConnStatus }) {
  if (status === "checking") {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" aria-hidden />
        Checking…
      </span>
    );
  }
  if (status === "connected") {
    return (
      <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-emerald-800">
        Active
      </span>
    );
  }
  if (status === "disabled") {
    return (
      <span className="inline-flex items-center rounded-md border border-border bg-muted px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        Disabled
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-amber-900">
      Inactive
    </span>
  );
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/;

function formatDateTime(value?: string | null) {
  if (!value) return "-";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

/** Next free K40-NN from existing codes (avoids 409 when list length ≠ highest suffix). */
function nextDeviceCode(devices: Device[]): string {
  let maxN = 0;
  for (const d of devices) {
    const m = /^K40-(\d+)$/i.exec((d.device_code || "").trim());
    if (m) maxN = Math.max(maxN, Number.parseInt(m[1], 10) || 0);
  }
  return `K40-${String(maxN + 1).padStart(2, "0")}`;
}

export default function BiometricDevicesPage() {
  const [rows, setRows] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [branches, setBranches] = useState<Option[]>([]);
  const [branchId, setBranchId] = useState("");
  const [deviceModel, setDeviceModel] = useState<string>(DEVICE_MODELS[0].value);
  const [deviceCode, setDeviceCode] = useState("K40-01");
  const [deviceName, setDeviceName] = useState<string>(DEVICE_MODELS[0].defaultName);
  const [ipAddress, setIpAddress] = useState("");
  const [port, setPort] = useState<string>(DEVICE_MODELS[0].defaultPort);
  const [subnetMask, setSubnetMask] = useState("255.255.255.0");
  const [gateway, setGateway] = useState("0.0.0.0");
  const [commPassword, setCommPassword] = useState("0");
  const [location, setLocation] = useState("");
  const [serialNumber, setSerialNumber] = useState("");
  const [syncMode, setSyncMode] = useState<SyncMode>("pull");
  const [admsSetup, setAdmsSetup] = useState<AdmsSetup | null>(null);
  const [createdApiKey, setCreatedApiKey] = useState<string | null>(null);
  const [feedDevice, setFeedDevice] = useState<Device | null>(null);
  const [feed, setFeed] = useState<LiveFeed | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedLoading, setFeedLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteDevice, setConfirmDeleteDevice] = useState<Device | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const downloadingLock = useRef(false);
  const [connById, setConnById] = useState<Record<string, ConnStatus>>({});

  /** Probe Status via same-origin API (same path Live feed uses — no cross-origin :8000). */
  const refreshConnectionStatus = useCallback(async (devices: Device[]) => {
    if (!devices.length) return;
    setConnById((prev) => {
      const pending = { ...prev };
      for (const d of devices) {
        if (String(d.status || "").toLowerCase() !== "active") {
          pending[d.id] = "disabled";
        } else if (pending[d.id] !== "connected" && pending[d.id] !== "inactive") {
          pending[d.id] = "checking";
        }
      }
      return pending;
    });

    try {
      const res = await apiClient<
        { device_id: string; reachable: boolean; enabled?: boolean }[]
      >("/hr/biometric-devices/connectivity", {
        method: "GET",
        timeoutMs: 20_000,
      });
      const rows = Array.isArray(res.data) ? res.data : [];
      if (!rows.length) return;
      const next: Record<string, ConnStatus> = {};
      for (const d of devices) {
        const hit = rows.find((r) => String(r.device_id) === d.id);
        if (String(d.status || "").toLowerCase() !== "active") next[d.id] = "disabled";
        else if (hit?.enabled === false) next[d.id] = "disabled";
        else if (hit?.reachable === true) next[d.id] = "connected";
        else next[d.id] = "inactive";
      }
      setConnById((prev) => ({ ...prev, ...next }));
    } catch {
      // Keep last known status; do not force Inactive on network blips.
    }
  }, []);

  const loadFeed = useCallback(
    async (deviceId: string, opts?: { silent?: boolean; skipProbe?: boolean }) => {
      if (!opts?.silent) {
        setFeedLoading(true);
        setFeedError(null);
      }
      try {
        const res = await apiClient<LiveFeed>(`/hr/biometric-devices/${deviceId}/live-feed`, {
          method: "GET",
          query: {
            days: 7,
            // Always probe on first open so Status stays in sync with the banner.
            ...(opts?.silent || opts?.skipProbe ? { skip_probe: true } : {}),
          },
          timeoutMs: 45_000,
        });
        setFeed(res.data ?? null);
        setFeedError(null);
        // Only trust a real TCP probe (skip_probe fabricates reachable=true).
        if (
          res.data &&
          !opts?.skipProbe &&
          !opts?.silent &&
          typeof res.data.reachable === "boolean"
        ) {
          setConnById((prev) => ({
            ...prev,
            [deviceId]: res.data?.reachable ? "connected" : "inactive",
          }));
        }
      } catch (err) {
        const message =
          err instanceof ApiClientError
            ? err.message
            : "Failed to load device feed from database";
        if (!opts?.silent) {
          toast(message, "error");
          setFeed(null);
          setFeedError(message);
        }
      } finally {
        if (!opts?.silent) setFeedLoading(false);
      }
    },
    [],
  );

  const openDeviceFeed = useCallback(
    (device: Device) => {
      setFeedDevice(device);
      setFeed(null);
      setFeedError(null);
      void loadFeed(device.id);
    },
    [loadFeed],
  );

  const closeDeviceFeed = useCallback(() => {
    setFeedDevice(null);
    setFeed(null);
    setFeedError(null);
  }, []);

  const loadAdmsSetup = useCallback(async () => {
    try {
      const origin =
        typeof window !== "undefined" ? window.location.origin.replace(/\/+$/, "") : "";
      const res = await apiClient<AdmsSetup>("/hr/biometric-devices/adms-setup", {
        method: "GET",
        query: origin ? { public_base_url: origin } : undefined,
        timeoutMs: 10_000,
      });
      if (res.data) setAdmsSetup(res.data);
    } catch {
      /* optional panel */
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      // Fast list (no TCP probe) so the table renders immediately.
      const res = await apiClient<Device[]>("/hr/biometric-devices", {
        method: "GET",
        query: { page_size: 100, probe: false },
        timeoutMs: 15_000,
      });
      const list = (Array.isArray(res.data) ? res.data : []) as Device[];
      setRows(list);
      void refreshConnectionStatus(list);
      void loadAdmsSetup();
    } catch (err) {
      const message =
        err instanceof ApiClientError
          ? err.message
          : "Failed to load biometric devices";
      setLoadError(message);
      toast(message, "error");
    } finally {
      setLoading(false);
    }
  }, [refreshConnectionStatus, loadAdmsSetup]);

  // Re-check connectivity every minute while the page is open.
  useEffect(() => {
    if (!rows.length) return;
    const timer = window.setInterval(() => {
      void refreshConnectionStatus(rows);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [rows, refreshConnectionStatus]);

  const loadBranches = useCallback(async () => {
    try {
      const res = await resourceService.list("/branches", { page_size: 200 });
      const list = Array.isArray(res.data) ? res.data : [];
      const opts = list.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: String(r.id),
          label: String(r.branch_name ?? r.name ?? r.branch_code ?? r.id),
        };
      });
      setBranches(opts);
      setBranchId((prev) => prev || opts[0]?.id || "");
    } catch {
      toast("Failed to load branches", "error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const fetchPunches = useCallback(
    async (device: Device, opts?: { silent?: boolean }) => {
      if (downloadingLock.current) return;
      downloadingLock.current = true;
      setDownloadingId(device.id);
      try {
        const res = await apiClient<{
          logs_read: number;
          logs_on_device?: number;
          logs_already_saved?: number;
          logs_new?: number;
          relinked?: number;
          created: number;
          updated: number;
          skipped: number;
          background?: boolean;
          job_status?: string;
        }>(`/hr/biometric-devices/${device.id}/download`, {
          method: "POST",
          baseUrl: biometricDownloadBaseUrl(),
          timeoutMs: 300_000,
        });
        const data = res.data;
        if (data?.background) {
          // Server pulls the full device log in a background job (~2-3 min);
          // punches appear in the live feed when it finishes.
          if (!opts?.silent) {
            toast(
              data.job_status === "already_running"
                ? "Fetch already in progress — punches will appear in the live feed shortly."
                : "Fetch started — punches will appear in the live feed in a few minutes.",
              "success",
            );
          }
          if (feedDevice?.id === device.id) {
            void loadFeed(device.id, { silent: Boolean(opts?.silent), skipProbe: true });
          }
          return;
        }
        const read = data?.logs_new ?? data?.logs_read ?? 0;
        const already = data?.logs_already_saved ?? 0;
        const onDevice = data?.logs_on_device ?? read + already;
        const relinked = data?.relinked ?? 0;
        const saved = (data?.created ?? 0) + (data?.updated ?? 0);
        const skipped = data?.skipped ?? 0;
        if (!opts?.silent) {
          if (onDevice === 0 && relinked === 0) {
            toast("Connected. No punch logs in the last 4 days.", "success");
          } else if (read === 0 && already > 0 && saved === 0 && relinked === 0) {
            toast(
              `Up to date — ${already} punch(es) already in DB, 0 new.`,
              "success",
            );
          } else if (saved === 0 && relinked === 0) {
            toast(
              `Read ${read} new punch(es). None matched an Emp ID (CDPL/VPL/CT number must exist in HR).`,
              "error",
            );
          } else {
            const skipNote = skipped ? ` · ${skipped} unmatched codes skipped` : "";
            const alreadyNote = already ? ` · ${already} already saved` : "";
            const relinkNote = relinked ? ` · linked ${relinked} older punch(es)` : "";
            toast(
              `Saved ${saved} attendance row(s) from ${read} new punch(es)${alreadyNote}${relinkNote}${skipNote}.`,
              "success",
            );
          }
        } else if (saved > 0) {
          toast(`Auto-fetch: ${saved} attendance row(s) updated.`, "success");
        }
        if (feedDevice?.id === device.id) {
          void loadFeed(device.id, { silent: Boolean(opts?.silent), skipProbe: true });
        }
      } catch (err) {
        if (!opts?.silent) {
          toast(
            err instanceof ApiClientError ? err.message : "Could not fetch punches",
            "error",
          );
        }
      } finally {
        downloadingLock.current = false;
        setDownloadingId(null);
      }
    },
    [feedDevice?.id, loadFeed],
  );

  // Live feed is DB-only. A background worker pulls machines; this drawer
  // just refreshes saved punches (including previous days) every 1 minute.
  useEffect(() => {
    if (!feedDevice?.id) return;
    const id = feedDevice.id;
    const timer = window.setInterval(() => {
      void loadFeed(id, { silent: true, skipProbe: true });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [feedDevice?.id, loadFeed]);

  const fetchAllActive = useCallback(
    async (opts?: { silent?: boolean }) => {
      const active = rows.filter(
        (r) => r.status === "active" && r.ip_address && r.port,
      );
      if (!active.length || downloadingLock.current) return;
      downloadingLock.current = true;
      let totalSaved = 0;
      let backgroundCount = 0;
      try {
        for (const device of active) {
          setDownloadingId(device.id);
          try {
            const res = await apiClient<{
              logs_read: number;
              logs_new?: number;
              created: number;
              updated: number;
              skipped: number;
              background?: boolean;
            }>(`/hr/biometric-devices/${device.id}/download`, {
              method: "POST",
              baseUrl: biometricDownloadBaseUrl(),
              timeoutMs: 300_000,
            });
            if (res.data?.background) {
              backgroundCount += 1;
            } else {
              totalSaved += (res.data?.created ?? 0) + (res.data?.updated ?? 0);
            }
          } catch (err) {
            if (!opts?.silent) {
              toast(
                err instanceof ApiClientError
                  ? err.message
                  : `Could not fetch punches from ${device.device_code}`,
                "error",
              );
            }
          }
        }
        if (opts?.silent && totalSaved > 0) {
          toast(`Auto-fetch: ${totalSaved} attendance row(s) updated.`, "success");
        }
        if (!opts?.silent && backgroundCount > 0) {
          toast(
            `Fetch started for ${backgroundCount} device(s) — punches will appear in the live feed in a few minutes.`,
            "success",
          );
        }
        if (feedDevice) void loadFeed(feedDevice.id);
      } finally {
        downloadingLock.current = false;
        setDownloadingId(null);
      }
    },
    [rows, feedDevice, loadFeed],
  );

  function openCreate() {
    const model = DEVICE_MODELS[0];
    setEditingId(null);
    setDeviceModel(model.value);
    setDeviceCode(nextDeviceCode(rows));
    setDeviceName(model.defaultName);
    setIpAddress("");
    setPort(model.defaultPort);
    setSubnetMask("255.255.255.0");
    setGateway("0.0.0.0");
    setCommPassword("0");
    setLocation("");
    setSerialNumber("");
    setSyncMode("pull");
    setCreatedApiKey(null);
    setOpen(true);
    void loadBranches();
  }

  function openEdit(device: Device) {
    setEditingId(device.id);
    setDeviceModel(device.device_model || DEVICE_MODELS[0].value);
    setDeviceCode(device.device_code);
    setDeviceName(device.device_name);
    setBranchId(device.branch_id);
    setIpAddress(device.ip_address ?? "");
    setPort(device.port != null ? String(device.port) : DEVICE_MODELS[0].defaultPort);
    setSubnetMask(device.subnet_mask ?? "255.255.255.0");
    setGateway(device.gateway ?? "0.0.0.0");
    setCommPassword(device.comm_password ?? "0");
    setLocation(device.location_text ?? "");
    setSerialNumber(device.serial_number ?? "");
    setSyncMode(
      device.sync_mode === "adms" || device.sync_mode === "both" || device.sync_mode === "pull"
        ? device.sync_mode
        : "pull",
    );
    setCreatedApiKey(null);
    setOpen(true);
    void loadBranches();
  }

  function onModelChange(value: string) {
    if (editingId) {
      setDeviceModel(value);
      return;
    }
    setDeviceModel(value);
    const model = DEVICE_MODELS.find((m) => m.value === value);
    if (model) {
      setDeviceName(model.defaultName);
      setPort(model.defaultPort);
    }
  }

  function requestRemoveDevice(device: Device) {
    if (deletingId) return;
    setConfirmDeleteDevice(device);
  }

  async function removeDevice(device: Device) {
    if (deletingId) return;
    setDeletingId(device.id);
    try {
      await resourceService.delete("/hr/biometric-devices", device.id);
      toast("Device removed", "success");
      setConfirmDeleteDevice(null);
      if (feedDevice?.id === device.id) closeDeviceFeed();
      await load();
    } catch (err) {
      toast(err instanceof ApiClientError ? err.message : "Could not remove device", "error");
    } finally {
      setDeletingId(null);
    }
  }

  async function submit() {
    const code = deviceCode.trim();
    const name = deviceName.trim();
    const ip = ipAddress.trim();
    const serial = serialNumber.trim().toUpperCase();
    const portNum = Number(port);
    const needsPull = syncMode === "pull" || syncMode === "both";
    const needsAdms = syncMode === "adms" || syncMode === "both";
    if (!branchId) {
      toast("Select a branch", "error");
      return;
    }
    if (!code || !name) {
      toast("Device code and name are required", "error");
      return;
    }
    if (needsPull && !ip) {
      toast("IP address is required for pull / both", "error");
      return;
    }
    if (needsPull && (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535)) {
      toast("Enter a valid port (1-65535)", "error");
      return;
    }
    if (needsAdms && !serial) {
      toast("Serial number is required for ADMS / both", "error");
      return;
    }
    const mask = subnetMask.trim();
    const gw = gateway.trim();
    const comm = commPassword.trim();
    if (mask && !IPV4.test(mask)) {
      toast("Subnet mask must be an IPv4 address", "error");
      return;
    }
    if (gw && !IPV4.test(gw)) {
      toast("Gateway must be an IPv4 address", "error");
      return;
    }
    if (comm && comm !== "0" && !/^\d{1,6}$/.test(comm)) {
      toast("Communication password must be 0, or 1 to 6 digits", "error");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        branch_id: branchId,
        device_code: code,
        device_name: name,
        device_model: deviceModel,
        ip_address: ip || null,
        port: needsPull ? portNum : portNum || null,
        subnet_mask: mask || null,
        gateway: gw || null,
        comm_password: comm || "0",
        location_text: location.trim() || null,
        serial_number: serial || null,
        sync_mode: syncMode,
        status: "active" as const,
      };

      if (editingId) {
        await resourceService.update("/hr/biometric-devices", editingId, payload);
        toast("Device updated", "success");
        setOpen(false);
        setEditingId(null);
        void load();
        return;
      }

      const created = await resourceService.create("/hr/biometric-devices", payload);
      const apiKey = (created.data as { api_key?: string } | undefined)?.api_key ?? null;
      setCreatedApiKey(apiKey);
      toast("Device registered", "success");
      void load();
      if (!apiKey) setOpen(false);
    } catch (err) {
      const message =
        err instanceof ApiClientError
          ? err.message
          : editingId
            ? "Update failed"
            : "Create failed";
      toast(
        message.includes("already")
          ? message
          : message || "Device code may already exist — try a different code.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <SetupToastHost />
      <PageHeader
        title="Biometric devices"
        description="Use Pull (LAN IP:port) and/or ADMS push (serial → public HRMS). Delhi can stay on Pull; Mumbai can use ADMS when HRMS is on a public IP."
        actions={
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className="size-3.5" />
              Refresh
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => void fetchAllActive()}
              disabled={
                !!downloadingId ||
                !rows.some(
                  (r) =>
                    r.status === "active" &&
                    r.ip_address &&
                    (r.sync_mode === "pull" || r.sync_mode === "both" || !r.sync_mode),
                )
              }
            >
              <Download className="size-3.5" />
              {downloadingId ? "Fetching…" : "Fetch punches"}
            </Button>
            <Button
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={openCreate}
            >
              <Plus className="size-3.5" />
              Add device
            </Button>
          </div>
        }
      />

      {admsSetup ? (
        <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-foreground">ADMS cloud setup</p>
              <p className="mt-1 text-xs text-muted-foreground">
                On the ZK machine set Cloud / ADMS Server to this URL. Register the device with
                sync mode ADMS or Both and its serial number.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 cursor-pointer gap-1.5 transition-colors duration-200"
              onClick={() => {
                void navigator.clipboard.writeText(admsSetup.server_url);
                toast("ADMS server URL copied");
              }}
            >
              <Copy className="size-3.5" />
              Copy server URL
            </Button>
          </div>
          <pre className="mt-3 overflow-x-auto rounded-md border border-border/70 bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
            {admsSetup.server_url}
          </pre>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            {admsSetup.instructions.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="overflow-hidden rounded-lg border border-border bg-card">
        {loading && !rows.length ? (
          <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            Loading biometric devices…
          </p>
        ) : loadError && !rows.length ? (
          <div className="space-y-3 p-4">
            <p className="text-sm text-amber-950">{loadError}</p>
            <Button
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => void load()}
            >
              <RefreshCw className="size-3.5" />
              Retry
            </Button>
          </div>
        ) : !rows.length ? (
          <p className="p-4 text-sm text-muted-foreground">No biometric devices registered</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1100px] text-left text-sm">
              <thead className="border-b border-border bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Code</th>
                  <th className="px-3 py-2 font-medium">Model</th>
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Sync</th>
                  <th className="px-3 py-2 font-medium">IP / Port</th>
                  <th className="px-3 py-2 font-medium">Serial</th>
                  <th className="px-3 py-2 font-medium">Location</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="sticky right-0 z-10 bg-muted px-3 py-2 text-right font-medium shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.2)]">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr
                    key={r.id}
                    className="cursor-pointer transition-colors duration-150 hover:bg-muted/30"
                    onClick={() => openDeviceFeed(r)}
                  >
                    <td className="px-3 py-2 font-medium">{r.device_code}</td>
                    <td className="px-3 py-2 text-muted-foreground">{modelLabel(r.device_model)}</td>
                    <td className="px-3 py-2">{r.device_name}</td>
                    <td className="px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground">
                      {r.sync_mode || "pull"}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">
                      {r.ip_address ? `${r.ip_address}:${r.port ?? "-"}` : "—"}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                      {r.serial_number || "—"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {r.location_text?.trim() ? r.location_text : "—"}
                    </td>
                    <td className="px-3 py-2">
                      <ConnectionStatusBadge
                        status={connById[r.id] ?? "checking"}
                      />
                    </td>
                    <td className="sticky right-0 z-10 bg-card px-3 py-2 text-right whitespace-nowrap shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.15)]">
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-8 cursor-pointer transition-colors duration-200"
                          disabled={downloadingId === r.id}
                          title={downloadingId === r.id ? "Fetching…" : "Fetch punches"}
                          aria-label={`Fetch punches from ${r.device_code}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            void fetchPunches(r);
                          }}
                        >
                          {downloadingId === r.id ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Download className="size-3.5" />
                          )}
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-8 cursor-pointer transition-colors duration-200"
                          title="Edit device"
                          aria-label={`Edit ${r.device_code}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            openEdit(r);
                          }}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-8 cursor-pointer text-destructive transition-colors duration-200 hover:bg-destructive/10 hover:text-destructive"
                          disabled={deletingId === r.id}
                          title={deletingId === r.id ? "Removing…" : "Remove device"}
                          aria-label={`Remove ${r.device_code}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            requestRemoveDevice(r);
                          }}
                        >
                          {deletingId === r.id ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="size-3.5" />
                          )}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <SetupDrawer
        open={!!feedDevice}
        wide
        title={feedDevice ? `${feedDevice.device_code} · Live feed` : "Device feed"}
        description={
          feedDevice
            ? `${feedDevice.device_name} · ${feedDevice.ip_address ?? "-"}:${feedDevice.port ?? "-"}`
            : undefined
        }
        onClose={closeDeviceFeed}
        footer={
          feedDevice ? (
            <div className="flex gap-2">
              <Button
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => void fetchPunches(feedDevice)}
                disabled={downloadingId === feedDevice.id}
              >
                <Download className="size-3.5" />
                {downloadingId === feedDevice.id
                  ? "Fetching… (1–3 min)"
                  : "Fetch punches"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => void loadFeed(feedDevice.id)}
                disabled={feedLoading}
              >
                <RefreshCw className={cn("size-3.5", feedLoading && "animate-spin")} />
                Refresh feed
              </Button>
            </div>
          ) : null
        }
      >
        {feedLoading && !feed ? (
          <p className="text-sm text-muted-foreground">Loading device data…</p>
        ) : feed ? (
          <div className="space-y-4">
            <div
              className={cn(
                "flex gap-3 rounded-lg border px-3 py-2.5 text-sm",
                feed.reachable
                  ? "border-emerald-200 bg-emerald-50/80 text-emerald-950"
                  : "border-amber-200 bg-amber-50/80 text-amber-950",
              )}
            >
              {feed.reachable ? (
                <Wifi className="mt-0.5 size-4 shrink-0" aria-hidden />
              ) : (
                <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden />
              )}
              <div className="min-w-0">
                <p className="font-medium">{feed.reachable ? "Device reachable" : "Device not reachable"}</p>
                <p className="mt-0.5 text-xs opacity-90">{feed.reachability_message}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
              <Activity className="size-4 text-muted-foreground" aria-hidden />
              <span>
                <span className="font-medium tabular-nums">{feed.today_punch_count ?? 0}</span>
                <span className="text-muted-foreground"> punches today</span>
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="text-xs text-muted-foreground">
                Feed refreshes every 1 min · machines sync in background
              </span>
            </div>

            <p className="text-xs text-muted-foreground">
              Shows punches already saved in ERP (last 7 days, newest first). Celery beat
              pulls today&apos;s logs every minute from pull/both (and ADMS devices with LAN
              IP). Pure ADMS without IP relies on device push. Use Fetch for an on-demand pull.
            </p>

            <div>
              <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Punch log (this device · last 7 days)
              </p>
              {!(feed.punches?.length) ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                  {downloadingId === feedDevice?.id
                    ? "Fetching punches from the machine…"
                    : "No punches stored for this device in the last 7 days. Wait for background sync, or click Fetch punches."}
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full min-w-[480px] text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">Time</th>
                        <th className="px-3 py-2 font-medium">Employee</th>
                        <th className="px-3 py-2 font-medium">Code</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {(feed.punches ?? []).map((p) => (
                        <tr key={p.id} className="transition-colors duration-150 hover:bg-muted/20">
                          <td className="px-3 py-2 whitespace-nowrap text-xs">{formatDateTime(p.punched_at)}</td>
                          <td className="px-3 py-2 font-medium">{p.employee_name || "—"}</td>
                          <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                            {p.employee_code || p.employee_code_raw}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-3 text-sm text-amber-950">
            <p className="font-medium">Could not load feed</p>
            <p className="text-xs opacity-90">
              {feedError ||
                "The API did not respond. If this device IP is on another VLAN, Fetch punches will fail until the host can reach it — Refresh feed still reads saved punches from ERP."}
            </p>
            {feedDevice ? (
              <Button
                size="sm"
                variant="outline"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => void loadFeed(feedDevice.id)}
                disabled={feedLoading}
              >
                <RefreshCw className={cn("size-3.5", feedLoading && "animate-spin")} />
                Retry feed
              </Button>
            ) : null}
          </div>
        )}
      </SetupDrawer>

      <SetupDrawer
        open={open}
        title={
          createdApiKey
            ? "Device registered"
            : editingId
              ? "Edit biometric device"
              : "Add biometric device"
        }
        description={
          createdApiKey
            ? "Copy the API key now - it will not be shown again."
            : editingId
              ? "Update network credentials and location. Location is optional (gate / floor)."
              : "Copy IP, subnet mask, gateway, port 4370, and the communication password from the K40 Comm. menu."
        }
        onClose={() => {
          setOpen(false);
          setEditingId(null);
        }}
        footer={
          createdApiKey ? (
            <Button
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => {
                setOpen(false);
                setEditingId(null);
              }}
            >
              Done
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => {
                  setOpen(false);
                  setEditingId(null);
                }}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => void submit()}
                disabled={saving}
              >
                {saving ? "Saving…" : editingId ? "Save changes" : "Register device"}
              </Button>
            </>
          )
        }
      >
        {createdApiKey ? (
          <div className="space-y-3">
            <SetupField label="API key" hint="Store this securely for device-sync authentication.">
              <SetupInput readOnly value={createdApiKey} className="font-mono text-xs" />
            </SetupField>
            <Button
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => {
                void navigator.clipboard.writeText(createdApiKey);
                toast("API key copied", "success");
              }}
            >
              Copy API key
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <SetupField label="Device model" required>
              <SetupSelect value={deviceModel} onChange={(e) => onModelChange(e.target.value)}>
                {DEVICE_MODELS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </SetupSelect>
            </SetupField>
            <SetupField label="Branch" required>
              <SetupSelect value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">Select branch</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </SetupSelect>
            </SetupField>
            <SetupField label="Device code" required>
              <SetupInput
                value={deviceCode}
                onChange={(e) => setDeviceCode(e.target.value)}
                placeholder="K40-01"
              />
            </SetupField>
            <SetupField label="Device name" required>
              <SetupInput
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="ZKTeco K40 Pro"
              />
            </SetupField>
            <SetupField
              label="Sync mode"
              required
              hint="Pull = LAN TCP. ADMS = device pushes to public HRMS. Both = either."
            >
              <SetupSelect
                value={syncMode}
                onChange={(e) => setSyncMode(e.target.value as SyncMode)}
              >
                <option value="pull">Pull (LAN IP)</option>
                <option value="adms">ADMS (cloud push)</option>
                <option value="both">Both</option>
              </SetupSelect>
            </SetupField>
            {(syncMode === "adms" || syncMode === "both") && (
              <SetupField
                label="Serial number"
                required
                hint="From the ZK machine System / About menu (ADMS SN)."
              >
                <SetupInput
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  placeholder="e.g. CKJG241234567"
                  autoComplete="off"
                  className="font-mono text-xs uppercase"
                />
              </SetupField>
            )}
            <div className="grid grid-cols-2 gap-3">
              <SetupField
                label="IP address"
                required={syncMode !== "adms"}
                hint="Device LAN / public IP (not needed for ADMS-only)"
              >
                <SetupInput
                  value={ipAddress}
                  onChange={(e) => setIpAddress(e.target.value)}
                  placeholder="192.168.1.50"
                  inputMode="decimal"
                  autoComplete="off"
                />
              </SetupField>
              <SetupField
                label="Port"
                required={syncMode !== "adms"}
                hint="Default ZK / TimeLabs 4370"
              >
                <SetupInput
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="4370"
                  inputMode="numeric"
                />
              </SetupField>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <SetupField label="Subnet mask" hint="Device Comm. menu. Default 255.255.255.0">
                <SetupInput
                  value={subnetMask}
                  onChange={(e) => setSubnetMask(e.target.value)}
                  placeholder="255.255.255.0"
                  inputMode="decimal"
                  autoComplete="off"
                />
              </SetupField>
              <SetupField label="Gateway" hint="Device Comm. menu. Default 0.0.0.0">
                <SetupInput
                  value={gateway}
                  onChange={(e) => setGateway(e.target.value)}
                  placeholder="0.0.0.0"
                  inputMode="decimal"
                  autoComplete="off"
                />
              </SetupField>
            </div>
            <SetupField
              label="Communication password"
              hint="From the device Comm. menu. 0 means no password. 1 to 6 digits."
            >
              <SetupInput
                value={commPassword}
                onChange={(e) => setCommPassword(e.target.value)}
                placeholder="0"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
              />
            </SetupField>
            <SetupField
              label="Location"
              hint={
                location.trim()
                  ? "Gate / floor label shown in the devices list."
                  : "Currently empty — add a gate / floor label (optional)."
              }
            >
              <SetupInput
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Main gate"
              />
            </SetupField>
          </div>
        )}
      </SetupDrawer>

      <SetupConfirmDialog
        open={Boolean(confirmDeleteDevice)}
        title="Remove biometric device"
        message={
          confirmDeleteDevice
            ? `Remove ${confirmDeleteDevice.device_code} (${confirmDeleteDevice.device_name})? Attendance already saved stays in place.`
            : ""
        }
        confirmLabel="Remove"
        destructive
        loading={Boolean(confirmDeleteDevice && deletingId === confirmDeleteDevice.id)}
        onCancel={() => {
          if (!deletingId) setConfirmDeleteDevice(null);
        }}
        onConfirm={() => {
          if (confirmDeleteDevice) void removeDevice(confirmDeleteDevice);
        }}
      />
    </div>
  );
}
