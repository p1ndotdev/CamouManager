import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import type { PageProps, Backup, BackupState } from './types';
import { request, subscribeChanged } from './api';
import { BackupCreateModal, BackupInspectRestoreModal } from './BackupModals';
import {
  Button,
  ConfirmDialog,
  VirtualTable,
  Column,
  EmptyState,
  formatDate,
  formatBytes,
} from './components';
import { useI18n } from './i18n';
import { formatDisplayPath } from './utils';

const clampIntervalHours = (val: number): number => {
  if (Number.isNaN(val)) return 0;
  return Math.min(8760, Math.max(0, Math.trunc(val)));
};

const clampRetentionCount = (val: number): number => {
  if (Number.isNaN(val)) return 10;
  return Math.min(1000, Math.max(1, Math.trunc(val)));
};

export default function Backups({
  snapshot,
  onRefresh,
  onMessage,
  backupState: propBackupState,
}: PageProps & { backupState?: BackupState }) {
  const { t } = useI18n();
  const [backups, setBackups] = useState<Backup[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);

  // Modals state
  const [createOpen, setCreateOpen] = useState(false);
  const [inspectModal, setInspectModal] = useState<{
    open: boolean;
    mode: 'inspect' | 'restore';
    initialPath?: string;
  }>({ open: false, mode: 'inspect' });
  const [deleteBackupPath, setDeleteBackupPath] = useState<string | null>(null);
  const [deletingBackup, setDeletingBackup] = useState(false);

  // Scheduler settings state
  const [intervalHoursInput, setIntervalHoursInput] = useState<string>(() =>
    String(clampIntervalHours(snapshot.settings?.backup_interval_hours ?? 0))
  );
  const [retentionCountInput, setRetentionCountInput] = useState<string>(() =>
    String(clampRetentionCount(snapshot.settings?.backup_retention ?? 10))
  );
  const [sessionPassword, setSessionPassword] = useState('');
  const [savingSchedule, setSavingSchedule] = useState(false);
  const scheduleDirtyRef = useRef(false);

  // Sync settings when snapshot updates unless form is dirty
  useEffect(() => {
    if (scheduleDirtyRef.current || !snapshot.settings) return;
    if (snapshot.settings.backup_interval_hours !== undefined) {
      setIntervalHoursInput(String(clampIntervalHours(snapshot.settings.backup_interval_hours)));
    }
    if (snapshot.settings.backup_retention !== undefined) {
      setRetentionCountInput(String(clampRetentionCount(snapshot.settings.backup_retention)));
    }
  }, [snapshot.settings]);

  // Current backup state
  const currentBackupState: BackupState = propBackupState ?? snapshot.backup ?? {
    state: 'disabled',
    message: '',
    last_at: '',
  };

  // Fetch backups list
  const fetchBackups = useCallback(async () => {
    setLoadingBackups(true);
    try {
      const list = await request<Backup[]>('backup.list');
      setBackups(list || []);
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi tải danh sách sao lưu: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to load backup list: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setLoadingBackups(false);
    }
  }, [onMessage, t]);

  useEffect(() => {
    void fetchBackups();
  }, [fetchBackups]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    subscribeChanged((data) => {
      if (!disposed && data?.resource === 'backups') {
        void fetchBackups();
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [fetchBackups]);

  // Save schedule & session password
  const handleSaveSchedule = async () => {
    if (savingSchedule) return;
    const clampedInterval = clampIntervalHours(parseInt(intervalHoursInput.trim(), 10));
    const clampedRetention = clampRetentionCount(parseInt(retentionCountInput.trim(), 10));
    setIntervalHoursInput(String(clampedInterval));
    setRetentionCountInput(String(clampedRetention));

    if (
      clampedInterval > 0 &&
      !sessionPassword &&
      currentBackupState.state !== 'waiting' &&
      currentBackupState.state !== 'running'
    ) {
      onMessage(
        t(
          'Lưu ý: Bạn đang bật lịch sao lưu tự động nhưng chưa nhập mật khẩu phiên RAM. Tiến trình sao lưu định kỳ yêu cầu mật khẩu để tự động mã hóa an toàn.',
          'Note: You enabled scheduled backups without entering a RAM session password. Scheduled backups require a password for automatic encryption.'
        ),
        'warning'
      );
    }

    setSavingSchedule(true);
    try {
      await request('settings.save', {
        data: {
          backup_interval_hours: clampedInterval,
          backup_retention: clampedRetention,
        },
      });

      if (sessionPassword) {
        await request('backup.set_password', { password: sessionPassword });
      }

      scheduleDirtyRef.current = false;
      setSessionPassword('');
      await onRefresh();
      await fetchBackups();
      onMessage(
        t(
          'Đã lưu cấu hình lịch sao lưu và mật khẩu phiên RAM.',
          'Saved backup schedule and RAM session password.'
        ),
        'info'
      );
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi lưu cấu hình sao lưu: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to save backup settings: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setSavingSchedule(false);
    }
  };

  // Confirm delete backup
  const handleConfirmDelete = async () => {
    if (!deleteBackupPath || deletingBackup) return;
    setDeletingBackup(true);
    try {
      await request('backup.delete', { path: deleteBackupPath });
      setDeleteBackupPath(null);
      await fetchBackups();
      onMessage(t('Đã xóa bản sao lưu khỏi đĩa.', 'Deleted backup archive from disk.'), 'info');
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi xóa bản sao lưu: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to delete backup: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setDeletingBackup(false);
    }
  };

  // Render scheduler banner text based on currentBackupState.state
  const renderStateBanner = () => {
    const { state, message, last_at, progress } = currentBackupState;
    const lastStr = last_at ? formatDate(last_at) : t('Chưa có', 'None');

    if (state === 'disabled') {
      return (
        <div className="cm-banner cm-banner-info" style={{ marginBottom: '12px' }}>
          <strong>{t('[Đã tắt]', '[Disabled]')}</strong>{' '}
          {t(
            `Tự động sao lưu đang tắt (chu kỳ = 0 giờ). Lần sao lưu gần nhất: ${lastStr}.`,
            `Automatic backup is disabled (interval = 0 hours). Last backup: ${lastStr}.`
          )}
        </div>
      );
    }
    if (state === 'password_required') {
      return (
        <div className="cm-banner cm-banner-warning" style={{ marginBottom: '12px' }}>
          <strong>{t('[CẦN MẬT KHẨU PHIÊN]', '[SESSION PASSWORD REQUIRED]')}</strong>{' '}
          {t(
            `Lịch sao lưu tự động đang chờ bạn nhập mật khẩu phiên RAM để mã hóa AES-GCM an toàn. Hãy nhập mật khẩu ở ô bên dưới và bấm Lưu cấu hình. Lần sao lưu gần nhất: ${lastStr}.`,
            `Scheduled backup is waiting for a RAM session password for secure AES-GCM encryption. Enter a password below and click Save Settings. Last backup: ${lastStr}.`
          )}
        </div>
      );
    }
    if (state === 'waiting') {
      return (
        <div className="cm-banner cm-banner-info" style={{ marginBottom: '12px' }}>
          <strong>{t('[Đang chờ]', '[Waiting]')}</strong>{' '}
          {t(
            `Lịch tự động sao lưu đang hoạt động. Lần sao lưu gần nhất: ${lastStr}.`,
            `Automatic backup schedule is active. Last backup: ${lastStr}.`
          )}
        </div>
      );
    }
    if (state === 'running') {
      const pct =
        progress && progress.total > 0
          ? progress.percent ?? Math.round((progress.current / progress.total) * 100)
          : undefined;
      return (
        <div className="cm-banner cm-banner-info" style={{ marginBottom: '12px' }}>
          <strong>{t('[Đang chạy]', '[Running]')}</strong>{' '}
          {progress?.active && progress.total > 0
            ? progress.phase === 'encrypting'
              ? t('Đang mã hóa bản sao lưu (AES-GCM)...', 'Encrypting backup archive (AES-GCM)...')
              : t(
                  `Đang đóng gói profile ${progress.current}/${progress.total}${progress.profile_name ? `: ${progress.profile_name}` : ''} (${pct}%)`,
                  `Packing profile ${progress.current}/${progress.total}${progress.profile_name ? `: ${progress.profile_name}` : ''} (${pct}%)`
                )
            : t('Tiến trình sao lưu định kỳ đang thực hiện...', 'Scheduled backup is currently in progress...')}
        </div>
      );
    }
    if (state === 'error') {
      return (
        <div className="cm-banner cm-banner-danger" style={{ marginBottom: '12px' }}>
          <strong>{t('[LỖI]', '[ERROR]')}</strong>{' '}
          {message || t('Có lỗi xảy ra trong quá trình tự động sao lưu.', 'An error occurred during automatic backup.')}{' '}
          ({t(`Lần thành công gần nhất: ${lastStr}`, `Last successful backup: ${lastStr}`)}).
        </div>
      );
    }
    return null;
  };

  // Table columns
  const columns: Column<Backup>[] = useMemo(
    () => [
      {
        key: 'filename',
        header: t('Tên file sao lưu', 'Backup File'),
        flex: 2,
        render: (b) => {
          const displayPath = formatDisplayPath(b.path);
          return (
            <span
              className="cm-cell-truncate"
              style={{ fontWeight: 600, fontFamily: 'Consolas, monospace', fontSize: '12px' }}
              title={displayPath}
            >
              {b.filename || displayPath}
            </span>
          );
        },
      },
      {
        key: 'size',
        header: t('Dung lượng', 'Size'),
        width: 100,
        render: (b) => <span>{formatBytes(b.size)}</span>,
      },
      {
        key: 'created_at',
        header: t('Thời gian tạo', 'Created At'),
        width: 150,
        render: (b) => <span style={{ color: 'var(--text-secondary)' }}>{formatDate(b.created_at)}</span>,
      },
      {
        key: 'profiles_count',
        header: t('Số profile', 'Profiles'),
        width: 90,
        render: (b) => (
          <span>
            {b.profiles_count !== null
              ? t(`${b.profiles_count} profile`, `${b.profiles_count} profile${b.profiles_count === 1 ? '' : 's'}`)
              : '-'}
          </span>
        ),
      },
      {
        key: 'is_encrypted',
        header: t('Mã hóa', 'Encryption'),
        width: 130,
        render: (b) =>
          b.is_encrypted ? (
            <span style={{ color: 'var(--success)', fontWeight: 600 }}>{t('AES-GCM (Có)', 'AES-GCM (Yes)')}</span>
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>{t('Không mã hóa', 'Unencrypted')}</span>
          ),
      },
      {
        key: 'is_scheduled',
        header: t('Loại', 'Type'),
        width: 90,
        render: (b) => (
          <span style={{ color: 'var(--text-secondary)' }}>
            {b.is_scheduled ? t('Tự động', 'Scheduled') : t('Thủ công', 'Manual')}
          </span>
        ),
      },
      {
        key: 'actions',
        header: t('Thao tác', 'Actions'),
        width: 190,
        align: 'right',
        render: (b) => (
          <div style={{ display: 'inline-flex', gap: '4px' }}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setInspectModal({ open: true, mode: 'restore', initialPath: b.path })}
            >
              {t('Khôi phục', 'Restore')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setInspectModal({ open: true, mode: 'inspect', initialPath: b.path })}
            >
              {t('Xem', 'Inspect')}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={deletingBackup}
              onClick={() => setDeleteBackupPath(b.path)}
            >
              {t('Xóa', 'Delete')}
            </Button>
          </div>
        ),
      },
    ],
    [deletingBackup, t]
  );

  return (
    <div className="cm-page">
      {/* Top Bar */}
      <div className="cm-topbar">
        <div className="cm-topbar-left">
          <h1 className="cm-topbar-title">{t('Sao lưu & Khôi phục', 'Backup & Restore')}</h1>
          <span className="cm-pill-counter">
            {t(`${backups.length} bản sao lưu`, `${backups.length} backup${backups.length === 1 ? '' : 's'}`)}
          </span>
        </div>

        <div className="cm-topbar-actions">
          <Button
            variant="secondary"
            loading={loadingBackups}
            disabled={loadingBackups}
            onClick={fetchBackups}
          >
            {t('Làm mới', 'Refresh')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => setInspectModal({ open: true, mode: 'inspect' })}
          >
            {t('Kiểm tra file sao lưu', 'Inspect Backup File')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => setInspectModal({ open: true, mode: 'restore' })}
          >
            {t('Khôi phục từ file', 'Restore from File')}
          </Button>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            {t('+ Tạo bản sao lưu', '+ Create Backup')}
          </Button>
        </div>
      </div>

      {/* Scheduler Configuration Card */}
      <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', backgroundColor: 'var(--bg-card)' }}>
        {renderStateBanner()}

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <label style={{ fontSize: '12px', fontWeight: 600 }}>
              {t('Tự động sao lưu mỗi:', 'Auto-backup every:')}
            </label>
            <input
              type="number"
              min={0}
              max={8760}
              className="cm-input"
              style={{ width: '76px' }}
              aria-label={t('Tự động sao lưu mỗi (giờ)', 'Auto-backup interval (hours)')}
              value={intervalHoursInput}
              onChange={(e) => {
                scheduleDirtyRef.current = true;
                setIntervalHoursInput(e.target.value);
              }}
              onBlur={() =>
                setIntervalHoursInput(String(clampIntervalHours(parseInt(intervalHoursInput.trim(), 10))))
              }
            />
            <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
              {t('giờ (0 = tắt)', 'hours (0 = off)')}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <label style={{ fontSize: '12px', fontWeight: 600 }}>{t('Lưu giữ:', 'Retain:')}</label>
            <input
              type="number"
              min={1}
              max={1000}
              className="cm-input"
              style={{ width: '70px' }}
              aria-label={t('Số bản sao lưu lưu giữ', 'Backup retention count')}
              value={retentionCountInput}
              onChange={(e) => {
                scheduleDirtyRef.current = true;
                setRetentionCountInput(e.target.value);
              }}
              onBlur={() =>
                setRetentionCountInput(String(clampRetentionCount(parseInt(retentionCountInput.trim(), 10))))
              }
            />
            <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
              {t('bản gần nhất', 'latest backups')}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <label style={{ fontSize: '12px', fontWeight: 600 }}>
              {t('Mật khẩu phiên (RAM):', 'Session Password (RAM):')}
            </label>
            <input
              type="password"
              className="cm-input"
              style={{ width: '180px' }}
              aria-label={t('Mật khẩu phiên (RAM)', 'Session Password (RAM)')}
              placeholder={t('Bắt buộc để tự động mã hóa...', 'Required for auto-encryption...')}
              value={sessionPassword}
              onChange={(e) => setSessionPassword(e.target.value)}
            />
          </div>

          <Button
            variant="secondary"
            loading={savingSchedule}
            disabled={savingSchedule}
            onClick={handleSaveSchedule}
          >
            {t('Lưu cấu hình', 'Save Settings')}
          </Button>
          <Button
            variant="ghost"
            disabled={
              savingSchedule ||
              currentBackupState.state === 'password_required' ||
              currentBackupState.state === 'disabled'
            }
            onClick={async () => {
              if (savingSchedule) return;
              setSavingSchedule(true);
              try {
                await request('backup.set_password', { password: '' });
                setSessionPassword('');
                await onRefresh();
                onMessage(
                  t(
                    'Đã quên mật khẩu phiên. Lịch sao lưu mã hóa sẽ chờ mật khẩu mới.',
                    'Cleared session password. Encrypted backup schedule will wait for a new password.'
                  ),
                  'info'
                );
              } catch (error) {
                onMessage(String(error), 'error');
              } finally {
                setSavingSchedule(false);
              }
            }}
          >
            {t('Quên mật khẩu phiên', 'Forget Session Password')}
          </Button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="cm-content">
        {backups.length === 0 ? (
          <EmptyState
            title={t('Chưa có bản sao lưu nào', 'No backups yet')}
            description={t(
              'Tạo bản sao lưu để bảo vệ cookie, tiện ích mở rộng và cấu hình fingerprint của các profile.',
              'Create a backup to protect cookies, extensions, and fingerprint settings of your profiles.'
            )}
            actionLabel={t('+ Tạo bản sao lưu', '+ Create Backup')}
            onAction={() => setCreateOpen(true)}
            secondaryLabel={t('Khôi phục từ file', 'Restore from File')}
            onSecondaryAction={() => setInspectModal({ open: true, mode: 'restore' })}
          />
        ) : (
          <VirtualTable<Backup>
            data={backups}
            columns={columns}
            rowHeight={44}
            rowKey="path"
          />
        )}
      </div>

      {/* Create Backup Modal */}
      {createOpen ? (
        <BackupCreateModal
          profiles={snapshot.profiles || []}
          onClose={() => setCreateOpen(false)}
          onCreated={async () => {
            await fetchBackups();
            await onRefresh();
            setCreateOpen(false);
          }}
          onMessage={onMessage}
        />
      ) : null}

      {/* Inspect & Restore Modal */}
      {inspectModal.open ? (
        <BackupInspectRestoreModal
          mode={inspectModal.mode}
          initialPath={inspectModal.initialPath}
          onClose={() => setInspectModal({ open: false, mode: 'inspect' })}
          onRestored={async () => {
            await fetchBackups();
            await onRefresh();
            setInspectModal({ open: false, mode: 'inspect' });
          }}
          onMessage={onMessage}
        />
      ) : null}

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        open={deleteBackupPath !== null}
        title={t('Xác nhận xóa bản sao lưu', 'Confirm Backup Deletion')}
        message={t(
          `Bạn có chắc chắn muốn xóa vĩnh viễn file sao lưu này khỏi đĩa?\n\n${formatDisplayPath(deleteBackupPath || '')}`,
          `Are you sure you want to permanently delete this backup file from disk?\n\n${formatDisplayPath(deleteBackupPath || '')}`
        )}
        confirmText={t('Xóa file sao lưu', 'Delete Backup File')}
        cancelText={t('Hủy bỏ', 'Cancel')}
        variant="danger"
        loading={deletingBackup}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!deletingBackup) setDeleteBackupPath(null);
        }}
      />
    </div>
  );
}
