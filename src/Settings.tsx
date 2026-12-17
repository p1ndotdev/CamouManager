import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import pkg from '../package.json';
import type {
  BrowserEngine,
  InstallationAction,
  InstallationStatus,
  LogRow,
  PageProps,
  Version,
} from './types';
import { request, savePath } from './api';
import {
  Button,
  Field,
  ConfirmDialog,
  VirtualTable,
  Column,
  formatDate,
  formatBytes,
} from './components';
import { useI18n } from './i18n';
import {
  engineLabel,
  formatDisplayPath,
  formatVersionLabel,
  maskServerString,
  validateBrowserUrl,
} from './utils';

type TabKey = 'versions' | 'limits' | 'diagnostics';
type EngineFilter = 'all' | BrowserEngine;

export interface SettingsProps extends PageProps {
  installation?: InstallationStatus | null;
  onSetInstallation?: React.Dispatch<React.SetStateAction<InstallationStatus | null>>;
  onClearInstallation?: () => void;
}

export default function Settings({
  snapshot,
  installation: propInstallation,
  onSetInstallation,
  onClearInstallation,
  onRefresh,
  onMessage,
}: SettingsProps) {
  const { language, setLanguage, t } = useI18n();
  const [activeTab, setActiveTab] = useState<TabKey>('versions');

  // Tab 1: Versions & Fingerprint state
  const [engineFilter, setEngineFilter] = useState<EngineFilter>('all');
  const [availableVersions, setAvailableVersions] = useState<Version[]>([]);
  const [hasCheckedUpdates, setHasCheckedUpdates] = useState(false);
  const [selectedAvailableId, setSelectedAvailableId] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [installingVersionId, setInstallingVersionId] = useState<string | null>(null);
  const [deleteVersion, setDeleteVersion] = useState<Version | null>(null);
  const [deletingVersion, setDeletingVersion] = useState(false);
  const [controlPending, setControlPending] = useState<InstallationAction | null>(null);
  const [updatingFingerprint, setUpdatingFingerprint] = useState(false);
  const availReqRef = useRef(0);

  const installation = propInstallation !== undefined ? propInstallation : snapshot.installation ?? null;

  // Tab 2: Runtime Limits & Defaults state
  const [maxRunningInput, setMaxRunningInput] = useState<string>(
    String(snapshot.settings?.max_running ?? 4)
  );
  const [defaultEngine, setDefaultEngine] = useState<BrowserEngine>(
    snapshot.settings?.default_engine || 'camoucat'
  );
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(
    snapshot.settings?.auto_check_updates ?? true
  );
  const [updateCheckHoursInput, setUpdateCheckHoursInput] = useState<string>(
    String(snapshot.settings?.update_check_hours ?? 24)
  );
  const [autoDownloadUpdates, setAutoDownloadUpdates] = useState<boolean>(
    snapshot.settings?.auto_download_updates ?? false
  );
  const [autoUpdateApp, setAutoUpdateApp] = useState<boolean>(
    snapshot.settings?.auto_update_app ?? false
  );
  const [updatingApp, setUpdatingApp] = useState(false);
  const [defaultProxyId, setDefaultProxyId] = useState<string>(
    snapshot.settings?.default_proxy_id ?? ''
  );
  const [autoAssignProxy, setAutoAssignProxy] = useState<boolean>(
    snapshot.settings?.auto_assign_proxy ?? false
  );
  const [defaultStartupUrl, setDefaultStartupUrl] = useState<string>(
    snapshot.settings?.default_startup_url || 'https://duckduckgo.com'
  );
  const [defaultSearchEngine, setDefaultSearchEngine] = useState<string>(
    snapshot.settings?.default_search_engine || 'DuckDuckGo'
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const settingsDirtyRef = useRef(false);

  // Sync settings when snapshot updates (protecting dirty Limits & Defaults form fields)
  useEffect(() => {
    if (!snapshot.settings) return;
    if (snapshot.settings.auto_update_app !== undefined) {
      setAutoUpdateApp(snapshot.settings.auto_update_app);
    }
    if (settingsDirtyRef.current) return;
    if (snapshot.settings.max_running !== undefined) {
      setMaxRunningInput(String(snapshot.settings.max_running));
    }
    if (snapshot.settings.default_engine !== undefined) {
      setDefaultEngine(snapshot.settings.default_engine || 'camoucat');
    }
    if (snapshot.settings.auto_check_updates !== undefined) {
      setAutoCheckUpdates(snapshot.settings.auto_check_updates);
    }
    if (snapshot.settings.update_check_hours !== undefined) {
      setUpdateCheckHoursInput(String(snapshot.settings.update_check_hours));
    }
    if (snapshot.settings.auto_download_updates !== undefined) {
      setAutoDownloadUpdates(snapshot.settings.auto_download_updates);
    }
    if (snapshot.settings.default_proxy_id !== undefined) {
      setDefaultProxyId(snapshot.settings.default_proxy_id);
    }
    if (snapshot.settings.auto_assign_proxy !== undefined) {
      setAutoAssignProxy(snapshot.settings.auto_assign_proxy);
    }
    if (snapshot.settings.default_startup_url !== undefined) {
      setDefaultStartupUrl(snapshot.settings.default_startup_url || 'https://duckduckgo.com');
    }
    if (snapshot.settings.default_search_engine !== undefined) {
      setDefaultSearchEngine(snapshot.settings.default_search_engine || 'DuckDuckGo');
    }
  }, [snapshot.settings]);

  // Tab 3: Diagnostics & Logs state
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [logFilter, setLogFilter] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [exportingLogs, setExportingLogs] = useState(false);
  const [stopAllOpen, setStopAllOpen] = useState(false);
  const [stoppingAll, setStoppingAll] = useState(false);

  // Fetch logs
  const fetchLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await request<LogRow[]>('logs.list');
      setLogs(res || []);
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi tải nhật ký: ', 'Failed to load logs: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setLoadingLogs(false);
    }
  }, [onMessage, t]);

  useEffect(() => {
    if (activeTab === 'diagnostics') {
      void fetchLogs();
    }
  }, [activeTab, fetchLogs]);

  const isBackendActive =
    installation !== null &&
    (installation.state === 'downloading' ||
      installation.state === 'paused' ||
      installation.state === 'verifying' ||
      installation.state === 'extracting' ||
      installation.state === 'installing');

  const isTerminalInstallation =
    installation !== null &&
    (installation.state === 'completed' ||
      installation.state === 'cancelled' ||
      installation.state === 'error');

  const canPause = isBackendActive && installation?.state === 'downloading';
  const canResume = isBackendActive && installation?.state === 'paused';
  const canCancel =
    isBackendActive &&
    (installation?.state === 'downloading' ||
      installation?.state === 'paused' ||
      installation?.state === 'verifying' ||
      installation?.state === 'extracting');

  const installationPercent =
    installation?.state === 'completed'
      ? 100
      : installation?.total_bytes
        ? Math.min(100, Math.round((installation.downloaded_bytes / installation.total_bytes) * 100))
        : undefined;

  const installationLabels: Record<string, string> = {
    idle: '',
    downloading: t('Giai đoạn 1/4: Đang tải xuống', 'Stage 1/4: Downloading'),
    paused: t('Đã tạm dừng tải xuống', 'Download paused'),
    verifying: t('Giai đoạn 2/4: Đang kiểm tra SHA-256', 'Stage 2/4: Verifying SHA-256'),
    extracting: t('Giai đoạn 3/4: Đang giải nén', 'Stage 3/4: Extracting'),
    installing: t('Giai đoạn 4/4: Đang hoàn tất cài đặt', 'Stage 4/4: Finalizing installation'),
    completed: t('Cài đặt hoàn tất', 'Installation complete'),
    cancelled: t('Đã hủy cài đặt', 'Installation cancelled'),
    error: t('Lỗi cài đặt', 'Installation error'),
  };

  const handleControl = async (action: InstallationAction) => {
    const targetId = installation?.version_id || installingVersionId || selectedAvailableId;
    if (!targetId) return;
    setControlPending(action);
    try {
      const updated = await request<InstallationStatus>('versions.control', {
        id: targetId,
        action,
      });
      if (updated) {
        onSetInstallation?.(updated);
      }
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi thực hiện lệnh: ', 'Failed to execute command: ')}${action}: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setControlPending(null);
    }
  };

  const fetchAvailableForEngine = useCallback(
    async (targetEngine: EngineFilter, showToast: boolean) => {
      const reqId = ++availReqRef.current;
      setCheckingUpdates(true);
      try {
        const releases = await request<Version[]>('versions.available', { engine: targetEngine });
        if (reqId !== availReqRef.current) return;
        setHasCheckedUpdates(true);
        const list = releases || [];
        setAvailableVersions(list);
        setSelectedAvailableId((prev) =>
          prev && list.some((v) => (v.id || v.name) === prev) ? prev : null
        );
        if (showToast) {
          if (list.length === 0) {
            onMessage(
              t(
                'Không tìm thấy phiên bản mới hoặc kết nối mạng bị gián đoạn.',
                'No new versions found or network connection interrupted.'
              ),
              'info'
            );
          } else {
            onMessage(
              t(
                `Đã kiểm tra xong. Tìm thấy ${list.length} bản phát hành khả dụng từ GitHub.`,
                `Check completed. Found ${list.length} available releases on GitHub.`
              ),
              'info'
            );
          }
        }
      } catch (err: unknown) {
        if (reqId !== availReqRef.current) return;
        onMessage(
          `${t('Lỗi kiểm tra bản cập nhật: ', 'Failed to check for updates: ')}${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
      } finally {
        if (reqId === availReqRef.current) {
          setCheckingUpdates(false);
        }
      }
    },
    [onMessage, t]
  );

  const handleEngineTabSelect = (nextEngine: EngineFilter) => {
    if (nextEngine === engineFilter) return;
    setEngineFilter(nextEngine);
    setSelectedAvailableId((prev) => {
      if (!prev || nextEngine === 'all') return prev;
      const match = availableVersions.find((v) => (v.id || v.name) === prev);
      return match && (match.engine || 'camoucat') === nextEngine ? prev : null;
    });
    if (hasCheckedUpdates) {
      void fetchAvailableForEngine(nextEngine, false);
    }
  };

  // Handle checking updates from GitHub
  const handleCheckUpdates = async () => {
    await fetchAvailableForEngine(engineFilter, true);
  };

  // Handle installing a selected version
  const handleInstallVersion = async () => {
    const selectedRelease = availableVersions.find((v) => (v.id || v.name) === selectedAvailableId);
    if (!selectedRelease) {
      onMessage(
        t(
          'Vui lòng chọn một phiên bản từ bảng khả dụng để cài đặt.',
          'Please select a version from the available list to install.'
        ),
        'warning'
      );
      return;
    }
    if (!selectedRelease.sha256) {
      onMessage(
        t(
          'Bản phát hành này chưa có mã kiểm tra SHA-256 hợp lệ nên không thể cài đặt tự động.',
          'This release does not provide a valid SHA-256 checksum and cannot be installed automatically.'
        ),
        'warning'
      );
      return;
    }

    const relId = selectedRelease.id || selectedRelease.name;
    const relEngine: BrowserEngine = selectedRelease.engine || 'camoucat';
    setInstallingVersionId(relId);
    onSetInstallation?.({
      version_id: relId,
      name: selectedRelease.name || relId,
      engine: relEngine,
      state: 'downloading',
      downloaded_bytes: 0,
      total_bytes: typeof selectedRelease.size === 'number' ? selectedRelease.size : null,
      error: '',
    });

    try {
      onMessage(
        t(
          `Đang tải và cài đặt ${engineLabel(relEngine)} phiên bản ${formatVersionLabel(selectedRelease.name || relId)}... Quá trình có thể mất ít phút.`,
          `Downloading and installing ${engineLabel(relEngine)} version ${formatVersionLabel(selectedRelease.name || relId)}... This may take a few minutes.`
        ),
        'info'
      );
      const installed = await request<Version | null>('versions.install', { id: relId });
      if (installed) {
        onSetInstallation?.((prev) =>
          prev && prev.version_id === relId
            ? { ...prev, state: 'completed' }
            : {
                version_id: relId,
                name: installed.name || relId,
                engine: installed.engine || relEngine,
                state: 'completed',
                downloaded_bytes: prev?.downloaded_bytes || 0,
                total_bytes: prev?.total_bytes ?? null,
                error: '',
              }
        );
        await onRefresh();
        onMessage(
          t(
            `Đã cài đặt thành công ${engineLabel(installed.engine || relEngine)} phiên bản: ${formatVersionLabel(installed.name || installed.id) || installed.id}`,
            `Successfully installed ${engineLabel(installed.engine || relEngine)} version: ${formatVersionLabel(installed.name || installed.id) || installed.id}`
          ),
          'info'
        );
      } else {
        onSetInstallation?.((prev) =>
          prev && prev.version_id === relId ? { ...prev, state: 'cancelled' } : prev
        );
        onMessage(
          t(
            `Quá trình cài đặt phiên bản ${formatVersionLabel(selectedRelease.name || relId)} đã bị hủy.`,
            `Installation of version ${formatVersionLabel(selectedRelease.name || relId)} was cancelled.`
          ),
          'info'
        );
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      onSetInstallation?.((prev) =>
        prev && prev.version_id === relId ? { ...prev, state: 'error', error: errMsg } : prev
      );
      onMessage(`${t('Lỗi cài đặt phiên bản: ', 'Failed to install version: ')}${errMsg}`, 'error');
    } finally {
      setInstallingVersionId(null);
    }
  };

  // Handle fingerprint data update
  const handleUpdateFingerprintData = async () => {
    setUpdatingFingerprint(true);
    try {
      const meta = await request<{ updated_at: string; files: { count?: number }[] }>(
        'fingerprint_data.update'
      );
      await onRefresh();
      const total = (meta?.files || []).reduce((acc, f) => acc + (f.count || 0), 0);
      onMessage(
        t(
          `Đã cập nhật thành công ${total} bộ dữ liệu fingerprint mẫu từ kho chính thức.`,
          `Successfully updated ${total} fingerprint sample presets from official repository.`
        ),
        'info'
      );
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi cập nhật dữ liệu fingerprint: ', 'Failed to update fingerprint data: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setUpdatingFingerprint(false);
    }
  };

  const parseClampedInt = (raw: string, min: number, max: number, fallback: number): number => {
    const parsed = parseInt(raw.trim(), 10);
    if (Number.isNaN(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };

  // Handle saving runtime & proxy settings
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSettings) return;
    const clampedMaxRunning = parseClampedInt(maxRunningInput, 1, 64, 4);
    const clampedUpdateHours = parseClampedInt(updateCheckHoursInput, 1, 168, 24);
    setMaxRunningInput(String(clampedMaxRunning));
    setUpdateCheckHoursInput(String(clampedUpdateHours));

    const trimmedStartupUrl = defaultStartupUrl.trim();
    let validatedStartupUrl = '';
    if (trimmedStartupUrl) {
      const check = validateBrowserUrl(trimmedStartupUrl);
      if (!check.ok) {
        onMessage(
          check.reason === 'scheme'
            ? t(`Giao thức URL không được hỗ trợ: ${trimmedStartupUrl}`, `Unsupported URL scheme: ${trimmedStartupUrl}`)
            : t(`Trang khởi động mặc định không hợp lệ: ${trimmedStartupUrl}`, `Invalid default startup URL: ${trimmedStartupUrl}`),
          'warning'
        );
        return;
      }
      validatedStartupUrl = check.value;
    }

    setSavingSettings(true);
    try {
      await request('settings.save', {
        data: {
          max_running: clampedMaxRunning,
          default_engine: defaultEngine,
          auto_check_updates: autoCheckUpdates,
          update_check_hours: clampedUpdateHours,
          auto_download_updates: autoDownloadUpdates,
          auto_update_app: autoUpdateApp,
          default_proxy_id: defaultProxyId,
          auto_assign_proxy: autoAssignProxy,
          default_startup_url: validatedStartupUrl,
          default_search_engine: defaultSearchEngine.trim(),
        },
      });
      settingsDirtyRef.current = false;
      await onRefresh();
      onMessage(t('Đã lưu cấu hình chung thành công.', 'General settings saved successfully.'), 'info');
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi lưu cấu hình: ', 'Failed to save settings: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  // Handle exporting diagnostic logs
  const handleExportLogs = async () => {
    if (exportingLogs) return;
    setExportingLogs(true);
    try {
      const path = await savePath({
        defaultPath: 'camoumanager_logs.txt',
        filters: [
          { name: t('Nhật ký văn bản (*.txt)', 'Text Logs (*.txt)'), extensions: ['txt'] },
          { name: t('Tất cả tệp (*)', 'All Files (*)'), extensions: ['*'] },
        ],
      });
      if (!path) return;

      await request('logs.export', { path });
      onMessage(
        t(`Đã xuất file nhật ký thành công tại: ${formatDisplayPath(path)}`, `Logs exported successfully to: ${formatDisplayPath(path)}`),
        'info'
      );
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi xuất nhật ký: ', 'Failed to export logs: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setExportingLogs(false);
    }
  };

  // Handle emergency stop all profiles
  const handleEmergencyStopAll = async () => {
    if (stoppingAll) return;
    setStoppingAll(true);
    try {
      await request('profile.stop_all');
      setStopAllOpen(false);
      await onRefresh();
      onMessage(
        t('Đã gửi lệnh dừng khẩn cấp tới toàn bộ profile đang chạy.', 'Sent emergency stop command to all running profiles.'),
        'warning'
      );
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi dừng khẩn cấp: ', 'Failed to emergency stop: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setStoppingAll(false);
    }
  };

  // Filtered log rows
  const filteredLogs = useMemo(() => {
    const q = logFilter.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (l) =>
        l.message.toLowerCase().includes(q) ||
        (l.profile_id && l.profile_id.toLowerCase().includes(q)) ||
        l.level.toLowerCase().includes(q)
    );
  }, [logs, logFilter]);

  // Filtered installed & available versions by selected engine tab
  const filteredInstalledVersions = useMemo(() => {
    const list = snapshot.versions || [];
    if (engineFilter === 'all') return list;
    return list.filter((v) => (v.engine || 'camoucat') === engineFilter);
  }, [snapshot.versions, engineFilter]);

  const filteredAvailableVersions = useMemo(() => {
    if (engineFilter === 'all') return availableVersions;
    return availableVersions.filter((v) => (v.engine || 'camoucat') === engineFilter);
  }, [availableVersions, engineFilter]);

  const installedVersionIds = useMemo(() => {
    return new Set((snapshot.versions || []).map((v) => v.id));
  }, [snapshot.versions]);

  const selectedAvailableRelease = useMemo(() => {
    if (!selectedAvailableId) return null;
    return availableVersions.find((v) => (v.id || v.name) === selectedAvailableId) || null;
  }, [availableVersions, selectedAvailableId]);

  const selectedMissingSha = Boolean(selectedAvailableRelease && !selectedAvailableRelease.sha256);

  // Fingerprint presets summary
  const totalPresets = useMemo(() => {
    const files = snapshot.fingerprint_data?.files || [];
    return files.reduce((acc, f) => acc + (f.count || 0), 0);
  }, [snapshot.fingerprint_data]);

  const handleDeleteVersion = async () => {
    if (!deleteVersion || deletingVersion) return;
    setDeletingVersion(true);
    try {
      await request('versions.delete', { id: deleteVersion.id });
      const label = `${engineLabel(deleteVersion.engine)} ${formatVersionLabel(deleteVersion.name || deleteVersion.id) || deleteVersion.id}`;
      setDeleteVersion(null);
      await onRefresh();
      onMessage(t(`Đã xóa ${label}.`, `Deleted ${label}.`), 'info');
    } catch (err) {
      onMessage(
        `${t('Không thể xóa phiên bản: ', 'Could not delete version: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setDeletingVersion(false);
    }
  };

  // Installed versions columns
  const installedColumns: Column<Version>[] = useMemo(
    () => [
      {
        key: 'engine',
        header: t('Engine', 'Engine'),
        width: 110,
        render: (v) => {
          const eng = v.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
          return <span className={`cm-engine-badge cm-engine-badge--${eng}`}>{engineLabel(eng)}</span>;
        },
      },
      {
        key: 'version',
        header: t('Phiên bản', 'Version'),
        width: 160,
        render: (v) => {
          const label = formatVersionLabel(v.name || v.id) || v.id || v.name;
          return (
            <span className="cm-cell-truncate" style={{ fontWeight: 600 }} title={v.id || v.name}>
              {label}
            </span>
          );
        },
      },
      {
        key: 'path',
        header: t('Đường dẫn thực thi', 'Executable Path'),
        flex: 2,
        render: (v) => {
          const displayPath = formatDisplayPath(v.path);
          return (
            <span
              className="cm-cell-truncate"
              style={{ fontFamily: 'Consolas, monospace', fontSize: '12px' }}
              title={displayPath || undefined}
            >
              {displayPath || '-'}
            </span>
          );
        },
      },
      {
        key: 'installed_at',
        header: t('Ngày cài đặt', 'Installed Date'),
        width: 150,
        render: (v) => <span style={{ color: 'var(--text-secondary)' }}>{formatDate(v.installed_at)}</span>,
      },
      {
        key: 'actions',
        header: t('Thao tác', 'Actions'),
        width: 105,
        align: 'right',
        render: (v) => {
          const users = snapshot.profiles.filter((p) => p.browser_version === v.id);
          return (
            <Button
              variant="danger"
              size="sm"
              disabled={deletingVersion || isBackendActive || users.length > 0}
              title={
                users.length
                  ? t(
                      `Hãy đổi phiên bản của hồ sơ trước: ${users.map((p) => p.name).join(', ')}`,
                      `Change profile version first: ${users.map((p) => p.name).join(', ')}`
                    )
                  : t('Xóa phiên bản khỏi máy', 'Delete version from disk')
              }
              aria-label={t(`Xóa phiên bản ${v.id}`, `Delete version ${v.id}`)}
              onClick={() => setDeleteVersion(v)}
            >
              {t('Xóa', 'Delete')}
            </Button>
          );
        },
      },
    ],
    [snapshot.profiles, deletingVersion, isBackendActive, t]
  );

  // Available versions columns
  const availableColumns: Column<Version>[] = useMemo(
    () => [
      {
        key: 'select',
        header: t('Chọn', 'Select'),
        width: 60,
        align: 'center',
        render: (v, _index, selected) => {
          const verId = v.id || v.name;
          return (
            <input
              type="checkbox"
              className="cm-checkbox"
              checked={Boolean(selected)}
              onChange={() => setSelectedAvailableId((prev) => (prev === verId ? null : verId))}
              onClick={(e) => e.stopPropagation()}
              aria-label={t(`Chọn phiên bản ${verId}`, `Select version ${verId}`)}
            />
          );
        },
      },
      {
        key: 'engine',
        header: t('Engine', 'Engine'),
        width: 110,
        render: (v) => {
          const eng = v.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
          return <span className={`cm-engine-badge cm-engine-badge--${eng}`}>{engineLabel(eng)}</span>;
        },
      },
      {
        key: 'id',
        header: t('Phiên bản', 'Version'),
        flex: 2,
        render: (v) => {
          const verId = v.id || v.name;
          const verLabel = formatVersionLabel(v.tag || verId) || verId;
          const isInstalled = installedVersionIds.has(verId);
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'hidden' }}>
              <strong
                className="cm-cell-truncate"
                style={{ fontFamily: 'Consolas, monospace', fontSize: '13px' }}
                title={verId}
              >
                {verLabel}
              </strong>
              {isInstalled ? (
                <span className="cm-badge cm-badge-running">{t('Đã cài đặt', 'Installed')}</span>
              ) : null}
              {v.prerelease ? (
                <span
                  className="cm-pill-counter"
                  style={{ fontSize: 10, background: 'rgba(237, 118, 58, 0.2)', color: '#ed763a' }}
                >
                  {t('Thử nghiệm', 'Pre-release')}
                </span>
              ) : null}
              {!v.sha256 ? (
                <span
                  className="cm-pill-counter"
                  style={{ fontSize: 10, background: 'rgba(239, 68, 68, 0.16)', color: 'var(--danger)' }}
                  title={t('Thiếu mã kiểm tra SHA-256 trên GitHub Release', 'Missing SHA-256 checksum on GitHub Release')}
                >
                  {t('Thiếu SHA-256', 'No SHA-256')}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        key: 'name',
        header: t('Tên bản phát hành', 'Release Name'),
        flex: 1.5,
        render: (v) => (
          <span className="cm-cell-truncate" style={{ color: 'var(--text-secondary)', fontSize: '12px' }} title={v.name}>
            {v.name}
          </span>
        ),
      },
      {
        key: 'size',
        header: t('Kích thước', 'Size'),
        width: 100,
        align: 'right',
        render: (v) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.size ? formatBytes(v.size) : '-'}</span>,
      },
    ],
    [installedVersionIds, t]
  );

  // Logs table columns
  const logColumns: Column<LogRow>[] = useMemo(
    () => [
      {
        key: 'time',
        header: t('Thời gian', 'Time'),
        width: 150,
        render: (l) => <span style={{ color: 'var(--text-secondary)' }}>{formatDate(l.time)}</span>,
      },
      {
        key: 'level',
        header: t('Cấp độ', 'Level'),
        width: 90,
        render: (l) => {
          const lvl = l.level.toUpperCase();
          if (lvl === 'ERROR') {
            return <span style={{ color: 'var(--danger)', fontWeight: 700 }}>ERROR</span>;
          }
          if (lvl === 'WARNING' || lvl === 'WARN') {
            return <span style={{ color: 'var(--warning)', fontWeight: 700 }}>WARN</span>;
          }
          return <span style={{ color: 'var(--text-secondary)' }}>INFO</span>;
        },
      },
      {
        key: 'profile_id',
        header: t('ID Profile', 'Profile ID'),
        width: 100,
        render: (l) => (
          <span style={{ fontFamily: 'Consolas, monospace', fontSize: '11px' }}>
            {l.profile_id ? l.profile_id.slice(0, 8) : '-'}
          </span>
        ),
      },
      {
        key: 'message',
        header: t('Nội dung thông điệp', 'Message Content'),
        flex: 3,
        render: (l) => (
          <span
            className="cm-cell-truncate"
            style={{ fontFamily: 'Consolas, monospace', fontSize: '12px' }}
            title={l.message}
          >
            {l.message}
          </span>
        ),
      },
    ],
    [t]
  );

  const appUpdateError = snapshot.app_update?.error;
  const appUpdateState = snapshot.app_update?.state;
  const appUpdateBusy =
    updatingApp || appUpdateState === 'checking' || appUpdateState === 'downloading';

  const runAppUpdateCheck = async () => {
    setUpdatingApp(true);
    try {
      const res = await request<{ current_version: string; latest_version: string; state: string; error?: string }>(
        'app.update'
      );
      await onRefresh();
      if (res.state === 'ready') {
        onMessage(
          t(
            `Đã tải và cài đặt CamouManager ${res.latest_version}. Tắt và mở lại ứng dụng để hoàn tất cập nhật.`,
            `Downloaded and installed CamouManager ${res.latest_version}. Close and reopen the app to finish updating.`
          ),
          'info'
        );
      } else if (res.state === 'error' && res.error) {
        onMessage(`${t('Lỗi cập nhật ứng dụng: ', 'App update failed: ')}${res.error}`, 'error');
      } else {
        onMessage(
          t(
            `CamouManager đã ở phiên bản mới nhất (v${res.current_version}).`,
            `CamouManager is already up to date (v${res.current_version}).`
          ),
          'info'
        );
      }
    } catch (err) {
      onMessage(
        `${t('Lỗi cập nhật ứng dụng: ', 'App update failed: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setUpdatingApp(false);
    }
  };

  return (
    <div className="cm-page">
      {/* Top Bar */}
      <div className="cm-topbar">
        <div className="cm-topbar-left">
          <h1 className="cm-topbar-title">{t('Cài đặt hệ thống & Chẩn đoán', 'System Settings & Diagnostics')}</h1>
        </div>
      </div>

      {/* Language & App Update Card */}
      <div style={{ padding: '16px 20px 0 20px', backgroundColor: 'var(--bg-main)' }}>
        <div
          className="cm-card"
          style={{
            marginBottom: 0,
            padding: '12px 16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 16,
          }}
        >
          <Field
            label={t('Ngôn ngữ giao diện', 'Interface language')}
            hint={t('Lựa chọn ngôn ngữ được ghi nhớ trên thiết bị này.', 'Language preference is remembered on this device.')}
          >
            <select
              className="cm-select"
              style={{ minWidth: '180px' }}
              value={language}
              aria-label={t('Ngôn ngữ giao diện', 'Interface language')}
              onChange={(e) => {
                const val = e.target.value;
                if (val === 'vi' || val === 'en') {
                  setLanguage(val);
                }
              }}
            >
              <option value="vi">Tiếng Việt</option>
              <option value="en">English</option>
            </select>
          </Field>

          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12 }}>
              <strong>CamouManager v{snapshot.app_update?.current_version || pkg.version}</strong>
              {appUpdateState === 'ready' ? (
                <div style={{ color: 'var(--success)', marginTop: 2 }}>
                  {t(
                    `Đã cài đặt ${snapshot.app_update?.latest_version} — tắt và mở lại ứng dụng để cập nhật.`,
                    `Staged ${snapshot.app_update?.latest_version} — close and reopen app to apply.`
                  )}
                </div>
              ) : null}
              {appUpdateError ? (
                <div style={{ color: 'var(--danger)', marginTop: 2 }}>{appUpdateError}</div>
              ) : null}
            </div>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 13,
                cursor: appUpdateBusy ? 'not-allowed' : 'pointer',
                opacity: appUpdateBusy ? 0.65 : 1,
              }}
            >
              <input
                type="checkbox"
                className="cm-checkbox"
                checked={autoUpdateApp}
                disabled={appUpdateBusy}
                onChange={async (e) => {
                  const prevVal = autoUpdateApp;
                  const nextVal = e.target.checked;
                  setAutoUpdateApp(nextVal);
                  try {
                    await request('settings.save', { data: { auto_update_app: nextVal } });
                    await onRefresh();
                  } catch (err) {
                    setAutoUpdateApp(prevVal);
                    onMessage(
                      `${t('Lỗi lưu cấu hình: ', 'Failed to save settings: ')}${err instanceof Error ? err.message : String(err)}`,
                      'error'
                    );
                    return;
                  }
                  if (nextVal && appUpdateState !== 'ready') {
                    await runAppUpdateCheck();
                  }
                }}
              />
              {t('Tự động cập nhật ứng dụng (Auto update)', 'Automatically update application (Auto update)')}
            </label>
            <Button
              variant="primary"
              loading={appUpdateBusy}
              disabled={appUpdateBusy || appUpdateState === 'ready'}
              onClick={runAppUpdateCheck}
            >
              {appUpdateState === 'ready'
                ? t('Đã cài đặt (Chờ mở lại)', 'Installed (Restart to apply)')
                : t('Cập nhật ứng dụng', 'Update App')}
            </Button>
          </div>
        </div>
      </div>

      {/* Tabs Bar */}
      <div style={{ padding: '12px 20px 0 20px', borderBottom: '1px solid var(--border)', backgroundColor: 'var(--bg-main)' }}>
        <div className="cm-tabs" role="tablist" aria-label={t('Mục cài đặt', 'Settings tabs')} style={{ marginBottom: 0 }}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'versions'}
            className={`cm-tab ${activeTab === 'versions' ? 'cm-tab-active' : ''}`}
            onClick={() => setActiveTab('versions')}
          >
            {t('Phiên bản & Dữ liệu Fingerprint', 'Versions & Fingerprint Data')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'limits'}
            className={`cm-tab ${activeTab === 'limits' ? 'cm-tab-active' : ''}`}
            onClick={() => setActiveTab('limits')}
          >
            {t('Giới hạn & Mặc định', 'Limits & Defaults')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'diagnostics'}
            className={`cm-tab ${activeTab === 'diagnostics' ? 'cm-tab-active' : ''}`}
            onClick={() => setActiveTab('diagnostics')}
          >
            {t('Chẩn đoán & Nhật ký', 'Diagnostics & Logs')}
          </button>
        </div>
      </div>

      {/* Main Tab Content */}
      <div className="cm-content">
        {/* =================================================================== */}
        {/* TAB 1: VERSIONS & FINGERPRINT DATASETS */}
        {/* =================================================================== */}
        {activeTab === 'versions' && (
          <div className="cm-content-padded" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Engine Filter Tabs */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div
                className="cm-tabs"
                role="tablist"
                aria-label={t('Lọc phiên bản theo Engine', 'Filter versions by Engine')}
                style={{ marginBottom: 0 }}
              >
                {(['all', 'camoucat', 'camouwolf'] as const).map((eng) => (
                  <button
                    key={eng}
                    type="button"
                    role="tab"
                    aria-selected={engineFilter === eng}
                    className={`cm-tab ${engineFilter === eng ? 'cm-tab-active' : ''}`}
                    onClick={() => handleEngineTabSelect(eng)}
                  >
                    {eng === 'all' ? t('Tất cả Engine', 'All engines') : engineLabel(eng)}
                  </button>
                ))}
              </div>
              <span className="cm-muted-text">
                {t(
                  `Đang hiển thị ${filteredInstalledVersions.length} phiên bản đã cài đặt`,
                  `Showing ${filteredInstalledVersions.length} installed version${filteredInstalledVersions.length === 1 ? '' : 's'}`
                )}
              </span>
            </div>

            {/* Installed Versions */}
            <div className="cm-card">
              <h2 className="cm-card-title">
                {t('Phiên bản trình duyệt đã cài đặt trên máy', 'Installed Browser Versions')}
              </h2>
              {filteredInstalledVersions.length === 0 ? (
                <div style={{ color: 'var(--text-secondary)', padding: '12px 0' }}>
                  {t(
                    'Chưa có phiên bản trình duyệt phù hợp được cài đặt. Vui lòng tải phiên bản từ danh sách GitHub bên dưới.',
                    'No matching browser version installed. Please download a version from the GitHub releases below.'
                  )}
                </div>
              ) : (
                <div style={{ height: '180px' }}>
                  <VirtualTable<Version>
                    data={filteredInstalledVersions}
                    columns={installedColumns}
                    rowHeight={40}
                    rowKey="id"
                  />
                </div>
              )}
            </div>

            {/* Active / Ongoing Installation Card */}
            {installation && installation.state !== 'idle' && (
              <div className="cm-card" role="region" aria-label={t('Tiến trình cài đặt trình duyệt', 'Browser installation progress')}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span
                      className={`cm-engine-badge cm-engine-badge--${
                        installation.engine === 'camouwolf' ? 'camouwolf' : 'camoucat'
                      }`}
                    >
                      {engineLabel(installation.engine)}
                    </span>
                    <h2 className="cm-card-title" style={{ margin: 0 }}>
                      {t('Tiến trình cài đặt: ', 'Installation progress: ')}
                      {formatVersionLabel(installation.name || installation.version_id) || installation.version_id}
                    </h2>
                  </div>
                </div>
                <div role="status" style={{ marginBottom: '8px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600 }}>{installationLabels[installation.state] || installation.state}</span>
                  {installationPercent !== undefined &&
                  (installation.state === 'downloading' ||
                    installation.state === 'paused' ||
                    installation.state === 'completed') ? (
                    <span className="cm-muted-text">
                      · {installationPercent}% {t('tải xuống', 'downloaded')}
                    </span>
                  ) : null}
                </div>
                <progress
                  aria-label={t('Tiến độ tải trình duyệt', 'Browser download progress')}
                  max={100}
                  value={
                    installation.state === 'downloading' ||
                    installation.state === 'paused' ||
                    installation.state === 'completed' ||
                    installation.state === 'cancelled' ||
                    installation.state === 'error'
                      ? installationPercent
                      : undefined
                  }
                  style={{ width: '100%', height: '10px', accentColor: 'var(--accent)', marginBottom: '8px' }}
                />
                <div style={{ color: 'var(--text-secondary)', marginBottom: '12px' }}>
                  {formatBytes(installation.downloaded_bytes)}
                  {installation.total_bytes
                    ? ` / ${formatBytes(installation.total_bytes)}`
                    : ` · ${t('Dung lượng chưa xác định', 'Size unknown')}`}
                  {installation.error ? <div style={{ color: 'var(--danger)', marginTop: 4 }}>{installation.error}</div> : null}
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!canPause || controlPending !== null}
                    loading={controlPending === 'pause'}
                    onClick={() => handleControl('pause')}
                    aria-label={t('Tạm dừng tải', 'Pause download')}
                  >
                    {t('Tạm dừng', 'Pause')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!canResume || controlPending !== null}
                    loading={controlPending === 'resume'}
                    onClick={() => handleControl('resume')}
                    aria-label={t('Tiếp tục tải', 'Resume download')}
                  >
                    {t('Tiếp tục', 'Resume')}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={!canCancel || controlPending !== null}
                    loading={controlPending === 'cancel'}
                    onClick={() => handleControl('cancel')}
                    aria-label={t('Hủy tải', 'Cancel download')}
                  >
                    {t('Hủy', 'Cancel')}
                  </Button>
                  {isTerminalInstallation && onClearInstallation ? (
                    <Button variant="secondary" size="sm" onClick={onClearInstallation}>
                      {t('Đóng', 'Dismiss')}
                    </Button>
                  ) : null}
                </div>
              </div>
            )}

            {/* Available Releases on GitHub */}
            <div className="cm-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                <h2 className="cm-card-title" style={{ margin: 0 }}>
                  {t('Các bản phát hành khả dụng từ GitHub (Chính thức)', 'Available Releases on GitHub (Official)')}
                </h2>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <Button
                    variant="secondary"
                    loading={checkingUpdates}
                    disabled={checkingUpdates}
                    onClick={handleCheckUpdates}
                  >
                    {checkingUpdates ? t('Đang kiểm tra...', 'Checking...') : t('Kiểm tra bản cập nhật', 'Check for updates')}
                  </Button>
                  <Button
                    variant="primary"
                    loading={installingVersionId !== null && !isBackendActive}
                    disabled={isBackendActive || installingVersionId !== null || !selectedAvailableId || selectedMissingSha}
                    title={
                      selectedMissingSha
                        ? t('Bản phát hành này thiếu SHA-256 hợp lệ.', 'This release is missing a valid SHA-256 checksum.')
                        : undefined
                    }
                    onClick={handleInstallVersion}
                  >
                    {isBackendActive || installingVersionId !== null
                      ? t('Đang tải & cài đặt...', 'Downloading & installing...')
                      : t('Tải & Cài đặt phiên bản', 'Download & Install version')}
                  </Button>
                </div>
              </div>

              {filteredAvailableVersions.length === 0 ? (
                <div style={{ color: 'var(--text-secondary)', padding: '16px 0', textAlign: 'center' }}>
                  {t(
                    'Bấm “Kiểm tra bản cập nhật” để kiểm tra các bản phát hành mới nhất từ GitHub.',
                    'Click “Check for updates” to inspect latest releases from GitHub.'
                  )}
                </div>
              ) : (
                <div style={{ height: '220px' }}>
                  <VirtualTable<Version>
                    data={filteredAvailableVersions}
                    columns={availableColumns}
                    rowHeight={40}
                    rowKey={(v) => v.id || v.name}
                    selectedKeys={selectedAvailableId ? new Set([selectedAvailableId]) : undefined}
                    onRowClick={(v) => {
                      const verId = v.id || v.name;
                      setSelectedAvailableId((prev) => (prev === verId ? null : verId));
                    }}
                  />
                </div>
              )}
            </div>

            {/* Fingerprint Presets Dataset Group */}
            <div className="cm-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                  <h2 className="cm-card-title" style={{ margin: '0 0 6px 0' }}>
                    {t('Dữ liệu Fingerprint mẫu Camoucat (Presets Dataset)', 'Camoucat Fingerprint Presets Dataset')}
                  </h2>
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                    {totalPresets > 0
                      ? t(
                          `Dữ liệu mẫu: ${totalPresets} bản ghi (Cập nhật lúc: ${formatDate(snapshot.fingerprint_data?.updated_at)})`,
                          `Sample presets: ${totalPresets} records (Updated: ${formatDate(snapshot.fingerprint_data?.updated_at)})`
                        )
                      : t('Chưa tải bộ dữ liệu fingerprint mẫu chính thức.', 'Official fingerprint presets dataset not downloaded yet.')}
                  </div>
                </div>

                <Button
                  variant="secondary"
                  loading={updatingFingerprint}
                  disabled={updatingFingerprint}
                  onClick={handleUpdateFingerprintData}
                >
                  {updatingFingerprint ? t('Đang cập nhật...', 'Updating...') : t('Cập nhật dữ liệu fingerprint', 'Update fingerprint data')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* =================================================================== */}
        {/* TAB 2: LIMITS & DEFAULTS */}
        {/* =================================================================== */}
        {activeTab === 'limits' && (
          <div className="cm-content-padded" style={{ maxWidth: '680px' }}>
            <form onSubmit={handleSaveSettings}>
              {/* Group: Giới hạn tài nguyên */}
              <div className="cm-card" style={{ marginBottom: '16px' }}>
                <h2 className="cm-card-title">{t('Giới hạn tài nguyên & Khởi chạy', 'Resource Limits & Startup')}</h2>

                <Field
                  label={t('Số profile tối đa chạy đồng thời', 'Maximum concurrent running profiles')}
                  hint={t('Giới hạn số lượng trình duyệt mở cùng lúc để tránh quá tải CPU và RAM (từ 1 đến 64).', 'Limit the number of browser instances open simultaneously to avoid CPU and RAM overload (1 to 64).')}
                >
                  <input
                    type="number"
                    min={1}
                    max={64}
                    className="cm-input"
                    style={{ width: '100px' }}
                    aria-label={t('Số hồ sơ tối đa chạy đồng thời', 'Maximum concurrent running profiles')}
                    value={maxRunningInput}
                    onChange={(e) => {
                      settingsDirtyRef.current = true;
                      setMaxRunningInput(e.target.value);
                    }}
                    onBlur={() =>
                      setMaxRunningInput(String(parseClampedInt(maxRunningInput, 1, 64, 4)))
                    }
                  />
                </Field>

                <div style={{ marginTop: '12px' }}>
                  <Field
                    label={t('Engine trình duyệt mặc định', 'Default Browser Engine')}
                    hint={
                      defaultEngine === 'camouwolf'
                        ? t(
                            'Engine mặc định được chọn sẵn khi tạo hồ sơ mới. Lưu ý: Camouwolf trên Windows hiện chỉ hỗ trợ hồ sơ Windows.',
                            'Default engine selected when creating new profiles. Note: Camouwolf on Windows currently supports Windows profiles only.'
                          )
                        : t(
                            'Engine mặc định được chọn sẵn khi tạo hồ sơ trình duyệt mới.',
                            'Default engine selected when creating new browser profiles.'
                          )
                    }
                  >
                    <select
                      className="cm-select"
                      style={{ minWidth: '220px' }}
                      aria-label={t('Engine trình duyệt mặc định', 'Default Browser Engine')}
                      value={defaultEngine}
                      onChange={(e) => {
                        settingsDirtyRef.current = true;
                        setDefaultEngine(e.target.value as BrowserEngine);
                      }}
                    >
                      <option value="camoucat">Camoucat (Firefox)</option>
                      <option value="camouwolf">Camouwolf (Chromium)</option>
                    </select>
                  </Field>
                </div>

                <div style={{ marginTop: '14px' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      className="cm-checkbox"
                      checked={autoCheckUpdates}
                      onChange={(e) => {
                        settingsDirtyRef.current = true;
                        setAutoCheckUpdates(e.target.checked);
                      }}
                    />
                    {t('Tự động kiểm tra bản cập nhật trình duyệt định kỳ', 'Automatically check for browser updates periodically')}
                  </label>
                </div>
                <div style={{ marginTop: '12px' }}>
                  <Field
                    label={t('Chu kỳ kiểm tra cập nhật (giờ)', 'Update check interval (hours)')}
                    hint={t('Khoảng thời gian giữa các lần tự động kiểm tra bản phát hành mới (1 - 168 giờ).', 'Time interval between automatic checks for new releases (1 - 168 hours).')}
                  >
                    <input
                      type="number"
                      min={1}
                      max={168}
                      className="cm-input"
                      style={{ width: '100px' }}
                      aria-label={t('Chu kỳ kiểm tra cập nhật (giờ)', 'Update check interval (hours)')}
                      value={updateCheckHoursInput}
                      onChange={(e) => {
                        settingsDirtyRef.current = true;
                        setUpdateCheckHoursInput(e.target.value);
                      }}
                      onBlur={() =>
                        setUpdateCheckHoursInput(
                          String(parseClampedInt(updateCheckHoursInput, 1, 168, 24))
                        )
                      }
                    />
                  </Field>
                </div>

                <div style={{ marginTop: '12px' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      className="cm-checkbox"
                      checked={autoDownloadUpdates}
                      onChange={(e) => {
                        settingsDirtyRef.current = true;
                        setAutoDownloadUpdates(e.target.checked);
                      }}
                    />
                    {t('Tự động tải bản cập nhật khi phát hiện phiên bản mới', 'Automatically download updates when a new version is detected')}
                  </label>
                </div>
              </div>

              {/* Group: Cấu hình mặc định trình duyệt */}
              <div className="cm-card" style={{ marginBottom: '16px' }}>
                <h2 className="cm-card-title">{t('Khởi động & Tìm kiếm mặc định', 'Startup & Default Search Engine')}</h2>

                <Field
                  label={t('Trang khởi động mặc định', 'Default Startup URL')}
                  hint={t('Trang web mặc định mở khi tạo profile mới.', 'Default webpage opened when creating a new profile.')}
                >
                  <input
                    type="text"
                    className="cm-input"
                    aria-label={t('Trang khởi động mặc định', 'Default Startup URL')}
                    value={defaultStartupUrl}
                    onChange={(e) => {
                      settingsDirtyRef.current = true;
                      setDefaultStartupUrl(e.target.value);
                    }}
                    placeholder="https://duckduckgo.com"
                  />
                </Field>

                <div style={{ marginTop: '12px' }}>
                  <Field
                    label={t('Công cụ tìm kiếm mặc định', 'Default Search Engine')}
                    hint={t(
                      'Công cụ tìm kiếm mặc định được gán cho profile mới (áp dụng cho Camoucat).',
                      'Default search engine assigned to new profiles (applies to Camoucat).'
                    )}
                  >
                    <select
                      className="cm-select"
                      style={{ minWidth: '220px' }}
                      aria-label={t('Công cụ tìm kiếm mặc định', 'Default Search Engine')}
                      value={defaultSearchEngine}
                      onChange={(e) => {
                        settingsDirtyRef.current = true;
                        setDefaultSearchEngine(e.target.value);
                      }}
                    >
                      <option value="DuckDuckGo">DuckDuckGo</option>
                      <option value="Google">Google</option>
                      <option value="Bing">Bing</option>
                    </select>
                  </Field>
                </div>
              </div>

              {/* Group: Chính sách Proxy mặc định */}
              <div className="cm-card" style={{ marginBottom: '20px' }}>
                <h2 className="cm-card-title">{t('Chính sách Proxy mặc định', 'Default Proxy Policy')}</h2>

                <Field label={t('Proxy mặc định cho profile mới:', 'Default proxy for new profiles:')}>
                  <select
                    className="cm-select"
                    style={{ minWidth: '220px' }}
                    aria-label={t('Proxy mặc định cho profile mới', 'Default proxy for new profiles')}
                    value={defaultProxyId}
                    onChange={(e) => {
                      settingsDirtyRef.current = true;
                      setDefaultProxyId(e.target.value);
                    }}
                  >
                    <option value="">{t('Không (Trực tiếp)', 'None (Direct)')}</option>
                    {(snapshot.proxies || []).map((px) => (
                      <option key={px.id} value={px.id}>
                        {px.name || maskServerString(px.server) || px.id}
                        {px.enabled === false ? ` [${t('Đang tắt', 'Disabled')}]` : ''}
                      </option>
                    ))}
                  </select>
                </Field>

                <div style={{ marginTop: '12px' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      className="cm-checkbox"
                      checked={autoAssignProxy}
                      onChange={(e) => {
                        settingsDirtyRef.current = true;
                        setAutoAssignProxy(e.target.checked);
                      }}
                    />
                    {t('Tự động phân bổ proxy khả dụng trong kho cho profile mới', 'Automatically assign an available proxy from pool to new profiles')}
                  </label>
                </div>
              </div>

              <Button
                variant="primary"
                type="submit"
                loading={savingSettings}
                disabled={savingSettings}
              >
                {savingSettings ? t('Đang lưu...', 'Saving...') : t('Lưu cấu hình chung', 'Save General Settings')}
              </Button>
            </form>
          </div>
        )}

        {/* =================================================================== */}
        {/* TAB 3: DIAGNOSTICS & REDACTED LOGS */}
        {/* =================================================================== */}
        {activeTab === 'diagnostics' && (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            {/* Logs Action Bar */}
            <div className="cm-subbar">
              <div className="cm-subbar-left">
                <input
                  type="search"
                  className="cm-input"
                  style={{ width: '220px' }}
                  placeholder={t('Lọc nhật ký...', 'Filter logs...')}
                  aria-label={t('Lọc nhật ký', 'Filter logs')}
                  value={logFilter}
                  onChange={(e) => setLogFilter(e.target.value)}
                />
                <Button
                  variant="secondary"
                  loading={loadingLogs}
                  disabled={loadingLogs}
                  onClick={fetchLogs}
                >
                  {loadingLogs ? t('Đang tải...', 'Loading...') : t('Làm mới', 'Refresh')}
                </Button>
                <Button
                  variant="secondary"
                  loading={exportingLogs}
                  disabled={exportingLogs}
                  onClick={handleExportLogs}
                >
                  {exportingLogs ? t('Đang xuất...', 'Exporting...') : t('Xuất nhật ký (Đã che nhạy cảm)', 'Export Logs (Redacted)')}
                </Button>
              </div>

              <div className="cm-subbar-right">
                <Button
                  variant="danger"
                  onClick={() => setStopAllOpen(true)}
                >
                  {t('Dừng khẩn cấp toàn bộ profile', 'Emergency Stop All Profiles')}
                </Button>
              </div>
            </div>

            {/* Logs Table Area */}
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              {filteredLogs.length === 0 ? (
                <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  {loadingLogs ? t('Đang tải danh sách nhật ký...', 'Loading logs...') : t('Không có dòng nhật ký nào.', 'No logs recorded.')}
                </div>
              ) : (
                <VirtualTable<LogRow>
                  data={filteredLogs}
                  columns={logColumns}
                  rowHeight={36}
                  rowKey="id"
                />
              )}
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteVersion !== null}
        title={t('Xóa phiên bản trình duyệt', 'Delete Browser Version')}
        message={t(
          `Xóa ${engineLabel(deleteVersion?.engine)} ${formatVersionLabel(deleteVersion?.name || deleteVersion?.id) || deleteVersion?.id || ''} và toàn bộ file trình duyệt của phiên bản này? Hồ sơ, cookie và fingerprint không bị xóa.`,
          `Delete ${engineLabel(deleteVersion?.engine)} ${formatVersionLabel(deleteVersion?.name || deleteVersion?.id) || deleteVersion?.id || ''} and all its browser files? Profiles, cookies, and fingerprints will remain intact.`
        )}
        confirmText={t('Xóa phiên bản', 'Delete Version')}
        cancelText={t('Hủy bỏ', 'Cancel')}
        loading={deletingVersion}
        onConfirm={handleDeleteVersion}
        onCancel={() => {
          if (!deletingVersion) setDeleteVersion(null);
        }}
      />

      {/* Emergency Stop All Confirmation Dialog */}
      <ConfirmDialog
        open={stopAllOpen}
        title={t('Dừng khẩn cấp toàn bộ profile', 'Emergency Stop All Profiles')}
        message={t(
          'Bạn có chắc chắn muốn dừng toàn bộ profile đang chạy? Tất cả các tiến trình trình duyệt sẽ nhận lệnh đóng ngay lập tức.',
          'Are you sure you want to stop all running profiles? All browser processes will receive a termination signal immediately.'
        )}
        confirmText={t('Dừng khẩn cấp', 'Emergency Stop')}
        cancelText={t('Hủy bỏ', 'Cancel')}
        variant="danger"
        loading={stoppingAll}
        onConfirm={handleEmergencyStopAll}
        onCancel={() => {
          if (!stoppingAll) setStopAllOpen(false);
        }}
      />
    </div>
  );
}
