import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  BrowserEngine,
  ExtensionSyncInspection,
  ExtensionSyncProfileInfo,
  ExtensionSyncResult,
  PageProps,
  SharedExtension,
  Status,
} from './types';
import { openPath, request } from './api';
import {
  Button,
  Column,
  ConfirmDialog,
  EmptyState,
  Field,
  Modal,
  VirtualTable,
  formatBytes,
} from './components';
import { useI18n } from './i18n';
import { engineLabel } from './utils';

type EngineFilter = 'all' | BrowserEngine;

export interface ExtensionsProps extends PageProps {
  statuses?: Record<string, Status>;
}

export default function Extensions({ snapshot, statuses, onRefresh, onMessage }: ExtensionsProps) {
  const { t } = useI18n();
  const [engineFilter, setEngineFilter] = useState<EngineFilter>('all');
  const [search, setSearch] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addEngine, setAddEngine] = useState<BrowserEngine>(
    snapshot.settings?.default_engine || 'camoucat'
  );
  const [importing, setImporting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SharedExtension | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [syncTarget, setSyncTarget] = useState<SharedExtension | null>(null);

  const sharedList = snapshot.shared_extensions || [];

  const profileStatsByEngine = useMemo(() => {
    const counts: Record<BrowserEngine, number> = { camoucat: 0, camouwolf: 0 };
    const disabledByExt = new Map<string, number>();
    for (const p of snapshot.profiles || []) {
      const eng: BrowserEngine = p.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
      counts[eng] += 1;
      for (const extId of p.disabled_shared_extensions || []) {
        disabledByExt.set(extId, (disabledByExt.get(extId) || 0) + 1);
      }
    }
    return { counts, disabledByExt };
  }, [snapshot.profiles]);

  const filteredExtensions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sharedList.filter((ext) => {
      if (engineFilter !== 'all' && ext.engine !== engineFilter) return false;
      if (!q) return true;
      return (
        ext.name.toLowerCase().includes(q) ||
        ext.identity.toLowerCase().includes(q) ||
        (ext.gecko_id || '').toLowerCase().includes(q) ||
        (ext.version || '').toLowerCase().includes(q)
      );
    });
  }, [sharedList, engineFilter, search]);

  const openAddModal = useCallback(() => {
    setAddEngine(
      engineFilter !== 'all' ? engineFilter : snapshot.settings?.default_engine || 'camoucat'
    );
    setAddModalOpen(true);
  }, [engineFilter, snapshot.settings?.default_engine]);

  const handleImport = useCallback(
    async (directory: boolean) => {
      if (importing) return;
      let path: string | null = null;
      try {
        path = await openPath(
          directory
            ? { directory: true }
            : {
                directory: false,
                filters: [
                  {
                    name: t('Tệp tiện ích mở rộng', 'Extension Package'),
                    extensions: addEngine === 'camouwolf' ? ['zip', 'crx'] : ['xpi', 'zip'],
                  },
                ],
              }
        );
      } catch (err: unknown) {
        onMessage(
          `${t('Lỗi chọn tiện ích: ', 'Failed to select extension: ')}${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
        return;
      }
      if (!path) return;

      setImporting(true);
      try {
        const saved = await request<SharedExtension>('extensions.import', {
          engine: addEngine,
          path,
        });
        await onRefresh();
        setAddModalOpen(false);
        onMessage(
          t(
            `Đã thêm tiện ích dùng chung "${saved.name}" cho ${engineLabel(saved.engine)}.`,
            `Added shared extension "${saved.name}" for ${engineLabel(saved.engine)}.`
          ),
          'info'
        );
      } catch (err: unknown) {
        onMessage(
          `${t('Lỗi thêm tiện ích dùng chung: ', 'Failed to add shared extension: ')}${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
      } finally {
        setImporting(false);
      }
    },
    [addEngine, importing, onMessage, onRefresh, t]
  );

  const handleToggle = useCallback(
    async (ext: SharedExtension) => {
      if (togglingId === ext.id) return;
      setTogglingId(ext.id);
      try {
        await request<SharedExtension>('extensions.toggle', {
          id: ext.id,
          enabled: !ext.enabled,
        });
        await onRefresh();
      } catch (err: unknown) {
        onMessage(
          `${t('Lỗi thay đổi trạng thái tiện ích: ', 'Failed to toggle extension: ')}${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
      } finally {
        setTogglingId(null);
      }
    },
    [onMessage, onRefresh, t, togglingId]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await request<null>('extensions.delete', { id: deleteTarget.id });
      const removedName = deleteTarget.name;
      setDeleteTarget(null);
      await onRefresh();
      onMessage(
        t(
          `Đã xóa tiện ích dùng chung "${removedName}".`,
          `Removed shared extension "${removedName}".`
        ),
        'info'
      );
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi xóa tiện ích: ', 'Failed to remove extension: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, deleting, onMessage, onRefresh, t]);

  const columns = useMemo<Column<SharedExtension>[]>(
    () => [
      {
        key: 'name',
        header: t('Tiện ích mở rộng', 'Extension'),
        flex: 2.2,
        render: (ext) => (
          <div style={{ minWidth: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span className="cm-cell-truncate" style={{ fontWeight: 600 }} title={ext.name}>
                {ext.name}
              </span>
              {ext.version ? (
                <span className="cm-muted-text" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                  v{ext.version}
                </span>
              ) : null}
              {ext.missing ? (
                <span className="cm-badge cm-badge-error">
                  {t('Thiếu tệp', 'Missing files')}
                </span>
              ) : null}
            </div>
            <div
              className="cm-muted-text cm-cell-truncate"
              style={{ fontSize: 11 }}
              title={ext.gecko_id || ext.identity}
            >
              {ext.gecko_id || ext.identity}
            </div>
          </div>
        ),
      },
      {
        key: 'engine',
        header: 'Engine',
        width: 112,
        align: 'center',
        render: (ext) => (
          <span
            className={`cm-engine-badge ${
              ext.engine === 'camouwolf'
                ? 'cm-engine-badge--camouwolf'
                : 'cm-engine-badge--camoucat'
            }`}
          >
            {engineLabel(ext.engine)}
          </span>
        ),
      },
      {
        key: 'usage',
        header: t('Áp dụng', 'Applied'),
        width: 120,
        align: 'center',
        render: (ext) => {
          const total = profileStatsByEngine.counts[ext.engine] || 0;
          if (!ext.enabled) {
            return <span className="cm-muted-text">{t('Đang tắt', 'Disabled')}</span>;
          }
          const excluded = profileStatsByEngine.disabledByExt.get(ext.id) || 0;
          const active = Math.max(0, total - excluded);
          return (
            <span
              className="cm-muted-text"
              title={t(
                `${active}/${total} hồ sơ ${engineLabel(ext.engine)} sẽ tự nạp tiện ích này khi mở`,
                `${active}/${total} ${engineLabel(ext.engine)} profile(s) will auto-load this extension`
              )}
            >
              {active} / {total} {t('hồ sơ', 'profiles')}
            </span>
          );
        },
      },
      {
        key: 'status',
        header: t('Trạng thái', 'Status'),
        width: 110,
        align: 'center',
        render: (ext) => (
          <Button
            variant={ext.enabled ? 'secondary' : 'ghost'}
            size="sm"
            loading={togglingId === ext.id}
            onClick={() => void handleToggle(ext)}
          >
            {ext.enabled ? t('Đang bật', 'Enabled') : t('Đang tắt', 'Disabled')}
          </Button>
        ),
      },
      {
        key: 'actions',
        header: t('Thao tác', 'Actions'),
        width: 220,
        align: 'right',
        render: (ext) => {
          const canSync = !ext.missing && ext.sync_supported !== false;
          return (
            <div className="cm-row" style={{ gap: 6, justifyContent: 'flex-end' }}>
              <Button
                variant="primary"
                size="sm"
                disabled={!canSync}
                title={
                  !canSync
                    ? t(
                        'Tiện ích Firefox cần có gecko.id trong manifest.json để đồng bộ dữ liệu',
                        'Firefox extensions require gecko.id in manifest.json to sync data'
                      )
                    : t(
                        'Sao chép dữ liệu tiện ích từ 1 hồ sơ sang các hồ sơ khác cùng engine',
                        'Copy extension data from 1 profile to other profiles of the same engine'
                      )
                }
                onClick={() => setSyncTarget(ext)}
              >
                {t('Đồng bộ dữ liệu', 'Sync data')}
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => setDeleteTarget(ext)}
              >
                {t('Xóa', 'Delete')}
              </Button>
            </div>
          );
        },
      },
    ],
    [handleToggle, profileStatsByEngine, t, togglingId]
  );

  return (
    <div className="cm-page">
      <div className="cm-topbar">
        <div className="cm-topbar-left">
          <h1 className="cm-topbar-title">{t('Tiện ích dùng chung', 'Shared Extensions')}</h1>
          <span className="cm-pill-counter">
            {sharedList.length} {t('tiện ích', 'extensions')}
          </span>
        </div>
        <div className="cm-topbar-actions">
          <Button variant="primary" onClick={openAddModal}>
            {t('+ Thêm tiện ích dùng chung', '+ Add shared extension')}
          </Button>
        </div>
      </div>

      <div className="cm-subbar">
        <div className="cm-subbar-left">
          <Button
            size="sm"
            variant="secondary"
            active={engineFilter === 'all'}
            onClick={() => setEngineFilter('all')}
          >
            {t('Tất cả', 'All')} ({sharedList.length})
          </Button>
          <Button
            size="sm"
            variant="secondary"
            active={engineFilter === 'camoucat'}
            onClick={() => setEngineFilter('camoucat')}
          >
            Camoucat ({sharedList.filter((e) => e.engine === 'camoucat').length})
          </Button>
          <Button
            size="sm"
            variant="secondary"
            active={engineFilter === 'camouwolf'}
            onClick={() => setEngineFilter('camouwolf')}
          >
            Camouwolf ({sharedList.filter((e) => e.engine === 'camouwolf').length})
          </Button>
        </div>
        <div className="cm-subbar-right">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('Tìm theo tên, ID...', 'Search by name, ID...')}
            style={{ width: 220 }}
          />
        </div>
      </div>

      <div className="cm-content cm-content-padded">
        <div className="cm-banner cm-banner-info">
          {t(
            'Tiện ích dùng chung được tự động nạp vào tất cả hồ sơ cùng engine (Camoucat hoặc Camouwolf) khi mở trình duyệt. Để đẩy dữ liệu đăng nhập/cấu hình (ví dụ Bitwarden) sang các hồ sơ khác: mở 1 hồ sơ → đăng nhập tiện ích → đóng trình duyệt → bấm "Đồng bộ dữ liệu".',
            'Shared extensions are automatically loaded in all profiles of the matching engine (Camoucat or Camouwolf) on launch. To push extension data/login (e.g. Bitwarden) to other profiles: open 1 profile → configure/log in → close the browser → click "Sync data".'
          )}
        </div>

        <div style={{ flex: 1, minHeight: 260, display: 'flex', flexDirection: 'column' }}>
          <VirtualTable
            rows={filteredExtensions}
            rowKey="id"
            rowHeight={54}
            columns={columns}
            empty={
              <EmptyState
                title={
                  sharedList.length === 0
                    ? t('Chưa có tiện ích dùng chung nào', 'No shared extensions yet')
                    : t('Không tìm thấy tiện ích phù hợp', 'No matching extensions found')
                }
                description={
                  sharedList.length === 0
                    ? t(
                        'Cài 1 lần (ví dụ Bitwarden cho Camoucat hoặc Camouwolf) để mọi hồ sơ cùng engine đều có sẵn khi mở lên.',
                        'Install once (e.g. Bitwarden for Camoucat or Camouwolf) so every profile on that engine automatically has it on launch.'
                      )
                    : undefined
                }
                actionLabel={
                  sharedList.length === 0
                    ? t('+ Thêm tiện ích dùng chung', '+ Add shared extension')
                    : undefined
                }
                onAction={sharedList.length === 0 ? openAddModal : undefined}
              />
            }
          />
        </div>
      </div>

      {/* Add Shared Extension Modal */}
      <Modal
        open={addModalOpen}
        busy={importing}
        title={t('Thêm tiện ích dùng chung', 'Add Shared Extension')}
        onClose={() => {
          if (!importing) setAddModalOpen(false);
        }}
        width={540}
        footer={
          <Button
            variant="secondary"
            disabled={importing}
            onClick={() => setAddModalOpen(false)}
          >
            {t('Đóng', 'Close')}
          </Button>
        }
      >
        <Field
          label={t('Chọn engine áp dụng:', 'Target browser engine:')}
          htmlFor="shared-ext-engine"
          hint={
            addEngine === 'camouwolf'
              ? t(
                  'Camouwolf (Chromium) hỗ trợ tệp .zip, .crx hoặc thư mục tiện ích đã giải nén (chứa manifest.json). Nếu dùng bản từ Chrome Web Store, thư mục _metadata sẽ tự động được dọn sạch.',
                  'Camouwolf (Chromium) supports .zip, .crx packages or unpacked extension folders (containing manifest.json). Any Chrome Web Store _metadata folder is cleaned automatically.'
                )
              : t(
                  'Camoucat (Firefox) hỗ trợ tệp .xpi, .zip hoặc thư mục tiện ích đã giải nén (chứa manifest.json). Nên dùng bản Firefox chính thức có gecko.id để hỗ trợ đồng bộ dữ liệu.',
                  'Camoucat (Firefox) supports .xpi, .zip packages or unpacked extension folders (containing manifest.json). Official Firefox builds with gecko.id support data syncing.'
                )
          }
        >
          <select
            id="shared-ext-engine"
            value={addEngine}
            disabled={importing}
            onChange={(e) => setAddEngine(e.target.value as BrowserEngine)}
          >
            <option value="camoucat">Camoucat (Firefox)</option>
            <option value="camouwolf">Camouwolf (Chromium)</option>
          </select>
        </Field>

        <div className="cm-banner cm-banner-info" style={{ marginBottom: 14 }}>
          {t(
            'Nếu cài đè cùng một tiện ích đã có sẵn cho engine này (ví dụ nâng cấp phiên bản Bitwarden mới hơn), phiên bản cũ sẽ được cập nhật tại chỗ và vẫn giữ nguyên dữ liệu lưu trữ trong các hồ sơ.',
            'Re-importing the same extension for this engine (e.g. upgrading Bitwarden) updates it in place while preserving existing profile storage data.'
          )}
        </div>

        <div className="cm-row" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Button
            variant="primary"
            loading={importing}
            onClick={() => void handleImport(false)}
          >
            {addEngine === 'camouwolf'
              ? t('Chọn tệp tiện ích (.zip / .crx)', 'Select extension file (.zip / .crx)')
              : t('Chọn tệp tiện ích (.xpi / .zip)', 'Select extension file (.xpi / .zip)')}
          </Button>
          <Button
            variant="secondary"
            disabled={importing}
            onClick={() => void handleImport(true)}
          >
            {t('Chọn thư mục đã giải nén', 'Select unpacked folder')}
          </Button>
        </div>
      </Modal>

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t('Xóa tiện ích dùng chung', 'Remove Shared Extension')}
        message={
          deleteTarget
            ? t(
                `Bạn có chắc muốn xóa tiện ích dùng chung "${deleteTarget.name}" (${engineLabel(deleteTarget.engine)})? Các hồ sơ sẽ không tự nạp tiện ích này ở lần mở tiếp theo (dữ liệu đã lưu trong từng hồ sơ không bị xóa).`,
                `Are you sure you want to remove shared extension "${deleteTarget.name}" (${engineLabel(deleteTarget.engine)})? Profiles will no longer auto-load it on next launch (existing per-profile data is kept).`
              )
            : ''
        }
        confirmText={t('Xóa tiện ích', 'Remove extension')}
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      />

      {/* Sync Extension Data Modal */}
      {syncTarget ? (
        <SyncExtensionModal
          extension={syncTarget}
          statuses={statuses}
          onClose={() => setSyncTarget(null)}
          onSynced={onRefresh}
          onMessage={onMessage}
        />
      ) : null}
    </div>
  );
}

interface SyncExtensionModalProps {
  extension: SharedExtension;
  statuses?: Record<string, Status>;
  onClose: () => void;
  onSynced: () => Promise<void>;
  onMessage: (message: string, level?: 'info' | 'warning' | 'error') => void;
}

function SyncExtensionModal({
  extension,
  statuses,
  onClose,
  onSynced,
  onMessage,
}: SyncExtensionModalProps) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [inspection, setInspection] = useState<ExtensionSyncInspection | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState<string>('');
  const [targetIds, setTargetIds] = useState<Set<string>>(() => new Set());
  const [targetSearch, setTargetSearch] = useState('');

  const loadInspection = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await request<ExtensionSyncInspection>('extensions.inspect_sync', {
        id: extension.id,
      });
      setInspection(data);
      const list = data.profiles || [];
      setSourceId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        const bestClosedWithData = list.find((p) => p.has_data && !p.running);
        if (bestClosedWithData) return bestClosedWithData.id;
        const anyWithData = list.find((p) => p.has_data);
        if (anyWithData) return anyWithData.id;
        return list[0]?.id || '';
      });
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [extension.id]);

  useEffect(() => {
    void loadInspection();
  }, [loadInspection]);

  const profiles = useMemo<ExtensionSyncProfileInfo[]>(() => {
    const raw = inspection?.profiles || [];
    return raw.map((p) => {
      const liveState = statuses?.[p.id]?.state;
      const liveRunning =
        liveState === 'running' || liveState === 'starting' || liveState === 'stopping';
      return {
        ...p,
        running: liveState !== undefined ? liveRunning : p.running,
      };
    });
  }, [inspection, statuses]);

  const sortedSources = useMemo(() => {
    return [...profiles].sort((a, b) => {
      if (a.has_data !== b.has_data) return a.has_data ? -1 : 1;
      if (a.running !== b.running) return a.running ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }, [profiles]);

  const selectedSource = useMemo(
    () => profiles.find((p) => p.id === sourceId) || null,
    [profiles, sourceId]
  );

  // Drop sourceId or running profiles from selected targetIds automatically
  useEffect(() => {
    setTargetIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (id === sourceId) {
          changed = true;
          continue;
        }
        const info = profiles.find((p) => p.id === id);
        if (!info || info.running) {
          changed = true;
          continue;
        }
        next.add(id);
      }
      return changed ? next : prev;
    });
  }, [profiles, sourceId]);

  const candidateTargets = useMemo(() => {
    const q = targetSearch.trim().toLowerCase();
    return profiles.filter((p) => {
      if (p.id === sourceId) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.group.toLowerCase().includes(q);
    });
  }, [profiles, sourceId, targetSearch]);

  const selectableClosedTargets = useMemo(
    () => candidateTargets.filter((p) => !p.running),
    [candidateTargets]
  );

  const hasAnySourceWithData = useMemo(() => profiles.some((p) => p.has_data), [profiles]);

  const handleToggleTarget = (id: string) => {
    setTargetIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllClosed = () => {
    setTargetIds((prev) => {
      const next = new Set(prev);
      for (const p of selectableClosedTargets) {
        next.add(p.id);
      }
      return next;
    });
  };

  const handleClearTargets = () => {
    setTargetIds(new Set());
  };

  const canSync =
    !loading &&
    !syncing &&
    Boolean(inspection?.sync_supported) &&
    Boolean(selectedSource) &&
    Boolean(selectedSource?.has_data) &&
    !selectedSource?.running &&
    targetIds.size > 0;

  const handleConfirmSync = async () => {
    if (!canSync || !selectedSource) return;
    setSyncing(true);
    try {
      const res = await request<ExtensionSyncResult>('extensions.sync_data', {
        id: extension.id,
        source_profile_id: selectedSource.id,
        ids: Array.from(targetIds),
      });
      await onSynced();
      const okCount = res.succeeded?.length || 0;
      const errList = res.errors || [];
      if (errList.length === 0) {
        onMessage(
          t(
            `Đã đồng bộ dữ liệu "${res.extension_name}" sang ${okCount} hồ sơ thành công.`,
            `Synced "${res.extension_name}" data to ${okCount} profile(s) successfully.`
          ),
          'info'
        );
        onClose();
      } else if (okCount > 0) {
        onMessage(
          t(
            `Đồng bộ "${res.extension_name}": ${okCount} thành công, ${errList.length} lỗi (${errList[0].message}).`,
            `Synced "${res.extension_name}": ${okCount} succeeded, ${errList.length} failed (${errList[0].message}).`
          ),
          'warning'
        );
        onClose();
      } else {
        onMessage(
          t(
            `Đồng bộ thất bại: ${errList[0]?.message || 'Lỗi không xác định'}`,
            `Sync failed: ${errList[0]?.message || 'Unknown error'}`
          ),
          'error'
        );
      }
    } catch (err: unknown) {
      onMessage(
        `${t('Lỗi đồng bộ dữ liệu tiện ích: ', 'Failed to sync extension data: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setSyncing(false);
    }
  };

  return (
    <Modal
      open
      busy={syncing}
      title={`${t('Đồng bộ dữ liệu tiện ích: ', 'Sync Extension Data: ')}${extension.name}`}
      onClose={() => {
        if (!syncing) onClose();
      }}
      width={680}
      footer={
        <>
          <Button variant="secondary" disabled={syncing} onClick={onClose}>
            {t('Hủy bỏ', 'Cancel')}
          </Button>
          <Button
            variant="primary"
            loading={syncing}
            disabled={!canSync}
            onClick={() => void handleConfirmSync()}
          >
            {syncing
              ? t('Đang đồng bộ...', 'Syncing...')
              : t(
                  `Đồng bộ sang ${targetIds.size} hồ sơ`,
                  `Sync to ${targetIds.size} profile(s)`
                )}
          </Button>
        </>
      }
    >
      <div className="cm-row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <div className="cm-row" style={{ gap: 8 }}>
          <span
            className={`cm-engine-badge ${
              extension.engine === 'camouwolf'
                ? 'cm-engine-badge--camouwolf'
                : 'cm-engine-badge--camoucat'
            }`}
          >
            {engineLabel(extension.engine)}
          </span>
          <span className="cm-muted-text">
            {t(
              'Chỉ đồng bộ giữa các hồ sơ cùng engine và đang đóng.',
              'Only syncs between closed profiles using the same engine.'
            )}
          </span>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={loading || syncing}
          onClick={() => void loadInspection()}
        >
          {t('Làm mới', 'Refresh')}
        </Button>
      </div>

      {loading ? (
        <div className="cm-banner cm-banner-info" style={{ marginBottom: 12 }}>
          {t('Đang kiểm tra dữ liệu tiện ích trong các hồ sơ...', 'Inspecting extension data across profiles...')}
        </div>
      ) : loadError ? (
        <div className="cm-banner cm-banner-danger" style={{ marginBottom: 12 }}>
          {loadError}
        </div>
      ) : inspection && !inspection.sync_supported ? (
        <div className="cm-banner cm-banner-danger" style={{ marginBottom: 12 }}>
          {t(
            'Tiện ích Firefox này không khai báo gecko.id trong manifest.json nên không thể đồng bộ dữ liệu giữa các hồ sơ.',
            'This Firefox extension does not declare gecko.id in manifest.json and cannot sync data across profiles.'
          )}
        </div>
      ) : profiles.length < 2 ? (
        <div className="cm-banner cm-banner-warning" style={{ marginBottom: 12 }}>
          {t(
            `Cần ít nhất 2 hồ sơ ${engineLabel(extension.engine)} để đồng bộ dữ liệu (hiện có ${profiles.length}).`,
            `At least 2 ${engineLabel(extension.engine)} profiles are required to sync data (currently ${profiles.length}).`
          )}
        </div>
      ) : (
        <>
          {!hasAnySourceWithData ? (
            <div className="cm-banner cm-banner-warning" style={{ marginBottom: 12 }}>
              {t(
                'Chưa tìm thấy dữ liệu lưu trữ của tiện ích này ở bất kỳ hồ sơ nào. Hãy mở 1 hồ sơ, đăng nhập hoặc cấu hình tiện ích, sau đó đóng trình duyệt và bấm "Làm mới".',
                'No stored data for this extension was found in any profile yet. Launch 1 profile, log in or configure the extension, close the browser, and click "Refresh".'
              )}
            </div>
          ) : null}

          <Field
            label={t('Hồ sơ nguồn (lấy dữ liệu tiện ích từ hồ sơ này):', 'Source profile (copy extension data from):')}
            htmlFor="sync-ext-source"
          >
            <select
              id="sync-ext-source"
              value={sourceId}
              disabled={syncing}
              onChange={(e) => setSourceId(e.target.value)}
            >
              {sortedSources.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.group ? ` [${p.group}]` : ''}
                  {p.has_data
                    ? ` — ${t('Có dữ liệu', 'Has data')} (${formatBytes(p.data_bytes)})`
                    : ` — ${t('Chưa có dữ liệu', 'No data')}`}
                  {p.running ? ` [${t('Đang chạy', 'Running')}]` : ''}
                </option>
              ))}
            </select>
          </Field>

          {selectedSource?.running ? (
            <div className="cm-banner cm-banner-danger" style={{ marginBottom: 12 }}>
              {t(
                `Hồ sơ nguồn "${selectedSource.name}" đang chạy. Hãy đóng trình duyệt trước khi đồng bộ để tránh khóa dữ liệu.`,
                `Source profile "${selectedSource.name}" is currently running. Close the browser before syncing to avoid file locks.`
              )}
            </div>
          ) : selectedSource && !selectedSource.has_data ? (
            <div className="cm-banner cm-banner-warning" style={{ marginBottom: 12 }}>
              {t(
                `Hồ sơ "${selectedSource.name}" chưa có dữ liệu của tiện ích này. Hãy chọn một hồ sơ khác có nhãn "Có dữ liệu".`,
                `Profile "${selectedSource.name}" has no stored data for this extension yet. Choose another profile marked "Has data".`
              )}
            </div>
          ) : null}

          <Field
            label={t(
              `Hồ sơ đích (nhận bản sao dữ liệu tiện ích — đã chọn ${targetIds.size}):`,
              `Target profiles (receive extension data copy — ${targetIds.size} selected):`
            )}
          >
            <div className="cm-row" style={{ marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                style={{ flex: 1, minWidth: 160 }}
                value={targetSearch}
                onChange={(e) => setTargetSearch(e.target.value)}
                placeholder={t('Lọc hồ sơ đích theo tên hoặc nhóm...', 'Filter target profiles by name or group...')}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={syncing || selectableClosedTargets.length === 0}
                onClick={handleSelectAllClosed}
              >
                {t('Chọn tất cả đang đóng', 'Select all closed')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={syncing || targetIds.size === 0}
                onClick={handleClearTargets}
              >
                {t('Bỏ chọn', 'Clear')}
              </Button>
            </div>

            <div className="cm-list-box" style={{ maxHeight: 220 }}>
              {candidateTargets.length === 0 ? (
                <div className="cm-list-item cm-muted-text">
                  {t('Không có hồ sơ đích phù hợp.', 'No matching target profiles.')}
                </div>
              ) : (
                candidateTargets.map((p) => {
                  const checked = targetIds.has(p.id);
                  return (
                    <label
                      key={p.id}
                      className="cm-list-item"
                      style={{
                        cursor: p.running ? 'not-allowed' : 'pointer',
                        opacity: p.running ? 0.65 : 1,
                        gap: 8,
                      }}
                    >
                      <div className="cm-row" style={{ gap: 8, minWidth: 0, flex: 1 }}>
                        <input
                          type="checkbox"
                          className="cm-checkbox"
                          checked={checked}
                          disabled={p.running || syncing}
                          onChange={() => handleToggleTarget(p.id)}
                        />
                        <span className="cm-cell-truncate" style={{ fontWeight: 500 }} title={p.name}>
                          {p.name}
                        </span>
                        {p.group ? (
                          <span className="cm-muted-text" style={{ fontSize: 11 }}>
                            [{p.group}]
                          </span>
                        ) : null}
                      </div>
                      <div className="cm-row" style={{ gap: 6, flexShrink: 0 }}>
                        {p.running ? (
                          <span className="cm-badge cm-badge-starting">
                            {t('Đang chạy', 'Running')}
                          </span>
                        ) : null}
                        {p.has_data ? (
                          <span className="cm-badge cm-badge-stopped" title={formatBytes(p.data_bytes)}>
                            {t('Sẽ ghi đè', 'Will overwrite')}
                          </span>
                        ) : null}
                        {p.disabled_for_profile ? (
                          <span className="cm-badge cm-badge-error">
                            {t('Đang tắt ở hồ sơ này', 'Disabled on profile')}
                          </span>
                        ) : null}
                      </div>
                    </label>
                  );
                })
              )}
            </div>
          </Field>

          <div className="cm-banner cm-banner-info" style={{ marginTop: 10 }}>
            {t(
              'Lưu ý: Thao tác này chỉ sao chép dữ liệu lưu trữ của đúng tiện ích này (không đụng cookies, lịch sử web hay fingerprint). Với Bitwarden, hồ sơ đích sẽ có sẵn phiên đăng nhập ở trạng thái khóa — nên bật "Unlock with PIN" (hoặc nhập Master Password) để mở nhanh.',
              'Note: Only this extension’s storage is copied (web cookies, history, and fingerprints remain untouched). For Bitwarden, target profiles inherit the signed-in session in locked state — enable "Unlock with PIN" or enter your Master Password to unlock quickly.'
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
