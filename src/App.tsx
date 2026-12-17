import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  request,
  subscribeChanged,
  subscribeNotice,
  subscribeStatus,
} from './api';
import Backups from './Backups';
import { Button } from './components';
import Extensions from './Extensions';
import { useI18n } from './i18n';
import Profiles from './Profiles';
import Proxies from './Proxies';
import Settings from './Settings';
import type {
  AppSnapshot,
  AppUpdateStatus,
  BackupState,
  FingerprintData,
  InstallationStatus,
  MessageLevel,
  Profile,
  Proxy,
  Settings as AppSettings,
  SharedExtension,
  Status,
  StatusEvent,
  Version,
} from './types';

const appIcon = new URL('../src-tauri/icons/icon.svg', import.meta.url).href;

type Section = 'profiles' | 'proxies' | 'extensions' | 'backups' | 'settings';

interface NoticeItem {
  id: number;
  level: MessageLevel;
  message: string;
}

function isSameProfileData(a: Profile, b: Profile): boolean {
  if (
    a.id !== b.id ||
    a.updated_at !== b.updated_at ||
    a.name !== b.name ||
    (a.engine || 'camoucat') !== (b.engine || 'camoucat') ||
    a.group !== b.group ||
    a.note !== b.note ||
    a.os !== b.os ||
    a.browser_version !== b.browser_version ||
    a.search_engine !== b.search_engine ||
    a.proxy_id !== b.proxy_id ||
    a.proxy_name !== b.proxy_name ||
    a.location?.ip !== b.location?.ip ||
    a.location?.country !== b.location?.country ||
    a.location?.timezone !== b.location?.timezone ||
    a.location?.locale !== b.location?.locale ||
    a.location?.latitude !== b.location?.latitude ||
    a.location?.longitude !== b.location?.longitude ||
    Boolean(a.location?.locked) !== Boolean(b.location?.locked) ||
    Boolean(a.fingerprint_meta?.use_preset) !== Boolean(b.fingerprint_meta?.use_preset) ||
    a.fingerprint_meta?.screen !== b.fingerprint_meta?.screen ||
    a.fingerprint_meta?.generated_at !== b.fingerprint_meta?.generated_at ||
    a.fingerprint_meta?.regenerated_at !== b.fingerprint_meta?.regenerated_at ||
    a.fingerprint_meta?.duplicated_from !== b.fingerprint_meta?.duplicated_from
  ) {
    return false;
  }
  if ((a.tags?.length || 0) !== (b.tags?.length || 0)) return false;
  for (let i = 0; i < (a.tags?.length || 0); i++) {
    if (a.tags[i] !== b.tags[i]) return false;
  }
  if ((a.extensions?.length || 0) !== (b.extensions?.length || 0)) return false;
  for (let i = 0; i < (a.extensions?.length || 0); i++) {
    if (a.extensions[i] !== b.extensions[i]) return false;
  }
  if ((a.disabled_shared_extensions?.length || 0) !== (b.disabled_shared_extensions?.length || 0)) {
    return false;
  }
  for (let i = 0; i < (a.disabled_shared_extensions?.length || 0); i++) {
    if (a.disabled_shared_extensions![i] !== b.disabled_shared_extensions![i]) return false;
  }
  if ((a.startup_urls?.length || 0) !== (b.startup_urls?.length || 0)) return false;
  for (let i = 0; i < (a.startup_urls?.length || 0); i++) {
    if (a.startup_urls[i] !== b.startup_urls[i]) return false;
  }
  if ((a.bookmarks?.length || 0) !== (b.bookmarks?.length || 0)) return false;
  for (let i = 0; i < (a.bookmarks?.length || 0); i++) {
    if (a.bookmarks[i].title !== b.bookmarks[i].title || a.bookmarks[i].url !== b.bookmarks[i].url) {
      return false;
    }
  }
  return true;
}

function isSameProxyData(a: Proxy, b: Proxy): boolean {
  return (
    a.id === b.id &&
    a.updated_at === b.updated_at &&
    a.name === b.name &&
    a.server === b.server &&
    a.enabled === b.enabled &&
    a.username === b.username &&
    a.has_password === b.has_password &&
    a.has_credentials === b.has_credentials &&
    a.last_check?.checked_at === b.last_check?.checked_at &&
    a.last_check?.ok === b.last_check?.ok &&
    a.last_check?.ip === b.last_check?.ip &&
    a.last_check?.country === b.last_check?.country &&
    a.last_check?.latency_ms === b.last_check?.latency_ms &&
    a.last_check?.error === b.last_check?.error
  );
}

function isSameVersionData(a: Version, b: Version): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.engine === b.engine &&
    a.tag === b.tag &&
    a.path === b.path &&
    a.installed_at === b.installed_at &&
    a.status === b.status
  );
}

function isSameSharedExtensionData(a: SharedExtension, b: SharedExtension): boolean {
  return (
    a.id === b.id &&
    a.engine === b.engine &&
    a.name === b.name &&
    a.version === b.version &&
    a.identity === b.identity &&
    a.gecko_id === b.gecko_id &&
    a.folder === b.folder &&
    a.enabled === b.enabled &&
    Boolean(a.missing) === Boolean(b.missing) &&
    Boolean(a.sync_supported) === Boolean(b.sync_supported) &&
    a.updated_at === b.updated_at
  );
}

function isSameBackupState(a: BackupState, b: BackupState): boolean {
  return (
    a.state === b.state &&
    a.message === b.message &&
    a.last_at === b.last_at &&
    a.progress?.active === b.progress?.active &&
    a.progress?.current === b.progress?.current &&
    a.progress?.total === b.progress?.total &&
    a.progress?.percent === b.progress?.percent &&
    a.progress?.profile_name === b.progress?.profile_name &&
    a.progress?.phase === b.progress?.phase
  );
}

function isSameAppUpdate(a: AppUpdateStatus | null | undefined, b: AppUpdateStatus | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.current_version === b.current_version &&
    a.latest_version === b.latest_version &&
    a.state === b.state &&
    a.error === b.error
  );
}

function isSameInstallationStatus(
  a: InstallationStatus | null | undefined,
  b: InstallationStatus | null | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.version_id === b.version_id &&
    a.name === b.name &&
    a.engine === b.engine &&
    a.state === b.state &&
    a.downloaded_bytes === b.downloaded_bytes &&
    a.total_bytes === b.total_bytes &&
    a.error === b.error
  );
}

function isSameSettingsData(a: AppSettings, b: AppSettings): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function isSameFingerprintData(a: FingerprintData, b: FingerprintData): boolean {
  if (a === b) return true;
  if (a.updated_at !== b.updated_at || a.snapshot !== b.snapshot || a.source !== b.source) return false;
  const af = a.files || [];
  const bf = b.files || [];
  if (af.length !== bf.length) return false;
  for (let i = 0; i < af.length; i++) {
    if (af[i].name !== bf[i].name || af[i].count !== bf[i].count) return false;
  }
  return true;
}

export default function App() {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const [activeSection, setActiveSection] = useState<Section>('profiles');
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [runningCount, setRunningCount] = useState(0);
  const [backupState, setBackupState] = useState<BackupState>({
    state: 'disabled',
    message: '',
    last_at: '',
  });
  const [busyCount, setBusyCount] = useState(0);
  const [appUpdate, setAppUpdate] = useState<AppUpdateStatus | null>(null);
  const [installation, setInstallation] = useState<InstallationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeItem | null>(null);

  const statusesRef = useRef<Record<string, Status>>({});
  const dismissedInstallKeyRef = useRef<string | null>(null);
  const optimisticInstallUntilRef = useRef<number>(0);
  const statusSeqRef = useRef<number>(0);
  const noticeTimerRef = useRef<number | null>(null);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);

  const showMessage = useCallback((message: string, level: MessageLevel = 'info') => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice({ id: Date.now(), level, message });
    if (level !== 'error') {
      noticeTimerRef.current = window.setTimeout(() => {
        setNotice(null);
        noticeTimerRef.current = null;
      }, 6000);
    }
  }, []);

  const applyStatuses = useCallback((incoming: Record<string, Status>) => {
    const prev = statusesRef.current;
    const prevKeys = Object.keys(prev);
    const nextKeys = Object.keys(incoming);
    let changed = prevKeys.length !== nextKeys.length;
    const merged: Record<string, Status> = {};

    for (const id of nextKeys) {
      const nextSt = incoming[id];
      const oldSt = prev[id];
      if (
        oldSt &&
        oldSt.state === nextSt.state &&
        oldSt.pid === nextSt.pid &&
        oldSt.cpu_percent === nextSt.cpu_percent &&
        oldSt.memory_mb === nextSt.memory_mb &&
        oldSt.error === nextSt.error &&
        oldSt.egress_ip === nextSt.egress_ip
      ) {
        merged[id] = oldSt;
      } else {
        merged[id] = nextSt;
        changed = true;
      }
    }

    if (changed) {
      statusesRef.current = merged;
      setStatuses(merged);
    }
  }, []);

  const applyInstallation = useCallback((incoming?: InstallationStatus | null) => {
    if (!incoming) return;
    const key = `${incoming.version_id}:${incoming.state}`;
    const isTerminal =
      incoming.state === 'completed' ||
      incoming.state === 'cancelled' ||
      incoming.state === 'error';
    if (isTerminal && dismissedInstallKeyRef.current === key) {
      return;
    }
    if (!isTerminal && incoming.state !== 'idle') {
      dismissedInstallKeyRef.current = null;
      optimisticInstallUntilRef.current = 0;
    }
    setInstallation((prev) => {
      if (
        incoming.state === 'idle' &&
        prev &&
        (prev.state === 'completed' ||
          prev.state === 'cancelled' ||
          prev.state === 'error' ||
          (prev.state === 'downloading' && Date.now() < optimisticInstallUntilRef.current))
      ) {
        return prev;
      }
      return isSameInstallationStatus(prev, incoming) ? prev : incoming;
    });
  }, []);

  const handleSetInstallation = useCallback(
    (updater: React.SetStateAction<InstallationStatus | null>) => {
      dismissedInstallKeyRef.current = null;
      setInstallation((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (next && next.state === 'downloading' && next.downloaded_bytes === 0) {
          optimisticInstallUntilRef.current = Date.now() + 5000;
        } else if (!next || next.state !== 'downloading') {
          optimisticInstallUntilRef.current = 0;
        }
        return next;
      });
    },
    []
  );

  const handleClearInstallation = useCallback(() => {
    setInstallation((prev) => {
      if (prev) {
        dismissedInstallKeyRef.current = `${prev.version_id}:${prev.state}`;
      }
      return null;
    });
  }, []);

  const applyStatusEvent = useCallback(
    (evt: StatusEvent) => {
      statusSeqRef.current += 1;
      if (evt.statuses) {
        applyStatuses(evt.statuses);
      }
      if (typeof evt.running_count === 'number') {
        setRunningCount((prev) => (prev === evt.running_count ? prev : evt.running_count));
      }
      if (typeof evt.busy === 'number') {
        setBusyCount((prev) => (prev === evt.busy ? prev : evt.busy));
      }
      if (evt.backup) {
        setBackupState((prev) => (isSameBackupState(prev, evt.backup) ? prev : evt.backup));
      }
      if (evt.installation) {
        applyInstallation(evt.installation);
      }
      if (evt.app_update) {
        setAppUpdate((prev) =>
          isSameAppUpdate(prev, evt.app_update) ? prev : evt.app_update || null
        );
      }
    },
    [applyInstallation, applyStatuses]
  );

  const refreshSnapshot = useCallback(async (): Promise<void> => {
    if (refreshInFlightRef.current) {
      refreshQueuedRef.current = true;
      return refreshInFlightRef.current;
    }

    const run = (async () => {
      try {
        const seqBefore = statusSeqRef.current;
        const next = await request<AppSnapshot>('app.snapshot');
        setLoadError(null);

        // Only overwrite live runtime state from snapshot if no newer app:status event arrived while in flight.
        if (statusSeqRef.current === seqBefore) {
          const snapStatuses: Record<string, Status> = {};
          let running = 0;
          for (const p of next.profiles || []) {
            const st: Status = {
              state: p.state || 'stopped',
              pid: p.pid ?? null,
              cpu_percent: p.cpu_percent ?? 0,
              memory_mb: p.memory_mb ?? 0,
              error: p.error ?? '',
              egress_ip: p.location?.ip,
            };
            snapStatuses[p.id] = st;
            if (st.state === 'running' || st.state === 'starting' || st.state === 'stopping') {
              running += 1;
            }
          }
          applyStatuses(snapStatuses);
          setRunningCount((prev) => (prev === running ? prev : running));

          if (next.backup) {
            setBackupState((prev) => (isSameBackupState(prev, next.backup) ? prev : next.backup));
          }
          if (next.installation) {
            applyInstallation(next.installation);
          }
          if (next.app_update) {
            setAppUpdate((prev) =>
              isSameAppUpdate(prev, next.app_update) ? prev : next.app_update || null
            );
          }
        }

        // Reconcile snapshot reusing unchanged object references to prevent render churn
        setSnapshot((prev) => {
          if (!prev) return next;

          const prevProfileById = new Map<string, Profile>();
          for (const p of prev.profiles) prevProfileById.set(p.id, p);
          let profilesSame = prev.profiles.length === next.profiles.length;
          const mergedProfiles = next.profiles.map((np, i) => {
            const old = prevProfileById.get(np.id);
            if (old && isSameProfileData(old, np)) {
              if (prev.profiles[i] !== old) profilesSame = false;
              return old;
            }
            profilesSame = false;
            return np;
          });

          const prevProxyById = new Map<string, Proxy>();
          for (const px of prev.proxies) prevProxyById.set(px.id, px);
          let proxiesSame = prev.proxies.length === next.proxies.length;
          const mergedProxies = next.proxies.map((npx, i) => {
            const old = prevProxyById.get(npx.id);
            if (old && isSameProxyData(old, npx)) {
              if (prev.proxies[i] !== old) proxiesSame = false;
              return old;
            }
            proxiesSame = false;
            return npx;
          });

          const prevVerById = new Map<string, Version>();
          for (const v of prev.versions) prevVerById.set(v.id, v);
          let versionsSame = prev.versions.length === next.versions.length;
          const mergedVersions = next.versions.map((nv, i) => {
            const old = prevVerById.get(nv.id);
            if (old && isSameVersionData(old, nv)) {
              if (prev.versions[i] !== old) versionsSame = false;
              return old;
            }
            versionsSame = false;
            return nv;
          });

          const prevShared = prev.shared_extensions || [];
          const nextShared = next.shared_extensions || [];
          const prevSharedById = new Map<string, SharedExtension>();
          for (const ext of prevShared) prevSharedById.set(ext.id, ext);
          let sharedSame = prevShared.length === nextShared.length;
          const mergedShared = nextShared.map((nextExt, i) => {
            const old = prevSharedById.get(nextExt.id);
            if (old && isSameSharedExtensionData(old, nextExt)) {
              if (prevShared[i] !== old) sharedSame = false;
              return old;
            }
            sharedSame = false;
            return nextExt;
          });

          const settingsSame = isSameSettingsData(prev.settings, next.settings);
          const fpSame = isSameFingerprintData(prev.fingerprint_data, next.fingerprint_data);
          const backupSame = isSameBackupState(prev.backup, next.backup);
          const appUpdateSame = isSameAppUpdate(prev.app_update, next.app_update);
          const instSame = isSameInstallationStatus(prev.installation, next.installation);

          if (
            profilesSame &&
            proxiesSame &&
            versionsSame &&
            sharedSame &&
            settingsSame &&
            fpSame &&
            backupSame &&
            appUpdateSame &&
            instSame &&
            prev.root === next.root
          ) {
            return prev;
          }

          return {
            ...next,
            profiles: profilesSame ? prev.profiles : mergedProfiles,
            proxies: proxiesSame ? prev.proxies : mergedProxies,
            versions: versionsSame ? prev.versions : mergedVersions,
            shared_extensions: sharedSame ? prevShared : mergedShared,
            settings: settingsSame ? prev.settings : next.settings,
            fingerprint_data: fpSame ? prev.fingerprint_data : next.fingerprint_data,
            backup: backupSame ? prev.backup : next.backup,
            app_update: appUpdateSame ? prev.app_update : next.app_update,
            installation: instSame ? prev.installation : next.installation,
          };
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg);
        showMessage(`${tRef.current('Không thể tải dữ liệu: ', 'Failed to load data: ')}${msg}`, 'error');
      } finally {
        setLoading(false);
        refreshInFlightRef.current = null;
        if (refreshQueuedRef.current) {
          refreshQueuedRef.current = false;
          void refreshSnapshot();
        }
      }
    })();

    refreshInFlightRef.current = run;
    return run;
  }, [applyInstallation, applyStatuses, showMessage]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];

    const register = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlisteners.push(unlisten);
          }
        })
        .catch((error) => {
          if (!disposed) {
            showMessage(
              `${tRef.current('Không nhận được cập nhật từ backend: ', 'Could not receive updates from backend: ')}${String(error)}`,
              'error'
            );
          }
        });
    };

    register(
      subscribeStatus((data) => {
        if (!disposed) applyStatusEvent(data);
      })
    );

    register(
      subscribeChanged(() => {
        if (!disposed) {
          void refreshSnapshot();
        }
      })
    );

    register(
      subscribeNotice((data) => {
        if (!disposed && data?.message) {
          showMessage(data.message, data.level || 'info');
        }
      })
    );

    void refreshSnapshot();

    return () => {
      disposed = true;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      for (const unlisten of unlisteners) {
        try {
          unlisten();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [applyStatusEvent, refreshSnapshot, showMessage]);

  const effectiveSnapshot = useMemo<AppSnapshot | null>(() => {
    if (!snapshot) return null;
    const nextAppUpdate = appUpdate || snapshot.app_update;
    const nextInstallation =
      installation !== null
        ? installation
        : dismissedInstallKeyRef.current
          ? undefined
          : snapshot.installation;
    if (
      snapshot.backup === backupState &&
      snapshot.app_update === nextAppUpdate &&
      snapshot.installation === nextInstallation
    ) {
      return snapshot;
    }
    return {
      ...snapshot,
      backup: backupState,
      app_update: nextAppUpdate,
      installation: nextInstallation,
    };
  }, [snapshot, backupState, appUpdate, installation]);

  return (
    <div className="cm-app">
      <aside className="cm-sidebar" aria-label={t('Điều hướng chính', 'Main navigation')}>
        <div className="cm-sidebar-brand"><img src={appIcon} width="48" height="48" alt="CamouManager" /></div>
        <button
          type="button"
          className={`cm-nav-btn ${activeSection === 'profiles' ? 'cm-nav-btn-active' : ''}`}
          aria-current={activeSection === 'profiles' ? 'page' : undefined}
          onClick={() => setActiveSection('profiles')}
        >
          {t('Hồ sơ', 'Profiles')}
        </button>
        <button
          type="button"
          className={`cm-nav-btn ${activeSection === 'proxies' ? 'cm-nav-btn-active' : ''}`}
          aria-current={activeSection === 'proxies' ? 'page' : undefined}
          onClick={() => setActiveSection('proxies')}
        >
          {t('Proxy', 'Proxies')}
        </button>
        <button
          type="button"
          className={`cm-nav-btn ${activeSection === 'extensions' ? 'cm-nav-btn-active' : ''}`}
          aria-current={activeSection === 'extensions' ? 'page' : undefined}
          onClick={() => setActiveSection('extensions')}
        >
          {t('Tiện ích', 'Extensions')}
        </button>
        <button
          type="button"
          className={`cm-nav-btn ${activeSection === 'backups' ? 'cm-nav-btn-active' : ''}`}
          aria-current={activeSection === 'backups' ? 'page' : undefined}
          onClick={() => setActiveSection('backups')}
        >
          {t('Sao lưu', 'Backups')}
        </button>
        <button
          type="button"
          className={`cm-nav-btn ${activeSection === 'settings' ? 'cm-nav-btn-active' : ''}`}
          aria-current={activeSection === 'settings' ? 'page' : undefined}
          onClick={() => setActiveSection('settings')}
        >
          {t('Cài đặt', 'Settings')}
        </button>

        <div className="cm-sidebar-footer">
          <div>{t('Đang chạy: ', 'Running: ')}{runningCount}</div>
          {busyCount > 0 ? <div>{t('Tác vụ nền: ', 'Background tasks: ')}{busyCount}</div> : null}
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="cm-main">
        {notice ? (
          <div
            className={`cm-notice-bar cm-notice-${notice.level}`}
            role={notice.level === 'error' ? 'alert' : 'status'}
            aria-live="polite"
          >
            <span>{notice.message}</span>
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              {t('Đóng', 'Close')}
            </Button>
          </div>
        ) : null}

        {!effectiveSnapshot ? (
          <div className="cm-empty-state">
            <div className="cm-empty-card">
              <h2 className="cm-empty-title">
                {loading ? t('Đang khởi tạo CamouManager...', 'Initializing CamouManager...') : t('Không thể tải dữ liệu', 'Failed to load data')}
              </h2>
              <p className="cm-empty-desc">
                {loading
                  ? t('Đang kết nối với dịch vụ quản lý dữ liệu và trình duyệt...', 'Connecting to data management and browser services...')
                  : loadError || t('Đã xảy ra lỗi khi tải trạng thái ban đầu.', 'An error occurred while loading initial state.')}
              </p>
              {!loading ? (
                <div className="cm-empty-actions">
                  <Button variant="primary" onClick={() => refreshSnapshot()}>
                    {t('Tải lại dữ liệu', 'Reload data')}
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        ) : activeSection === 'profiles' ? (
          <Profiles
            snapshot={effectiveSnapshot}
            statuses={statuses}
            runningCount={runningCount}
            onRefresh={refreshSnapshot}
            onMessage={showMessage}
            onNavigate={setActiveSection}
          />
        ) : activeSection === 'proxies' ? (
          <Proxies
            snapshot={effectiveSnapshot}
            onRefresh={refreshSnapshot}
            onMessage={showMessage}
          />
        ) : activeSection === 'extensions' ? (
          <Extensions
            snapshot={effectiveSnapshot}
            statuses={statuses}
            onRefresh={refreshSnapshot}
            onMessage={showMessage}
          />
        ) : activeSection === 'backups' ? (
          <Backups
            snapshot={effectiveSnapshot}
            backupState={backupState}
            onRefresh={refreshSnapshot}
            onMessage={showMessage}
          />
        ) : (
          <Settings
            snapshot={effectiveSnapshot}
            installation={installation}
            onSetInstallation={handleSetInstallation}
            onClearInstallation={handleClearInstallation}
            onRefresh={refreshSnapshot}
            onMessage={showMessage}
          />
        )}
      </main>
    </div>
  );
}
