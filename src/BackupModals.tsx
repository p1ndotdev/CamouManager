import React, { useEffect, useMemo, useRef, useState } from 'react';
import { openPath, request, savePath, subscribeStatus } from './api';
import {
  Button,
  ConfirmDialog,
  Field,
  Modal,
  formatBytes,
  formatDate,
} from './components';
import { useI18n } from './i18n';
import type { BackupInspection, BackupProgress, MessageLevel, Profile } from './types';
import { engineLabel, formatDisplayPath, formatVersionLabel, maskServerString } from './utils';

export interface BackupCreateModalProps {
  profiles: Profile[];
  initialSelectedIds?: string[];
  onClose: () => void;
  onCreated: () => Promise<void> | void;
  onMessage: (message: string, level?: MessageLevel) => void;
}

export function BackupCreateModal({
  profiles,
  initialSelectedIds,
  onClose,
  onCreated,
  onMessage,
}: BackupCreateModalProps) {
  const { t } = useI18n();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(initialSelectedIds ?? profiles.map((p) => p.id))
  );
  const [destination, setDestination] = useState('');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [confirmUnencrypted, setConfirmUnencrypted] = useState(false);
  const [progress, setProgress] = useState<BackupProgress | null>(null);

  useEffect(() => {
    if (!creating) {
      setProgress(null);
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;

    subscribeStatus((data) => {
      if (!disposed && data?.backup?.progress?.active) {
        setProgress(data.backup.progress);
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
  }, [creating]);

  const toggleProfile = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleBrowseDestination = async () => {
    if (creating) return;
    try {
      const selected = await savePath({
        defaultPath: 'camoumanager_backup.zip',
        filters: [
          {
            name: t('File sao lưu (*.zip, *.camoubak)', 'Backup Archives (*.zip, *.camoubak)'),
            extensions: ['zip', 'camoubak'],
          },
        ],
      });
      if (selected) {
        setDestination(selected);
      }
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi chọn đường dẫn: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to select destination: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    }
  };

  const executeCreate = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const outPath = await request<string>('backup.create', {
        ids: Array.from(selectedIds),
        destination: destination.trim() || undefined,
        password,
      });
      onMessage(
        t(
          `Đã tạo bản sao lưu thành công tại: ${formatDisplayPath(outPath)}`,
          `Created backup successfully at: ${formatDisplayPath(outPath)}`
        ),
        'info'
      );
      await onCreated();
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi tạo bản sao lưu: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to create backup: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setCreating(false);
    }
  };

  const handleSubmit = (e?: React.SyntheticEvent) => {
    e?.preventDefault();
    if (creating) return;
    if (selectedIds.size === 0) {
      onMessage(
        t('Vui lòng chọn ít nhất một profile để sao lưu.', 'Please select at least one profile to back up.'),
        'warning'
      );
      return;
    }

    if (!password) {
      setConfirmUnencrypted(true);
      return;
    }

    void executeCreate();
  };

  const progressPercent =
    progress && progress.total > 0
      ? progress.percent ?? Math.round((progress.current / progress.total) * 100)
      : undefined;

  return (
    <>
      <Modal
        open={true}
        busy={creating}
        title={t('Tạo bản sao lưu Profile', 'Create Profile Backup')}
        onClose={onClose}
        width={560}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', width: '100%' }}>
            <Button variant="secondary" disabled={creating} onClick={onClose}>
              {t('Hủy bỏ', 'Cancel')}
            </Button>
            <Button variant="primary" loading={creating} disabled={creating} onClick={handleSubmit}>
              {creating ? t('Đang tạo sao lưu...', 'Creating backup...') : t('Tạo bản sao lưu', 'Create Backup')}
            </Button>
          </div>
        }
      >
        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <label style={{ fontSize: '12px', fontWeight: 600 }}>
                {t(
                  `Chọn các profile cần sao lưu (${selectedIds.size} / ${profiles.length}):`,
                  `Select profiles to back up (${selectedIds.size} / ${profiles.length}):`
                )}
              </label>
              <div style={{ display: 'flex', gap: '6px' }}>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={creating}
                  onClick={() => setSelectedIds(new Set(profiles.map((p) => p.id)))}
                >
                  {t('Chọn tất cả', 'Select All')}
                </Button>
                <Button size="sm" variant="ghost" disabled={creating} onClick={() => setSelectedIds(new Set())}>
                  {t('Bỏ chọn', 'Deselect All')}
                </Button>
              </div>
            </div>

            <div className="cm-list-box" style={{ maxHeight: '180px' }}>
              {profiles.length === 0 ? (
                <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  {t('Chưa có profile nào trong hệ thống.', 'No profiles in the system.')}
                </div>
              ) : (
                profiles.map((p) => {
                  const checked = selectedIds.has(p.id);
                  const eng = p.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
                  return (
                    <label
                      key={p.id}
                      className="cm-list-item"
                      style={{ cursor: creating ? 'not-allowed' : 'pointer', userSelect: 'none' }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                        <input
                          type="checkbox"
                          className="cm-checkbox"
                          checked={checked}
                          disabled={creating}
                          onChange={() => toggleProfile(p.id)}
                        />
                        <span className="cm-cell-truncate" style={{ fontWeight: 600 }} title={p.name || p.id}>
                          {p.name || p.id}
                        </span>
                        <span className={`cm-engine-badge cm-engine-badge--${eng}`}>{engineLabel(eng)}</span>
                      </div>
                      <span
                        style={{
                          fontSize: '11px',
                          color: 'var(--text-secondary)',
                          fontFamily: 'Consolas, monospace',
                          flexShrink: 0,
                        }}
                      >
                        {p.id.slice(0, 8)}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <Field
            label={t('Thư mục / Tên file lưu trữ (Tùy chọn)', 'Destination Folder / File Name (Optional)')}
            hint={t(
              'Để trống sẽ tự động lưu vào thư mục backups mặc định của hệ thống.',
              'Leave blank to save automatically in the default system backups folder.'
            )}
          >
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                type="text"
                className="cm-input"
                style={{ flex: 1 }}
                placeholder={t('Mặc định...', 'Default...')}
                value={destination}
                disabled={creating}
                onChange={(e) => setDestination(e.target.value)}
              />
              <Button variant="secondary" disabled={creating} onClick={handleBrowseDestination}>
                {t('Chọn vị trí...', 'Browse...')}
              </Button>
            </div>
          </Field>

          <Field
            label={t(
              'Mật khẩu mã hóa (Tùy chọn - Mã hóa AES-GCM an toàn)',
              'Encryption Password (Optional - Secure AES-GCM Encryption)'
            )}
            hint={t(
              'Nhập mật khẩu để bảo vệ toàn bộ cookie và thông tin phiên duyệt khỏi lộ lọt.',
              'Enter a password to protect all cookies and session data from unauthorized access.'
            )}
          >
            <input
              type="password"
              className="cm-input"
              placeholder={t('Nhập mật khẩu mã hóa...', 'Enter encryption password...')}
              value={password}
              disabled={creating}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>

          {creating ? (
            <div className="cm-card" style={{ marginTop: 12, padding: '10px 12px' }}>
              <div style={{ fontSize: 12, marginBottom: 6, fontWeight: 600 }}>
                {progress?.phase === 'encrypting'
                  ? t('Đang mã hóa bản sao lưu (AES-GCM)...', 'Encrypting backup archive (AES-GCM)...')
                  : progress && progress.total > 0
                    ? t(
                        `Đang đóng gói profile ${progress.current}/${progress.total}${progress.profile_name ? `: ${progress.profile_name}` : ''} (${progressPercent}%)`,
                        `Packing profile ${progress.current}/${progress.total}${progress.profile_name ? `: ${progress.profile_name}` : ''} (${progressPercent}%)`
                      )
                    : t('Đang chuẩn bị dữ liệu sao lưu...', 'Preparing backup data...')}
              </div>
              <progress
                max={progress && progress.total > 0 ? 100 : undefined}
                value={progressPercent}
                style={{ width: '100%', height: 10, accentColor: 'var(--accent)' }}
              />
            </div>
          ) : null}

          <div className="cm-banner cm-banner-warning" style={{ marginTop: '12px' }}>
            {t(
              'Lưu ý bảo mật: Bản sao lưu chứa dữ liệu phiên duyệt web, cookie và thông tin proxy đã gán. Nếu đặt mật khẩu, file sẽ được mã hóa an toàn bằng AES-GCM. Nếu để trống mật khẩu, file sẽ được lưu ở dạng zip thông thường không mã hóa.',
              'Security notice: Backups contain browsing session data, cookies, and assigned proxy details. If a password is set, the archive is encrypted with AES-GCM. If left blank, it will be saved as an unencrypted standard zip file.'
            )}
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmUnencrypted}
        title={t('Cảnh báo sao lưu không mã hóa', 'Unencrypted Backup Warning')}
        variant="danger"
        loading={creating}
        confirmText={t('Xác nhận tạo không mã hóa', 'Create Unencrypted Backup')}
        cancelText={t('Quay lại đặt mật khẩu', 'Go Back & Set Password')}
        message={t(
          'CẢNH BÁO BẢO MẬT: Bạn chưa nhập mật khẩu cho bản sao lưu.\n\n' +
            'Toàn bộ cookie, phiên đăng nhập và proxy sẽ được lưu ở dạng zip thông thường không được bảo vệ.\n' +
            'Bất kỳ ai tiếp cận file này đều có thể trích xuất cookie và tài khoản của bạn.\n\n' +
            'Bạn có chắc chắn muốn tạo bản sao lưu KHÔNG MÃ HÓA?',
          'SECURITY WARNING: You have not set a password for this backup.\n\n' +
            'All cookies, login sessions, and proxy details will be stored in an unprotected standard zip archive.\n' +
            'Anyone with access to this file can extract your cookies and accounts.\n\n' +
            'Are you sure you want to create an UNENCRYPTED backup?'
        )}
        onConfirm={() => {
          setConfirmUnencrypted(false);
          void executeCreate();
        }}
        onCancel={() => {
          if (!creating) setConfirmUnencrypted(false);
        }}
      />
    </>
  );
}

export interface BackupInspectRestoreModalProps {
  mode: 'inspect' | 'restore';
  initialPath?: string;
  onClose: () => void;
  onRestored: () => Promise<void> | void;
  onMessage: (message: string, level?: MessageLevel) => void;
}

export function BackupInspectRestoreModal({
  mode,
  initialPath = '',
  onClose,
  onRestored,
  onMessage,
}: BackupInspectRestoreModalProps) {
  const { t } = useI18n();
  const [filePath, setFilePath] = useState(initialPath);
  const [password, setPassword] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [inspection, setInspection] = useState<BackupInspection | null>(null);
  const [confirmMissingVersions, setConfirmMissingVersions] = useState(false);
  const reqRef = useRef(0);

  useEffect(() => {
    return () => {
      reqRef.current += 1;
    };
  }, []);

  const proxyNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const px of inspection?.proxies || []) {
      map.set(px.id, px.name || maskServerString(px.server) || px.id);
    }
    return map;
  }, [inspection]);

  const handleInspect = async (overridePath?: string): Promise<BackupInspection | null> => {
    if (inspecting || restoring) return null;
    const p = (overridePath ?? filePath).trim();
    if (!p) {
      onMessage(
        t('Vui lòng chọn hoặc nhập đường dẫn file sao lưu.', 'Please select or enter a backup file path.'),
        'warning'
      );
      return null;
    }

    const reqId = ++reqRef.current;
    setInspecting(true);
    setConfirmMissingVersions(false);
    try {
      const res = await request<BackupInspection>('backup.inspect', {
        path: p,
        password,
      });
      if (reqId !== reqRef.current) return null;
      setInspection(res);
      onMessage(t('Đã kiểm tra file sao lưu thành công.', 'Inspected backup file successfully.'), 'info');
      return res;
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return null;
      setInspection(null);
      onMessage(
        t(
          `Lỗi kiểm tra file sao lưu: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to inspect backup file: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
      return null;
    } finally {
      if (reqId === reqRef.current) setInspecting(false);
    }
  };

  const handleBrowseFile = async () => {
    if (inspecting || restoring) return;
    try {
      const selected = await openPath({
        filters: [
          {
            name: t('File sao lưu (*.zip, *.camoubak)', 'Backup Archives (*.zip, *.camoubak)'),
            extensions: ['zip', 'camoubak'],
          },
          { name: t('Tất cả file (*)', 'All Files (*)'), extensions: ['*'] },
        ],
      });
      if (selected) {
        reqRef.current += 1;
        setFilePath(selected);
        setInspection(null);
        setConfirmMissingVersions(false);
        void handleInspect(selected);
      }
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi chọn file: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to select file: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    }
  };

  const executeRestore = async () => {
    if (inspecting || restoring) return;
    const p = filePath.trim();
    if (!p) {
      onMessage(
        t('Vui lòng chọn file sao lưu cần khôi phục.', 'Please select a backup file to restore.'),
        'warning'
      );
      return;
    }

    setRestoring(true);
    try {
      const restored = await request<Profile[]>('backup.restore', {
        path: p,
        password,
      });
      const names = restored.map((item) => item.name || item.id).join(', ');
      onMessage(
        t(
          `Đã khôi phục an toàn ${restored.length} profile với ID mới: ${names}`,
          `Safely restored ${restored.length} profile(s) with new IDs: ${names}`
        ),
        'info'
      );
      await onRestored();
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi khôi phục sao lưu: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to restore backup: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setRestoring(false);
    }
  };

  const handleRestoreClick = async () => {
    if (inspecting || restoring) return;
    const info = inspection ?? (await handleInspect());
    if (!info) return;
    if (info.missing_versions && info.missing_versions.length > 0) {
      setConfirmMissingVersions(true);
      return;
    }
    await executeRestore();
  };

  return (
    <>
      <Modal
        open={true}
        busy={inspecting || restoring}
        title={
          mode === 'restore'
            ? t('Khôi phục Profile từ Bản sao lưu', 'Restore Profiles from Backup')
            : t('Kiểm tra File Sao lưu', 'Inspect Backup File')
        }
        onClose={() => {
          if (!inspecting && !restoring) onClose();
        }}
        width={660}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
            <Button
              variant="secondary"
              loading={inspecting}
              disabled={inspecting || restoring}
              onClick={() => void handleInspect()}
            >
              {inspecting ? t('Đang kiểm tra...', 'Inspecting...') : t('Kiểm tra nội dung file', 'Inspect Archive Contents')}
            </Button>

            <div style={{ display: 'flex', gap: '8px' }}>
              <Button variant="secondary" disabled={inspecting || restoring} onClick={onClose}>
                {t('Đóng', 'Close')}
              </Button>
              {mode === 'restore' && (
                <Button
                  variant="primary"
                  loading={restoring}
                  disabled={restoring || inspecting}
                  onClick={handleRestoreClick}
                >
                  {restoring ? t('Đang khôi phục...', 'Restoring...') : t('Khôi phục tất cả Profile', 'Restore All Profiles')}
                </Button>
              )}
            </div>
          </div>
        }
      >
        <Field label={t('Đường dẫn file sao lưu (.zip / .camoubak):', 'Backup file path (.zip / .camoubak):')}>
          <div style={{ display: 'flex', gap: '6px' }}>
            <input
              type="text"
              className="cm-input"
              style={{ flex: 1, fontFamily: 'Consolas, monospace', fontSize: '12px' }}
              placeholder={t('Chọn hoặc nhập đường dẫn file...', 'Select or enter file path...')}
              value={filePath}
              disabled={inspecting || restoring}
              onChange={(e) => {
                reqRef.current += 1;
                setFilePath(e.target.value);
                setInspection(null);
                setConfirmMissingVersions(false);
              }}
            />
            <Button variant="secondary" disabled={inspecting || restoring} onClick={handleBrowseFile}>
              {t('Chọn file...', 'Browse...')}
            </Button>
          </div>
        </Field>

        <Field
          label={t('Mật khẩu giải mã (nếu file có đặt mật khẩu):', 'Decryption password (if encrypted):')}
          hint={t(
            'Nếu file không đặt mật khẩu mã hóa, bạn có thể để trống trường này.',
            'Leave blank if the backup file is not password-protected.'
          )}
        >
          <input
            type="password"
            className="cm-input"
            placeholder={t('Mật khẩu giải mã...', 'Decryption password...')}
            value={password}
            disabled={inspecting || restoring}
            onChange={(e) => {
              reqRef.current += 1;
              setPassword(e.target.value);
              setInspection(null);
              setConfirmMissingVersions(false);
            }}
          />
        </Field>

        {inspection ? (
          <div style={{ marginTop: '16px' }}>
            <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '8px' }}>
              {t('Thông tin chi tiết bản sao lưu:', 'Backup archive details:')}
            </div>

            {(inspection.warning ||
              inspection.has_proxy_credentials ||
              inspection.compatibility_warning ||
              (inspection.missing_versions && inspection.missing_versions.length > 0)) && (
              <div className="cm-banner cm-banner-danger" style={{ marginBottom: '12px' }}>
                {inspection.has_proxy_credentials ||
                (inspection.warning &&
                  inspection.warning.toLowerCase().includes('proxy authentication credentials')) ? (
                  <div>
                    •{' '}
                    {t(
                      'Bản sao lưu chứa thông tin xác thực proxy (mật khẩu/token). Hãy bảo mật tệp sao lưu này.',
                      'Archive contains saved proxy authentication credentials (passwords/tokens). Keep this backup secure.'
                    )}
                  </div>
                ) : inspection.warning ? (
                  <div>• {inspection.warning}</div>
                ) : null}
                {inspection.missing_versions && inspection.missing_versions.length > 0 ? (
                  <div>
                    •{' '}
                    {t(
                      `Phiên bản trình duyệt chưa cài đặt trên máy: ${inspection.missing_versions.join(', ')}. Khôi phục giữ nguyên phiên bản đã ghim; cần cài phiên bản tương ứng trước khi chạy hồ sơ.`,
                      `Browser versions not installed on this machine: ${inspection.missing_versions.join(', ')}. Restore preserves pinned versions; install the corresponding version before running the profile.`
                    )}
                  </div>
                ) : inspection.compatibility_warning ? (
                  <div>• {inspection.compatibility_warning}</div>
                ) : null}
              </div>
            )}

            {inspection.compatibility_notes ? (
              <div className="cm-banner cm-banner-info" style={{ marginBottom: '12px' }}>
                {inspection.compatibility_notes.toLowerCase().includes('portable across pcs')
                  ? t(
                      'Dữ liệu hồ sơ trình duyệt và tiện ích có thể chuyển giữa các máy tính. Máy đích cần cài phiên bản Camoucat hoặc Camouwolf tương ứng.',
                      'Browser profile databases and addons are portable across PCs. Target system requires matching Camoucat or Camouwolf executable.'
                    )
                  : inspection.compatibility_notes}
              </div>
            ) : null}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, 1fr)',
                gap: '8px',
                padding: '12px',
                backgroundColor: 'var(--hover)',
                borderRadius: '6px',
                fontSize: '12px',
                marginBottom: '12px',
              }}
            >
              <div>
                <strong>{t('Thời gian tạo:', 'Created at:')}</strong> {formatDate(inspection.created_at)}
              </div>
              <div>
                <strong>{t('Mã hóa:', 'Encryption:')}</strong>{' '}
                {inspection.is_encrypted ? (
                  <span style={{ color: 'var(--success)', fontWeight: 600 }}>{t('Có (AES-GCM)', 'Yes (AES-GCM)')}</span>
                ) : (
                  <span>{t('Không mã hóa', 'Unencrypted')}</span>
                )}
              </div>
              <div>
                <strong>{t('Số profile:', 'Profiles:')}</strong>{' '}
                {inspection.profiles_count ?? (inspection.profiles || []).length}
              </div>
              <div>
                <strong>{t('Dung lượng:', 'Total size:')}</strong> {formatBytes(inspection.total_size)}
                {typeof inspection.file_count === 'number'
                  ? ` (${t(`${inspection.file_count} tệp`, `${inspection.file_count} files`)})`
                  : ''}
              </div>
            </div>

            {inspection.profiles && inspection.profiles.length > 0 ? (
              <div style={{ marginBottom: '12px' }}>
                <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>
                  {t('Danh sách profile đóng gói trong file:', 'Profiles included in archive:')}
                </div>
                <div className="cm-list-box" style={{ maxHeight: '160px' }}>
                  {inspection.profiles.map((p, idx) => {
                    const eng = p.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
                    const verLabel = p.browser_version
                      ? formatVersionLabel(p.browser_version) || p.browser_version
                      : t('Mặc định', 'Default');
                    const proxyLabel = p.proxy_id
                      ? proxyNameById.get(p.proxy_id) || t('Có Proxy', 'Has Proxy')
                      : t('Trực tiếp', 'Direct');
                    return (
                      <div key={p.id || idx} className="cm-list-item" style={{ fontSize: '12px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                          <span className={`cm-engine-badge cm-engine-badge--${eng}`}>{engineLabel(eng)}</span>
                          <span className="cm-cell-truncate" style={{ fontWeight: 600 }} title={p.name || p.id}>
                            {p.name || p.id}
                          </span>
                          {p.group ? <span className="cm-pill-counter">{p.group}</span> : null}
                        </div>
                        <span
                          className="cm-cell-truncate"
                          style={{ color: 'var(--text-secondary)', maxWidth: '50%', flexShrink: 0 }}
                          title={`${verLabel} | ${proxyLabel}${p.os ? ` | ${p.os}` : ''}`}
                        >
                          {verLabel} | {proxyLabel}
                          {p.os ? ` | ${p.os}` : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {inspection.proxies && inspection.proxies.length > 0 ? (
              <div>
                <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>
                  {t('Proxy đi kèm trong bản sao lưu:', 'Proxies included in archive:')}
                </div>
                <div className="cm-list-box" style={{ maxHeight: '110px' }}>
                  {inspection.proxies.map((px) => (
                    <div key={px.id} className="cm-list-item" style={{ fontSize: '12px' }}>
                      <span className="cm-cell-truncate" style={{ fontWeight: 600 }} title={px.name || px.id}>
                        {px.name || px.id}
                      </span>
                      <span
                        className="cm-cell-truncate"
                        style={{ color: 'var(--text-secondary)', fontFamily: 'Consolas, monospace' }}
                        title={maskServerString(px.server)}
                      >
                        {maskServerString(px.server)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="cm-banner cm-banner-info" style={{ marginTop: '12px' }}>
            {t(
              'Chọn file sao lưu và nhấn "Kiểm tra nội dung file" để xem danh sách profile, proxy và cảnh báo tương thích.',
              'Select a backup file and click "Inspect Archive Contents" to preview included profiles, proxies, and compatibility notes.'
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmMissingVersions && Boolean(inspection?.missing_versions?.length)}
        title={t('Cảnh báo thiếu phiên bản trình duyệt', 'Missing Browser Versions Warning')}
        variant="primary"
        confirmText={t('Tiếp tục khôi phục', 'Continue Restore')}
        cancelText={t('Hủy bỏ', 'Cancel')}
        loading={restoring}
        message={t(
          `Bản sao lưu yêu cầu các phiên bản trình duyệt chưa có trên máy này:\n` +
            `${(inspection?.missing_versions || []).join(', ')}\n\n` +
            `Khôi phục giữ nguyên phiên bản đã ghim. Bạn cần cài phiên bản tương ứng trước khi chạy profile. Bạn có muốn tiếp tục khôi phục?`,
          `This backup requires browser versions not installed on this machine:\n` +
            `${(inspection?.missing_versions || []).join(', ')}\n\n` +
            `Restore preserves pinned versions. You must install the corresponding version before running the profile. Do you want to continue restoring?`
        )}
        onConfirm={() => {
          if (!inspection) return;
          setConfirmMissingVersions(false);
          void executeRestore();
        }}
        onCancel={() => {
          if (!restoring) setConfirmMissingVersions(false);
        }}
      />
    </>
  );
}
