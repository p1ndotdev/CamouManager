import React, { useState, useMemo, useId, useCallback, useEffect } from 'react';
import type { PageProps, Proxy, ProxyCheck } from './types';
import { openPath, request } from './api';
import {
  Button,
  Modal,
  Field,
  ConfirmDialog,
  VirtualTable,
  Column,
  EmptyState,
} from './components';
import { useI18n } from './i18n';
import { maskServerString } from './utils';

export default function Proxies({ snapshot, onRefresh, onMessage }: PageProps) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [editProxy, setEditProxy] = useState<Proxy | null | undefined>(undefined);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteProxyId, setDeleteProxyId] = useState<string | null>(null);
  const [deletingSingle, setDeletingSingle] = useState(false);
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [updatingSetting, setUpdatingSetting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Keep selection in sync when proxies are deleted or replaced by a refresh.
  useEffect(() => {
    const valid = new Set((snapshot.proxies || []).map((px) => px.id));
    setSelectedIds((prev) => {
      let stale = false;
      for (const id of prev) {
        if (!valid.has(id)) {
          stale = true;
          break;
        }
      }
      return stale ? new Set([...prev].filter((id) => valid.has(id))) : prev;
    });
  }, [snapshot.proxies]);

  // Map of profile usage count per proxy id
  const usageMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of snapshot.profiles || []) {
      if (p.proxy_id) {
        map.set(p.proxy_id, (map.get(p.proxy_id) || 0) + 1);
      }
    }
    return map;
  }, [snapshot.profiles]);

  // Filtered proxies based on search text
  const filteredProxies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return snapshot.proxies || [];
    return (snapshot.proxies || []).filter(
      (px) =>
        px.name.toLowerCase().includes(q) ||
        px.server.toLowerCase().includes(q) ||
        (px.username && px.username.toLowerCase().includes(q))
    );
  }, [snapshot.proxies, search]);

  // Check all proxies sequentially
  const handleCheckAll = useCallback(async () => {
    if (checkingAll) return;
    setCheckingAll(true);
    try {
      const results = await request<{ id: string; result: ProxyCheck }[]>('proxy.check_all');
      await onRefresh();
      const passed = results.filter((r) => r.result?.ok).length;
      onMessage(
        t(
          `Đã kiểm tra ${results.length} proxy (${passed} thành công, ${results.length - passed} lỗi).`,
          `Checked ${results.length} proxies (${passed} passed, ${results.length - passed} failed).`
        ),
        'info'
      );
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi kiểm tra proxy: ${err instanceof Error ? err.message : String(err)}`,
          `Proxy check error: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setCheckingAll(false);
    }
  }, [checkingAll, onRefresh, onMessage, t]);

  // Check a single proxy
  const handleCheckSingle = useCallback(
    async (pxId: string) => {
      if (checkingId !== null) return;
      setCheckingId(pxId);
      try {
        const res = await request<ProxyCheck>('proxy.check', { id: pxId });
        await onRefresh();
        if (res.ok) {
          onMessage(
            t(
              `Proxy kết nối tốt: IP ${res.ip || '-'} (${res.latency_ms ? Math.round(res.latency_ms) : 0}ms)`,
              `Proxy connected: IP ${res.ip || '-'} (${res.latency_ms ? Math.round(res.latency_ms) : 0}ms)`
            ),
            'info'
          );
        } else {
          onMessage(
            t(
              `Proxy không kết nối được: ${res.error || 'Lỗi kết nối'}`,
              `Proxy connection failed: ${res.error || 'Connection error'}`
            ),
            'warning'
          );
        }
      } catch (err: unknown) {
        onMessage(
          t(
            `Lỗi kiểm tra proxy: ${err instanceof Error ? err.message : String(err)}`,
            `Proxy check error: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
      } finally {
        setCheckingId(null);
      }
    },
    [checkingId, onRefresh, onMessage, t]
  );

  // Toggle enabled/disabled state (backend merges existing record so credentials are not lost)
  const handleToggleEnabled = useCallback(
    async (px: Proxy) => {
      if (togglingId === px.id) return;
      setTogglingId(px.id);
      try {
        await request('proxy.save', {
          data: {
            id: px.id,
            enabled: !px.enabled,
          },
        });
        await onRefresh();
      } catch (err: unknown) {
        onMessage(
          t(
            `Lỗi thay đổi trạng thái proxy: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to update proxy status: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
      } finally {
        setTogglingId(null);
      }
    },
    [onRefresh, onMessage, t, togglingId]
  );

  // Delete proxy confirmation
  const handleConfirmDelete = useCallback(async () => {
    if (!deleteProxyId || deletingSingle) return;
    setDeletingSingle(true);
    try {
      await request('proxy.delete', { id: deleteProxyId });
      setDeleteProxyId(null);
      await onRefresh();
      onMessage(t('Đã xóa proxy khỏi kho.', 'Deleted proxy from pool.'), 'info');
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi xóa proxy: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to delete proxy: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setDeletingSingle(false);
    }
  }, [deleteProxyId, deletingSingle, onRefresh, onMessage, t]);

  const toggleProxySelection = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allFilteredSelected = filteredProxies.length > 0 && filteredProxies.every((px) => selectedIds.has(px.id));
  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) filteredProxies.forEach((px) => next.delete(px.id));
      else filteredProxies.forEach((px) => next.add(px.id));
      return next;
    });
  };

  const handleBulkDelete = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || bulkDeleting) return;
    setBulkDeleting(true);
    try {
      const res = await request<{ deleted: number; errors: { id: string; message: string }[] }>('proxy.delete_many', { ids });
      setBulkDeleteOpen(false);
      setSelectedIds(new Set());
      await onRefresh();
      if (res.errors.length === 0) {
        onMessage(t(`Đã xóa ${res.deleted} proxy.`, `Deleted ${res.deleted} prox${res.deleted === 1 ? 'y' : 'ies'}.`), 'info');
      } else {
        const detail = res.errors.slice(0, 3).map((row) => row.message).join('; ');
        onMessage(
          t(
            `Đã xóa ${res.deleted} proxy, ${res.errors.length} proxy không xóa được: ${detail}`,
            `Deleted ${res.deleted}, ${res.errors.length} failed: ${detail}`
          ),
          'warning'
        );
      }
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi xóa proxy hàng loạt: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to delete proxies: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setBulkDeleting(false);
    }
  }, [onMessage, onRefresh, selectedIds, t]);

  // Save default proxy id setting
  const handleSaveDefaultProxy = useCallback(
    async (defId: string) => {
      setUpdatingSetting(true);
      try {
        await request('settings.save', {
          data: {
            default_proxy_id: defId,
          },
        });
        await onRefresh();
        onMessage(t('Đã lưu cấu hình proxy mặc định.', 'Saved default proxy setting.'), 'info');
      } catch (err: unknown) {
        onMessage(
          t(
            `Lỗi lưu cấu hình: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to save setting: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
      } finally {
        setUpdatingSetting(false);
      }
    },
    [onRefresh, onMessage, t]
  );

  // Save auto assign proxy setting
  const handleSaveAutoAssign = useCallback(
    async (autoAssign: boolean) => {
      setUpdatingSetting(true);
      try {
        await request('settings.save', {
          data: {
            auto_assign_proxy: autoAssign,
          },
        });
        await onRefresh();
        onMessage(t('Đã lưu cấu hình tự động phân bổ proxy.', 'Saved auto-assign proxy setting.'), 'info');
      } catch (err: unknown) {
        onMessage(
          t(
            `Lỗi lưu cấu hình: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to save setting: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
      } finally {
        setUpdatingSetting(false);
      }
    },
    [onRefresh, onMessage, t]
  );

  // Helper to determine protocol label
  const getProtocolLabel = (server: string): string => {
    const s = server.trim().toLowerCase();
    if (s.startsWith('socks5://') || s.startsWith('socks5h://') || s.startsWith('socks5')) return 'SOCKS5';
    if (s.startsWith('socks4://') || s.startsWith('socks4a://') || s.startsWith('socks4')) return 'SOCKS4';
    if (s.startsWith('https://')) return 'HTTPS';
    if (s.startsWith('http://')) return 'HTTP';
    return 'PROXY';
  };

  // VirtualTable Columns
  const columns: Column<Proxy>[] = useMemo(
    () => [
      {
        key: 'select',
        header: t('Chọn', 'Select'),
        width: 52,
        align: 'center',
        render: (px) => (
          <input
            type="checkbox"
            className="cm-checkbox"
            aria-label={t(`Chọn proxy ${px.name || maskServerString(px.server)}`, `Select proxy ${px.name || maskServerString(px.server)}`)}
            checked={selectedIds.has(px.id)}
            onChange={() => toggleProxySelection(px.id)}
            onClick={(e) => e.stopPropagation()}
          />
        ),
      },
      {
        key: 'name',
        header: t('Tên proxy', 'Proxy Name'),
        width: 170,
        render: (px) => {
          const displayName = px.name || maskServerString(px.server);
          return (
            <span className="cm-cell-truncate" style={{ fontWeight: 600 }} title={displayName}>
              {displayName}
            </span>
          );
        },
      },
      {
        key: 'server',
        header: t('Máy chủ', 'Server'),
        flex: 1.5,
        render: (px) => {
          const masked = maskServerString(px.server);
          return (
            <span className="cm-cell-truncate" title={masked} style={{ fontFamily: 'Consolas, monospace', fontSize: '12px' }}>
              {masked}
            </span>
          );
        },
      },
      {
        key: 'type',
        header: t('Loại', 'Type'),
        width: 80,
        render: (px) => (
          <span style={{ color: 'var(--text-secondary)', fontSize: '11px', fontWeight: 600 }}>
            {getProtocolLabel(px.server)}
          </span>
        ),
      },
      {
        key: 'last_check',
        header: t('Kết quả kiểm tra (Egress / Độ trễ)', 'Check Result (Egress / Latency)'),
        flex: 2,
        render: (px) => {
          const chk = px.last_check;
          if (!chk || (chk.ok === undefined && !chk.ip && !chk.error)) {
            return <span style={{ color: 'var(--text-muted)' }}>{t('Chưa kiểm tra', 'Not checked')}</span>;
          }
          if (chk.ok) {
            const ip = chk.ip || '';
            const country = chk.country ? `(${chk.country})` : '';
            const lat = chk.latency_ms !== undefined ? `${Math.round(chk.latency_ms)}ms` : '';
            return (
              <span style={{ color: 'var(--success)', fontWeight: 500 }}>
                [OK] {ip} {country} {lat ? `- ${lat}` : ''}
              </span>
            );
          }
          return (
            <span style={{ color: 'var(--danger)', fontWeight: 500 }} title={chk.error || t('Lỗi không xác định', 'Unknown error')}>
              [{t('Lỗi', 'Error')}] {chk.error || t('Không thể kết nối', 'Unable to connect')}
            </span>
          );
        },
      },
      {
        key: 'usage',
        header: t('Đang dùng', 'In Use'),
        width: 95,
        render: (px) => {
          const cnt = usageMap.get(px.id) || 0;
          return (
            <span style={{ color: 'var(--text-secondary)' }}>
              {t(`${cnt} profile`, `${cnt} profile${cnt === 1 ? '' : 's'}`)}
            </span>
          );
        },
      },
      {
        key: 'enabled',
        header: t('Kích hoạt', 'Enabled'),
        width: 85,
        align: 'center',
        render: (px) => (
          <input
            type="checkbox"
            className="cm-checkbox"
            disabled={togglingId === px.id}
            checked={px.enabled !== false}
            onChange={() => handleToggleEnabled(px)}
            title={px.enabled ? t('Đang kích hoạt', 'Enabled') : t('Đã vô hiệu hóa', 'Disabled')}
            aria-label={px.enabled ? t('Đang kích hoạt', 'Enabled') : t('Đã vô hiệu hóa', 'Disabled')}
          />
        ),
      },
      {
        key: 'actions',
        header: t('Thao tác', 'Actions'),
        width: 170,
        align: 'right',
        render: (px) => (
          <div style={{ display: 'inline-flex', gap: '4px' }}>
            <Button
              size="sm"
              variant="secondary"
              loading={checkingId === px.id}
              disabled={checkingId !== null}
              onClick={() => handleCheckSingle(px.id)}
            >
              {t('Kiểm tra', 'Test')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={deletingSingle}
              onClick={() => setEditProxy(px)}
            >
              {t('Sửa', 'Edit')}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={deletingSingle}
              onClick={() => setDeleteProxyId(px.id)}
            >
              {t('Xóa', 'Delete')}
            </Button>
          </div>
        ),
      },
    ],
    [usageMap, checkingId, togglingId, deletingSingle, handleCheckSingle, handleToggleEnabled, selectedIds, toggleProxySelection, t]
  );

  const totalProxies = (snapshot.proxies || []).length;

  return (
    <div className="cm-page">
      {/* Top Bar */}
      <div className="cm-topbar">
        <div className="cm-topbar-left">
          <h1 className="cm-topbar-title">{t('Quản lý Proxy', 'Proxy Manager')}</h1>
          <span className="cm-pill-counter">
            {t(`${filteredProxies.length} / ${totalProxies} proxy`, `${filteredProxies.length} / ${totalProxies} proxies`)}
          </span>
        </div>

        <div className="cm-topbar-actions">
          <input
            type="search"
            className="cm-input"
            style={{ width: '220px' }}
            placeholder={t('Tìm kiếm proxy...', 'Search proxies...')}
            aria-label={t('Tìm kiếm proxy', 'Search proxies')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button variant="secondary" onClick={toggleSelectAllFiltered} disabled={filteredProxies.length === 0}>
            {allFilteredSelected ? t('Bỏ chọn tất cả', 'Deselect All') : t('Chọn tất cả', 'Select All')}
          </Button>
          <Button
            variant="danger"
            disabled={selectedIds.size === 0}
            onClick={() => setBulkDeleteOpen(true)}
          >
            {t(`Xóa đã chọn (${selectedIds.size})`, `Delete selected (${selectedIds.size})`)}
          </Button>
          <Button variant="secondary" onClick={() => setImportOpen(true)}>
            {t('Nhập danh sách', 'Bulk Import')}
          </Button>
          <Button
            variant="secondary"
            loading={checkingAll}
            disabled={checkingAll || totalProxies === 0}
            onClick={handleCheckAll}
          >
            {checkingAll ? t('Đang kiểm tra...', 'Checking...') : t('Kiểm tra tất cả', 'Check All')}
          </Button>
          <Button variant="primary" onClick={() => setEditProxy(null)}>
            {t('+ Thêm proxy', '+ Add Proxy')}
          </Button>
        </div>
      </div>

      {/* Sub Bar (Defaults & Auto-assign) */}
      <div className="cm-subbar">
        <div className="cm-subbar-left">
          <label style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)' }}>
            {t('Proxy mặc định cho profile mới:', 'Default proxy for new profiles:')}
          </label>
          <select
            className="cm-select"
            style={{ minWidth: '200px' }}
            disabled={updatingSetting}
            aria-label={t('Proxy mặc định cho profile mới', 'Default proxy for new profiles')}
            value={snapshot.settings?.default_proxy_id || ''}
            onChange={(e) => handleSaveDefaultProxy(e.target.value)}
          >
            <option value="">{t('Không (Trực tiếp)', 'None (Direct)')}</option>
            {(snapshot.proxies || []).map((px) => (
              <option key={px.id} value={px.id}>
                {px.name || maskServerString(px.server)}
                {px.enabled === false ? ` [${t('Đang tắt', 'Disabled')}]` : ''}
              </option>
            ))}
          </select>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              color: 'var(--text-primary)',
              cursor: 'pointer',
              marginLeft: '12px',
            }}
          >
            <input
              type="checkbox"
              className="cm-checkbox"
              disabled={updatingSetting}
              checked={!!snapshot.settings?.auto_assign_proxy}
              onChange={(e) => handleSaveAutoAssign(e.target.checked)}
            />
            {t('Tự động gán proxy khả dụng khi tạo profile', 'Auto-assign available proxy when creating profiles')}
          </label>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="cm-content">
        {totalProxies === 0 ? (
          <EmptyState
            title={t('Kho proxy đang trống', 'Proxy pool is empty')}
            description={t(
              'Thêm proxy mới hoặc nhập hàng loạt từ danh sách để sử dụng với các profile trình duyệt.',
              'Add a new proxy or bulk import from a list to use with browser profiles.'
            )}
            actionLabel={t('+ Thêm proxy', '+ Add Proxy')}
            onAction={() => setEditProxy(null)}
            secondaryLabel={t('Nhập danh sách', 'Bulk Import')}
            onSecondaryAction={() => setImportOpen(true)}
          />
        ) : filteredProxies.length === 0 ? (
          <div className="cm-vtable-no-rows">
            {t('Không tìm thấy proxy nào khớp với từ khóa', 'No proxies found matching')} &ldquo;{search}&rdquo;.
          </div>
        ) : (
          <VirtualTable<Proxy>
            data={filteredProxies}
            columns={columns}
            rowHeight={44}
            rowKey="id"
            selectedKeys={selectedIds}
          />
        )}
      </div>

      {/* Proxy Create / Edit Modal */}
      {editProxy !== undefined && (
        <ProxyEditModal
          proxy={editProxy}
          onClose={() => setEditProxy(undefined)}
          onSaved={async () => {
            await onRefresh();
            setEditProxy(undefined);
          }}
          onMessage={onMessage}
        />
      )}

      {/* Proxy Import Modal */}
      {importOpen && (
        <ProxyImportModal
          onClose={() => setImportOpen(false)}
          onImported={async () => {
            await onRefresh();
            setImportOpen(false);
          }}
          onMessage={onMessage}
        />
      )}

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        open={deleteProxyId !== null}
        title={t('Xác nhận xóa proxy', 'Confirm Proxy Deletion')}
        message={t(
          'Bạn có chắc chắn muốn xóa proxy này khỏi kho? Các profile đang gán proxy này sẽ tự động chuyển sang chế độ kết nối trực tiếp.',
          'Are you sure you want to delete this proxy from the pool? Profiles using this proxy will automatically switch to direct connection.'
        )}
        confirmText={t('Xóa proxy', 'Delete Proxy')}
        cancelText={t('Hủy bỏ', 'Cancel')}
        variant="danger"
        loading={deletingSingle}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!deletingSingle) setDeleteProxyId(null);
        }}
      />

      <ConfirmDialog
        open={bulkDeleteOpen}
        title={t('Xóa nhiều proxy', 'Delete Multiple Proxies')}
        message={t(
          `Xóa ${selectedIds.size} proxy đã chọn khỏi kho? Các profile đang gán những proxy này sẽ tự động chuyển sang kết nối trực tiếp. Proxy đang được profile chạy sử dụng sẽ bị bỏ qua.`,
          `Delete ${selectedIds.size} selected prox${selectedIds.size === 1 ? 'y' : 'ies'} from the pool? Profiles using them switch to a direct connection. Proxies used by running profiles are skipped.`
        )}
        confirmText={t('Xóa proxy đã chọn', 'Delete selected proxies')}
        cancelText={t('Hủy bỏ', 'Cancel')}
        variant="danger"
        loading={bulkDeleting}
        onConfirm={handleBulkDelete}
        onCancel={() => {
          if (!bulkDeleting) setBulkDeleteOpen(false);
        }}
      />
    </div>
  );
}
// -----------------------------------------------------------------------------
// ProxyEditModal
// -----------------------------------------------------------------------------
interface ProxyEditModalProps {
  proxy: Proxy | null;
  onClose: () => void;
  onSaved: () => void;
  onMessage: (message: string, level?: 'info' | 'warning' | 'error') => void;
}

function ProxyEditModal({ proxy, onClose, onSaved, onMessage }: ProxyEditModalProps) {
  const { t } = useI18n();
  const isEdit = proxy !== null;
  const nameId = useId();
  const serverId = useId();
  const userId = useId();
  const passId = useId();

  const [name, setName] = useState(proxy?.name || '');
  const [server, setServer] = useState(proxy?.server || '');
  const [username, setUsername] = useState(proxy?.username || '');
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [enabled, setEnabled] = useState(proxy ? proxy.enabled !== false : true);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const hasExistingPassword = isEdit && Boolean(proxy?.has_password);

  const handleTest = async () => {
    if (testing || saving) return;
    const srv = server.trim();
    if (!srv) {
      setTestResult({
        ok: false,
        message: t('Vui lòng nhập máy chủ trước khi kiểm tra.', 'Please enter a server before testing.'),
      });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      // Test proxy parameters
      const testPayload: Record<string, unknown> = {
        server: srv,
        persist: false,
      };
      if (isEdit || username) testPayload.username = username;
      if (clearPassword) {
        testPayload.password = '';
      } else if (password) {
        testPayload.password = password;
      } else if (isEdit && proxy?.id) {
        testPayload.id = proxy.id;
      }

      const res = await request<ProxyCheck>('proxy.check', { proxy: testPayload });
      if (res.ok) {
        const ip = res.ip || '-';
        const country = res.country ? `(${res.country})` : '';
        const lat = res.latency_ms ? ` - ${Math.round(res.latency_ms)}ms` : '';
        setTestResult({
          ok: true,
          message: t(`Thành công: IP ${ip} ${country}${lat}`, `Success: IP ${ip} ${country}${lat}`),
        });
      } else {
        setTestResult({
          ok: false,
          message: t(
            `Thất bại: ${res.error || 'Không kết nối được'}`,
            `Failed: ${res.error || 'Unable to connect'}`
          ),
        });
      }
    } catch (err: unknown) {
      setTestResult({
        ok: false,
        message: t(
          `Lỗi: ${err instanceof Error ? err.message : String(err)}`,
          `Error: ${err instanceof Error ? err.message : String(err)}`
        ),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || testing) return;
    const srv = server.trim();
    if (!srv) {
      onMessage(t('Vui lòng nhập địa chỉ máy chủ proxy.', 'Please enter the proxy server address.'), 'warning');
      return;
    }

    setSaving(true);
    try {
      const data: Record<string, unknown> = {
        name: name.trim() || maskServerString(srv),
        server: srv,
        enabled,
      };
      if (isEdit || username) data.username = username;

      if (isEdit && proxy) {
        data.id = proxy.id;
        // Password logic:
        // If explicit clear requested -> send empty string
        // If user typed a new password -> send new password
        // If left empty and not cleared -> omit password so backend preserves existing!
        if (clearPassword) {
          data.password = '';
        } else if (password) {
          data.password = password;
        }
      } else {
        if (password) {
          data.password = password;
        }
      }

      await request('proxy.save', { data });
      onMessage(
        isEdit
          ? t('Đã cập nhật proxy thành công.', 'Updated proxy successfully.')
          : t('Đã tạo proxy mới thành công.', 'Created new proxy successfully.'),
        'info'
      );
      onSaved();
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi lưu proxy: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to save proxy: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      busy={saving || testing}
      title={isEdit ? t('Chỉnh sửa Proxy', 'Edit Proxy') : t('Thêm Proxy Mới', 'Add New Proxy')}
      onClose={() => {
        if (!saving && !testing) onClose();
      }}
      width={520}
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
          <Button
            variant="secondary"
            loading={testing}
            disabled={testing || saving}
            onClick={handleTest}
          >
            {t('Kiểm tra kết nối', 'Test Connection')}
          </Button>

          <div style={{ display: 'flex', gap: '8px' }}>
            <Button variant="secondary" disabled={saving || testing} onClick={onClose}>
              {t('Hủy bỏ', 'Cancel')}
            </Button>
            <Button variant="primary" loading={saving} disabled={saving || testing} onClick={handleSave}>
              {t('Lưu proxy', 'Save Proxy')}
            </Button>
          </div>
        </div>
      }
    >
      <form onSubmit={handleSave}>
        <Field
          label={t('Tên gợi nhớ', 'Display Name')}
          htmlFor={nameId}
          hint={t('Ví dụ: Proxy US 01, SOCKS Residential...', 'E.g. Proxy US 01, SOCKS Residential...')}
        >
          <input
            id={nameId}
            type="text"
            className="cm-input"
            placeholder={t('Tên proxy...', 'Proxy name...')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <Field
          label={t('Máy chủ (*)', 'Server (*)')}
          htmlFor={serverId}
          hint={t(
            'Hỗ trợ scheme://host:port hoặc host:port (ví dụ socks5://127.0.0.1:1080)',
            'Supports scheme://host:port or host:port (e.g. socks5://127.0.0.1:1080)'
          )}
        >
          <input
            id={serverId}
            type="text"
            required
            className="cm-input"
            placeholder={t('host:port hoặc socks5://host:port', 'host:port or socks5://host:port')}
            value={server}
            onChange={(e) => setServer(e.target.value)}
          />
        </Field>

        <div className="cm-grid-2">
          <Field label={t('Tên người dùng (Tùy chọn)', 'Username (Optional)')} htmlFor={userId}>
            <input
              id={userId}
              type="text"
              className="cm-input"
              placeholder={t('Username...', 'Username...')}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>

          <Field
            label={t('Mật khẩu (Tùy chọn)', 'Password (Optional)')}
            htmlFor={passId}
            hint={
              hasExistingPassword
                ? clearPassword
                  ? t('Sẽ xóa mật khẩu cũ.', 'Existing password will be cleared.')
                  : t('Đang có mật khẩu. Để trống để giữ nguyên.', 'Password is set. Leave blank to keep unchanged.')
                : undefined
            }
          >
            <input
              id={passId}
              type="password"
              className="cm-input"
              placeholder={
                hasExistingPassword && !clearPassword
                  ? t('•••••••• (giữ nguyên)', '•••••••• (keep unchanged)')
                  : t('Password...', 'Password...')
              }
              disabled={clearPassword}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </div>

        {hasExistingPassword && (
          <div style={{ marginBottom: '12px' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                className="cm-checkbox"
                checked={clearPassword}
                onChange={(e) => {
                  setClearPassword(e.target.checked);
                  if (e.target.checked) setPassword('');
                }}
              />
              <span style={{ color: 'var(--danger)' }}>
                {t('Xóa mật khẩu đã lưu (đổi sang không dùng mật khẩu)', 'Clear saved password (switch to no password)')}
              </span>
            </label>
          </div>
        )}

        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              className="cm-checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            {t('Kích hoạt proxy này', 'Enable this proxy')}
          </label>
        </div>

        {testResult && (
          <div
            className={`cm-banner ${testResult.ok ? 'cm-banner-info' : 'cm-banner-danger'}`}
            style={{ marginTop: '8px' }}
          >
            {testResult.message}
          </div>
        )}
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// ProxyImportModal
// -----------------------------------------------------------------------------
interface ProxyImportModalProps {
  onClose: () => void;
  onImported: () => void;
  onMessage: (message: string, level?: 'info' | 'warning' | 'error') => void;
}

function ProxyImportModal({ onClose, onImported, onMessage }: ProxyImportModalProps) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [importing, setImporting] = useState(false);

  const handleImport = async () => {
    if (importing) return;
    const raw = text.trim();
    if (!raw) {
      onMessage(t('Vui lòng dán danh sách proxy cần nhập.', 'Please paste the proxy list to import.'), 'warning');
      return;
    }

    setImporting(true);
    try {
      const res = await request<Proxy[]>('proxy.import', { text: raw });
      onMessage(
        t(
          `Đã nhập thành công ${res.length} proxy vào kho.`,
          `Successfully imported ${res.length} proxies into the pool.`
        ),
        'info'
      );
      onImported();
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi nhập proxy: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to import proxies: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setImporting(false);
    }
  };

  const handleImportFile = async () => {
    if (importing) return;
    try {
      const chosen = await openPath({
        filters: [
          {
            name: t('File cấu hình Proxy (*.config, *.json, *.txt)', 'Proxy Config / List (*.config, *.json, *.txt)'),
            extensions: ['config', 'json', 'txt'],
          },
        ],
      });
      if (!chosen) return;
      setImporting(true);
      const res = await request<Proxy[]>('proxy.import_file', { path: chosen });
      onMessage(
        t(
          `Đã nhập/cập nhật thành công ${res.length} proxy từ file.`,
          `Successfully imported/updated ${res.length} proxies from file.`
        ),
        'info'
      );
      onImported();
    } catch (err: unknown) {
      onMessage(
        t(
          `Lỗi nhập file proxy: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to import proxy file: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      busy={importing}
      title={t('Nhập danh sách Proxy', 'Bulk Import Proxies')}
      onClose={() => {
        if (!importing) onClose();
      }}
      width={600}
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', width: '100%', flexWrap: 'wrap' }}>
          <Button variant="secondary" loading={importing} disabled={importing} onClick={handleImportFile}>
            {t('Chọn file (.txt / .json / .config)...', 'Import from File (.txt / .json / .config)...')}
          </Button>
          <div style={{ display: 'flex', gap: '8px' }}>
            <Button variant="secondary" disabled={importing} onClick={onClose}>
              {t('Hủy bỏ', 'Cancel')}
            </Button>
            <Button variant="primary" loading={importing} disabled={importing} onClick={handleImport}>
              {t('Phân tích & Thêm vào kho', 'Parse & Add to Pool')}
            </Button>
          </div>
        </div>
      }
    >
      <div style={{ marginBottom: '12px', fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
        {t(
          'Nhập proxy mỗi dòng một địa chỉ. Hệ thống tự động nhận diện các định dạng sau:',
          'Enter one proxy per line. The system automatically recognizes these formats:'
        )}
        <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
          <li>host:port</li>
          <li>host:port:user:pass</li>
          <li>user:pass@host:port</li>
          <li>socks5://user:pass@host:port</li>
          <li>http://host:port</li>
        </ul>
      </div>

      <Field label={t('Danh sách proxy dạng văn bản:', 'Proxy list (plain text):')}>
        <textarea
          className="cm-textarea"
          style={{ minHeight: '180px', fontFamily: 'Consolas, monospace', fontSize: '12px' }}
          placeholder={"192.168.1.100:8080:username:password\nsocks5://127.0.0.1:1080\nproxy.example.com:3128"}
          disabled={importing}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
    </Modal>
  );
}
