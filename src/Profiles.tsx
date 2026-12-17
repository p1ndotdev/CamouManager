import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { request } from './api';
import { BackupCreateModal, BackupInspectRestoreModal } from './BackupModals';
import { Button, Column, ConfirmDialog, EmptyState, Field, GroupSelector, Modal, StatusBadge, TagsSelector, VirtualTable } from './components';
import ProfileEditor from './ProfileEditor';
import { useI18n } from './i18n';
import type {
  AppSnapshot,
  BatchResult,
  BrowserEngine,
  MessageLevel,
  Profile,
  Status,
} from './types';
import {
  engineLabel,
  extractGroupsAndTags,
  formatVersionLabel,
  maskServerString,
} from './utils';

export interface ProfilesProps {
  snapshot: AppSnapshot;
  statuses: Record<string, Status>;
  runningCount: number;
  onRefresh: () => Promise<void>;
  onMessage: (message: string, level?: MessageLevel) => void;
  onNavigate?: (section: 'profiles' | 'proxies' | 'extensions' | 'backups' | 'settings') => void;
}

type SortMode = 'name_asc' | 'name_desc' | 'newest' | 'oldest';

const isActiveState = (state?: Status['state']): boolean =>
  state === 'running' || state === 'starting' || state === 'stopping';

const isTransitionState = (state?: Status['state']): boolean =>
  state === 'starting' || state === 'stopping';

function InlineNoteEditor({
  initialValue,
  placeholder,
  onCommit,
  onCancel,
}: {
  initialValue: string;
  placeholder: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const doneRef = useRef(false);

  return (
    <input
      type="text"
      autoFocus
      value={value}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        if (doneRef.current) return;
        doneRef.current = true;
        onCommit(value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doneRef.current = true;
          onCommit(value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          doneRef.current = true;
          onCancel();
        }
      }}
      style={{ width: '100%', padding: '2px 6px', fontSize: 12 }}
      placeholder={placeholder}
    />
  );
}

export default function Profiles({
  snapshot,
  statuses,
  runningCount,
  onRefresh,
  onMessage,
  onNavigate,
}: ProfilesProps) {
  const { t, locale } = useI18n();
  // Search & filter state (150ms debounce for text inputs)
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [groupFilter, setGroupFilter] = useState('ALL');
  const [tagFilterInput, setTagFilterInput] = useState('');
  const [debouncedTagFilter, setDebouncedTagFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [proxyFilter, setProxyFilter] = useState('ALL');
  const [engineFilter, setEngineFilter] = useState<'ALL' | BrowserEngine>('ALL');
  const [sortMode, setSortMode] = useState<SortMode>('name_asc');

  const [pageSize, setPageSize] = useState<number>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);
  // Selection state preserved across filter/status updates
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [busyAction, setBusyAction] = useState(false);
  const busyActionRef = useRef(false);
  const [editingCell, setEditingCell] = useState<{ id: string; field: 'note' } | null>(null);
  const [tagPopover, setTagPopover] = useState<{ profileId: string; x: number; y: number } | null>(null);
  const [tagPopoverText, setTagPopoverText] = useState('');

  // Row / View menus
  const [rowMenu, setRowMenu] = useState<{ profileId: string; x: number; y: number } | null>(null);

  // Dialog states
  const [editorState, setEditorState] = useState<{ open: boolean; profile: Profile | null }>({
    open: false,
    profile: null,
  });
  const [cloneTarget, setCloneTarget] = useState<Profile | null>(null);
  const [cloneName, setCloneName] = useState('');
  const [cloneFull, setCloneFull] = useState(false);
  const [cloning, setCloning] = useState(false);

  const [fpTarget, setFpTarget] = useState<Profile | null>(null);
  const [fpLoading, setFpLoading] = useState(false);
  const [fpConfirmRegen, setFpConfirmRegen] = useState(false);
  const [fpRegenerating, setFpRegenerating] = useState(false);
  const fpReqRef = useRef(0);

  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [batchProxyOpen, setBatchProxyOpen] = useState(false);
  const [batchProxyId, setBatchProxyId] = useState('');
  const [batchProxyAuto, setBatchProxyAuto] = useState(false);
  const [batchProxySaving, setBatchProxySaving] = useState(false);

  const [batchTagsOpen, setBatchTagsOpen] = useState(false);
  const [batchTagsText, setBatchTagsText] = useState('');
  const [batchTagsSaving, setBatchTagsSaving] = useState(false);

  const [batchGroupOpen, setBatchGroupOpen] = useState(false);
  const [batchGroupText, setBatchGroupText] = useState('');
  const [batchGroupSaving, setBatchGroupSaving] = useState(false);

  const [batchVersionOpen, setBatchVersionOpen] = useState(false);
  const [batchVersionId, setBatchVersionId] = useState('');
  const [batchVersionSaving, setBatchVersionSaving] = useState(false);

  const [backupModalIds, setBackupModalIds] = useState<string[] | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);

  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    return () => {
      fpReqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!rowMenu && !tagPopover) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRowMenu(null);
        setTagPopover(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rowMenu, tagPopover]);

  // Debounce search query 150ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim().toLowerCase());
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Debounce tag filter 150ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedTagFilter(tagFilterInput.trim().toLowerCase());
    }, 150);
    return () => window.clearTimeout(timer);
  }, [tagFilterInput]);

  // Prune deleted profile IDs from selection while preserving existing selections
  useEffect(() => {
    const validIds = new Set(snapshot.profiles.map((p) => p.id));
    setSelectedIds((prev) => {
      let changed = false;
      for (const id of prev) {
        if (!validIds.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next;
    });
  }, [snapshot.profiles]);

  // Memoized row cache so unchanged profiles keep exact object references across status ticks
  const rowCacheRef = useRef<Map<string, { base: Profile; status: Status | undefined; proxyName: string; merged: Profile }>>(
    new Map()
  );

  const proxyNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const px of snapshot.proxies) {
      map.set(px.id, px.name || maskServerString(px.server) || px.id);
    }
    return map;
  }, [snapshot.proxies]);

  const profilesWithStatus = useMemo(() => {
    const nextCache = new Map<string, { base: Profile; status: Status | undefined; proxyName: string; merged: Profile }>();
    const result: Profile[] = [];

    for (const p of snapshot.profiles) {
      const st = statuses[p.id];
      const resolvedProxyName = p.proxy_id ? (proxyNameById.get(p.proxy_id) || p.proxy_name || '') : '';
      const cached = rowCacheRef.current.get(p.id);

      if (
        cached &&
        cached.base === p &&
        cached.status === st &&
        cached.proxyName === resolvedProxyName
      ) {
        nextCache.set(p.id, cached);
        result.push(cached.merged);
        continue;
      }

      const merged: Profile = {
        ...p,
        proxy_name: resolvedProxyName,
        state: st ? st.state : (p.state || 'stopped'),
        pid: st ? st.pid : (p.pid ?? null),
        cpu_percent: st ? st.cpu_percent : (p.cpu_percent ?? 0),
        memory_mb: st ? st.memory_mb : (p.memory_mb ?? 0),
        error: st ? st.error : (p.error ?? ''),
        location:
          st?.egress_ip !== undefined && st.egress_ip !== p.location?.ip
            ? { ...(p.location || {}), ip: st.egress_ip }
            : p.location,
      };
      nextCache.set(p.id, { base: p, status: st, proxyName: resolvedProxyName, merged });
      result.push(merged);
    }

    rowCacheRef.current = nextCache;
    return result;
  }, [snapshot.profiles, statuses, proxyNameById]);

  // Global running count independent of filters
  const globalRunningCount = useMemo(() => {
    if (typeof runningCount === 'number' && runningCount >= 0) {
      return runningCount;
    }
    let count = 0;
    for (const p of profilesWithStatus) {
      if (isActiveState(p.state)) count += 1;
    }
    return count;
  }, [runningCount, profilesWithStatus]);

  const { groups: availableGroups, tags: availableTags } = useMemo(
    () => extractGroupsAndTags(snapshot.profiles, locale),
    [snapshot.profiles, locale]
  );

  // Filter and sort profiles (after live status overlay)
  const filteredProfiles = useMemo(() => {
    const rows: Profile[] = [];
    for (const p of profilesWithStatus) {
      const state = p.state || 'stopped';

      if (debouncedSearch) {
        const nameMatch = (p.name || '').toLowerCase().includes(debouncedSearch);
        const noteMatch = (p.note || '').toLowerCase().includes(debouncedSearch);
        const groupMatch = (p.group || '').toLowerCase().includes(debouncedSearch);
        const idMatch = p.id.slice(0, 8).toLowerCase().includes(debouncedSearch);
        const tagMatch = (p.tags || []).some((t) => t.toLowerCase().includes(debouncedSearch));
        if (!nameMatch && !noteMatch && !groupMatch && !idMatch && !tagMatch) {
          continue;
        }
      }

      if (debouncedTagFilter) {
        const hasTag = (p.tags || []).some((t) => t.toLowerCase().includes(debouncedTagFilter));
        if (!hasTag) continue;
      }

      if (groupFilter !== 'ALL' && (p.group || '') !== groupFilter) {
        continue;
      }

      if (statusFilter === 'running' && !isActiveState(state)) continue;
      if (statusFilter === 'stopped' && state !== 'stopped') continue;
      if (statusFilter === 'error' && state !== 'error') continue;

      if (engineFilter !== 'ALL' && (p.engine || 'camoucat') !== engineFilter) continue;

      if (proxyFilter === 'with_proxy' && !p.proxy_id) continue;
      if (proxyFilter === 'direct' && p.proxy_id) continue;

      rows.push(p);
    }

    rows.sort((a, b) => {
      if (sortMode === 'name_asc') {
        return (a.name || '').localeCompare(b.name || '', locale, { sensitivity: 'base' });
      }
      if (sortMode === 'name_desc') {
        return (b.name || '').localeCompare(a.name || '', locale, { sensitivity: 'base' });
      }
      if (sortMode === 'newest') {
        return (b.created_at || '').localeCompare(a.created_at || '');
      }
      return (a.created_at || '').localeCompare(b.created_at || '');
    });

    return rows;
  }, [
    profilesWithStatus,
    debouncedSearch,
    debouncedTagFilter,
    groupFilter,
    statusFilter,
    engineFilter,
    proxyFilter,
    sortMode,
    locale,
  ]);

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, debouncedTagFilter, groupFilter, statusFilter, engineFilter, proxyFilter, sortMode, pageSize]);

  const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(filteredProfiles.length / pageSize)) : 1;
  const safePage = Math.min(currentPage, totalPages);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const pagedProfiles = useMemo(() => {
    if (pageSize <= 0) return filteredProfiles;
    const start = (safePage - 1) * pageSize;
    return filteredProfiles.slice(start, start + pageSize);
  }, [filteredProfiles, pageSize, safePage]);

  const profileMap = useMemo(() => {
    const map = new Map<string, Profile>();
    for (const p of profilesWithStatus) {
      map.set(p.id, p);
    }
    return map;
  }, [profilesWithStatus]);

  const selectedEngines = useMemo(() => {
    const engines = new Set<BrowserEngine>();
    for (const id of selectedIds) {
      const p = profileMap.get(id);
      if (p) engines.add(p.engine || 'camoucat');
    }
    return Array.from(engines);
  }, [selectedIds, profileMap]);

  const isMixedBatchEngines = selectedEngines.length > 1;
  const batchTargetEngine: BrowserEngine | null = selectedEngines.length === 1 ? selectedEngines[0] : null;
  const batchCompatibleVersions = useMemo(() => {
    if (!batchTargetEngine) return [];
    return snapshot.versions.filter((v) => (v.engine || 'camoucat') === batchTargetEngine);
  }, [snapshot.versions, batchTargetEngine]);

  const handleBatchErrors = useCallback(
    (actionLabel: string, res: BatchResult) => {
      if (res?.errors && res.errors.length > 0) {
        const details = res.errors
          .map((e) => {
            const p = profileMap.get(e.id);
            return `${p ? p.name : e.id.slice(0, 8)}: ${e.message}`;
          })
          .join('; ');
        onMessage(
          t(
            `${actionLabel} có lỗi: ${details}`,
            `${actionLabel} encountered errors: ${details}`
          ),
          'error'
        );
      }
    },
    [onMessage, profileMap, t]
  );

  const launchProfiles = useCallback(
    async (ids: string[], headless = false) => {
      if (ids.length === 0 || busyActionRef.current) return;
      busyActionRef.current = true;
      setBusyAction(true);
      try {
        const res = await request<BatchResult>('profile.launch', { ids, headless });
        handleBatchErrors(t('Khởi chạy hồ sơ', 'Launch profile'), res);
        await onRefresh();
      } catch (err) {
        onMessage(
          t(
            `Lỗi khởi chạy: ${err instanceof Error ? err.message : String(err)}`,
            `Launch error: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
        await onRefresh();
      } finally {
        busyActionRef.current = false;
        setBusyAction(false);
      }
    },
    [handleBatchErrors, onMessage, onRefresh, t]
  );

  const stopProfiles = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0 || busyActionRef.current) return;
      busyActionRef.current = true;
      setBusyAction(true);
      try {
        const res = await request<BatchResult>('profile.stop', { ids });
        handleBatchErrors(t('Dừng hồ sơ', 'Stop profile'), res);
        await onRefresh();
      } catch (err) {
        onMessage(
          t(
            `Lỗi dừng hồ sơ: ${err instanceof Error ? err.message : String(err)}`,
            `Stop error: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
        await onRefresh();
      } finally {
        busyActionRef.current = false;
        setBusyAction(false);
      }
    },
    [handleBatchErrors, onMessage, onRefresh, t]
  );

  const toggleRowSelection = useCallback((id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }, []);
  const isAllSelected = filteredProfiles.length > 0 && filteredProfiles.every((p) => selectedIds.has(p.id));
  const handleToggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (isAllSelected) {
        for (const p of filteredProfiles) next.delete(p.id);
      } else {
        for (const p of filteredProfiles) next.add(p.id);
      }
      return next;
    });
  }, [isAllSelected, filteredProfiles]);

  const openEditModal = useCallback(
    (p: Profile) => {
      if (isActiveState(p.state)) {
        onMessage(
          t(
            `Hồ sơ "${p.name}" đang chạy. Vui lòng dừng hồ sơ trước khi chỉnh sửa.`,
            `Profile "${p.name}" is currently running. Stop it before editing.`
          ),
          'warning'
        );
        return;
      }
      setEditorState({ open: true, profile: p });
    },
    [onMessage, t]
  );

  const openCloneModal = useCallback((p: Profile) => {
    setCloneTarget(p);
    setCloneName(t(`${p.name} (Bản sao)`, `${p.name} (Copy)`));
    setCloneFull(false);
  }, [t]);

  const openFingerprintModal = useCallback(
    async (p: Profile) => {
      const reqId = ++fpReqRef.current;
      setFpTarget(p);
      setFpConfirmRegen(false);
      setFpLoading(true);
      try {
        const full = await request<Profile>('profile.get', { id: p.id });
        if (reqId !== fpReqRef.current) return;
        setFpTarget(full);
      } catch (err) {
        if (reqId !== fpReqRef.current) return;
        onMessage(
          t(
            `Không thể tải fingerprint: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to load fingerprint: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
      } finally {
        if (reqId === fpReqRef.current) setFpLoading(false);
      }
    },
    [onMessage, t]
  );

  const openBackupModal = useCallback((ids: string[]) => {
    setBackupModalIds(ids);
  }, []);

  const quickAssignProxy = useCallback(
    async (profileId: string, proxyId: string) => {
      try {
        await request<null>('profile.assign_proxy', { ids: [profileId], proxy_id: proxyId });
        await onRefresh();
      } catch (err) {
        onMessage(
          t(
            `Lỗi gán proxy: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to assign proxy: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
      }
    },
    [onMessage, onRefresh, t]
  );

  const commitInlineEdit = useCallback(
    async (row: Profile, field: 'tags' | 'note', rawValue: string) => {
      setEditingCell(null);
      if (isActiveState(row.state)) return;
      try {
        if (field === 'tags') {
          const nextTags = rawValue.split(',').map((s) => s.trim()).filter(Boolean);
          const prevTags = (row.tags || []).join(', ');
          if (nextTags.join(', ') === prevTags) return;
          await request<Profile>('profile.update', { id: row.id, data: { tags: nextTags } });
        } else {
          const nextNote = rawValue.trim();
          if (nextNote === (row.note || '').trim()) return;
          await request<Profile>('profile.update', { id: row.id, data: { note: nextNote } });
        }
        await onRefresh();
      } catch (err) {
        onMessage(
          t(
            `Lỗi cập nhật: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to update: ${err instanceof Error ? err.message : String(err)}`
          ),
          'error'
        );
      }
    },
    [onMessage, onRefresh, t]
  );

  const columns: Column<Profile>[] = useMemo(
    () => [
      {
        key: 'select',
        header: t('Chọn', 'Select'),
        width: 52,
        align: 'center',
        render: (row, _idx, selected) => (
          <input
            type="checkbox"
            className="cm-checkbox"
            aria-label={t(`Chọn profile ${row.name}`, `Select profile ${row.name}`)}
            checked={Boolean(selected)}
            onChange={(e) => toggleRowSelection(row.id, e.target.checked)}
            onClick={(e) => e.stopPropagation()}
          />
        ),
      },
      {
        key: 'name',
        header: sortMode === 'name_desc' ? t('Tên (Z-A)', 'Name (Z-A)') : t('Tên (A-Z)', 'Name (A-Z)'),
        flex: 2,
        render: (row) => (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
            <strong className="cm-cell-truncate" title={row.name}>
              {row.name}
            </strong>
            {row.group ? <span className="cm-pill-counter">{row.group}</span> : null}
          </div>
        ),
      },
      {
        key: 'engine',
        header: t('Engine / Phiên bản', 'Engine / Version'),
        width: 175,
        render: (row) => {
          const eng = row.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
          const ver = row.browser_version
            ? formatVersionLabel(row.browser_version) || row.browser_version
            : t('Mặc định', 'Default');
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
              <span className={`cm-engine-badge cm-engine-badge--${eng}`}>{engineLabel(eng)}</span>
              <span className="cm-cell-truncate cm-muted-text" title={row.browser_version || ver}>
                {ver}
              </span>
            </div>
          );
        },
      },
      {
        key: 'id',
        header: 'ID',
        width: 84,
        render: (row) => (
          <span className="cm-muted-text" title={row.id} style={{ fontFamily: 'Consolas, monospace', fontSize: 11 }}>
            {row.id.slice(0, 8)}
          </span>
        ),
      },
      {
        key: 'tags',
        header: t('Thẻ', 'Tags'),
        flex: 1,
        render: (row) => {
          const text = row.tags && row.tags.length > 0 ? row.tags.join(', ') : '-';
          const locked = isActiveState(row.state);
          return (
            <span
              className="cm-cell-truncate cm-muted-text"
              role="button"
              tabIndex={locked ? -1 : 0}
              aria-disabled={locked}
              title={locked ? text : t('Bấm để chọn hoặc tạo thẻ', 'Click to pick or add tags')}
              style={{ cursor: locked ? 'default' : 'pointer', width: '100%' }}
              onClick={(e) => {
                if (locked) return;
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setTagPopover({
                  profileId: row.id,
                  x: Math.max(8, Math.min(rect.left, window.innerWidth - 290)),
                  y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 260)),
                });
                setTagPopoverText((row.tags || []).join(', '));
              }}
              onKeyDown={(e) => {
                if (locked) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setTagPopover({
                    profileId: row.id,
                    x: Math.max(8, Math.min(rect.left, window.innerWidth - 290)),
                    y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 260)),
                  });
                  setTagPopoverText((row.tags || []).join(', '));
                }
              }}
            >
              {text}
            </span>
          );
        },
      },
      {
        key: 'note',
        header: t('Ghi chú', 'Notes'),
        flex: 1,
        render: (row) => {
          const isEditing = editingCell?.id === row.id && editingCell.field === 'note';
          if (isEditing) {
            return (
              <InlineNoteEditor
                initialValue={row.note || ''}
                placeholder={t('Ghi chú...', 'Note...')}
                onCommit={(val) => void commitInlineEdit(row, 'note', val)}
                onCancel={() => setEditingCell(null)}
              />
            );
          }
          const text = row.note && row.note.trim() ? row.note.trim() : '-';
          const locked = isActiveState(row.state);
          return (
            <span
              className="cm-cell-truncate cm-muted-text"
              role="button"
              tabIndex={locked ? -1 : 0}
              aria-disabled={locked}
              title={locked ? text : t('Bấm để sửa ghi chú', 'Click to edit note')}
              style={{ cursor: locked ? 'default' : 'pointer', width: '100%' }}
              onClick={(e) => {
                if (locked) return;
                e.stopPropagation();
                setEditingCell({ id: row.id, field: 'note' });
              }}
              onKeyDown={(e) => {
                if (locked) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditingCell({ id: row.id, field: 'note' });
                }
              }}
            >
              {text}
            </span>
          );
        },
      },
      {
        key: 'proxy',
        header: t('Proxy / VPN', 'Proxy / VPN'),
        flex: 1,
        render: (row) => (
          <select
            aria-label={t(`Proxy cho ${row.name}`, `Proxy for ${row.name}`)}
            value={row.proxy_id || ''}
            disabled={isActiveState(row.state)}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => void quickAssignProxy(row.id, e.target.value)}
            style={{ width: '100%', padding: '2px 6px', fontSize: 12 }}
          >
            <option value="">{t('Trực tiếp', 'Direct')}</option>
            {snapshot.proxies.map((px) => (
              <option key={px.id} value={px.id}>
                {px.name || maskServerString(px.server) || px.id}
                {px.enabled === false ? ` [${t('Đang tắt', 'Disabled')}]` : ''}
              </option>
            ))}
          </select>
        ),
      },
      {
        key: 'ext',
        header: 'EXT',
        width: 56,
        align: 'center',
        render: (row) => {
          const eng = row.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
          const excluded = new Set(row.disabled_shared_extensions || []);
          const sharedCount = (snapshot.shared_extensions || []).filter(
            (e) => e.engine === eng && e.enabled && !excluded.has(e.id)
          ).length;
          const localCount = row.extensions?.length || 0;
          const total = sharedCount + localCount;
          const title =
            total > 0
              ? t(
                  `${sharedCount} dùng chung, ${localCount} riêng`,
                  `${sharedCount} shared, ${localCount} profile-only`
                )
              : undefined;
          return (
            <span className="cm-muted-text" title={title}>
              {total > 0 ? String(total) : '-'}
            </span>
          );
        },
      },
      {
        key: 'status',
        header: t('Trạng thái', 'Status'),
        width: 210,
        render: (row) => {
          const st = row.state || 'stopped';
          const cpu = Number(row.cpu_percent || 0);
          const ram = Number(row.memory_mb || 0);
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
              <StatusBadge state={st} error={row.error} />
              {st === 'running' ? (
                <span className="cm-muted-text" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                  {cpu.toFixed(1)}% / {ram.toFixed(0)}MB
                </span>
              ) : row.error ? (
                <span
                  className="cm-cell-truncate cm-muted-text"
                  style={{ fontSize: 11, color: 'var(--danger)' }}
                  title={row.error}
                >
                  {row.error}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        key: 'actions',
        header: t('Thao tác', 'Actions'),
        width: 164,
        align: 'right',
        render: (row) => {
          const isRunning = row.state === 'running';
          const isBusy = isTransitionState(row.state);
          return (
            <div className="cm-row" onClick={(e) => e.stopPropagation()}>
              {isBusy ? (
                <Button variant="secondary" size="sm" loading={true} disabled={true}>
                  {row.state === 'starting' ? t('Đang mở...', 'Starting...') : t('Đang dừng...', 'Stopping...')}
                </Button>
              ) : isRunning ? (
                <Button variant="danger" size="sm" disabled={busyAction} onClick={() => stopProfiles([row.id])}>
                  {t('Dừng', 'Stop')}
                </Button>
              ) : (
                <Button variant="primary" size="sm" disabled={busyAction} onClick={() => launchProfiles([row.id], false)}>
                  {t('Chạy', 'Launch')}
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                aria-label={t(`Thao tác khác cho ${row.name}`, `More actions for ${row.name}`)}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setRowMenu({
                    profileId: row.id,
                    x: Math.max(8, Math.min(rect.left, window.innerWidth - 230)),
                    y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 280)),
                  });
                }}
              >
                {t('Menu', 'Menu')}
              </Button>
            </div>
          );
        },
      },
    ],
    [sortMode, toggleRowSelection, stopProfiles, launchProfiles, busyAction, editingCell, snapshot.proxies, snapshot.shared_extensions, quickAssignProxy, commitInlineEdit, t]
  );

  const activeMenuProfile = rowMenu ? profileMap.get(rowMenu.profileId) || null : null;

  const handleConfirmClone = async () => {
    if (!cloneTarget) return;
    const cleanName = cloneName.trim();
    if (!cleanName) {
      onMessage(t('Vui lòng nhập tên cho profile mới.', 'Please enter a name for the new profile.'), 'warning');
      return;
    }
    setCloning(true);
    try {
      await request<Profile>('profile.duplicate', {
        id: cloneTarget.id,
        full: cloneFull,
        name: cleanName,
      });
      setCloneTarget(null);
      await onRefresh();
      onMessage(t(`Đã nhân bản profile "${cleanName}".`, `Duplicated profile "${cleanName}".`), 'info');
    } catch (err) {
      onMessage(
        t(
          `Lỗi nhân bản profile: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to duplicate profile: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setCloning(false);
    }
  };

  const handleRegenerateFingerprint = async () => {
    if (!fpTarget) return;
    setFpRegenerating(true);
    try {
      const updated = await request<Profile>('profile.regenerate', { id: fpTarget.id });
      setFpTarget(updated);
      setFpConfirmRegen(false);
      await onRefresh();
      onMessage(
        t(
          `Đã tái tạo fingerprint mới cho "${updated.name}".`,
          `Regenerated new fingerprint for "${updated.name}".`
        ),
        'info'
      );
    } catch (err) {
      onMessage(
        t(
          `Lỗi tái tạo fingerprint: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to regenerate fingerprint: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setFpRegenerating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteIds || deleteIds.length === 0) return;
    setDeleting(true);
    try {
      await request<null>('profile.delete', { ids: deleteIds });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of deleteIds) next.delete(id);
        return next;
      });
      const count = deleteIds.length;
      setDeleteIds(null);
      await onRefresh();
      onMessage(
        t(
          `Đã xóa ${count} profile.`,
          `Deleted ${count} profile${count > 1 ? 's' : ''}.`
        ),
        'info'
      );
    } catch (err) {
      onMessage(
        t(
          `Lỗi xóa profile: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to delete profile: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleBatchAssignProxy = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchProxySaving(true);
    try {
      await request<null>('profile.assign_proxy', { ids, proxy_id: batchProxyId });
      setBatchProxyOpen(false);
      await onRefresh();
      onMessage(
        t(
          `Đã cập nhật proxy cho ${ids.length} profile.`,
          `Updated proxy for ${ids.length} profile${ids.length > 1 ? 's' : ''}.`
        ),
        'info'
      );
    } catch (err) {
      onMessage(
        t(
          `Lỗi gán proxy: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to assign proxy: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setBatchProxySaving(false);
    }
  };

  const handleBatchDistributeProxy = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchProxySaving(true);
    try {
      const summary = await request<{ proxy_id: string; count: number }[]>('profile.distribute_proxies', { ids });
      setBatchProxyOpen(false);
      await onRefresh();
      const reused = summary.filter((row) => row.count > 1);
      const repeated = reused
        .slice(0, 4)
        .map((row) => `${snapshot.proxies.find((px) => px.id === row.proxy_id)?.name || row.proxy_id} ×${row.count}`)
        .join(', ');
      const detail = reused.length
        ? t(` Proxy dùng lại: ${repeated}${reused.length > 4 ? ', …' : ''}.`, ` Reused proxies: ${repeated}${reused.length > 4 ? ', …' : ''}.`)
        : '';
      onMessage(
        t(
          `Đã chia ${ids.length} profile cho ${summary.length} proxy.${detail}`,
          `Distributed ${ids.length} profile${ids.length > 1 ? 's' : ''} across ${summary.length} prox${summary.length > 1 ? 'ies' : 'y'}.${detail}`
        ),
        'info'
      );
    } catch (err) {
      onMessage(
        t(
          `Lỗi chia proxy tự động: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to distribute proxies: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setBatchProxySaving(false);
    }
  };

  const handleBatchSetTags = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const tags = batchTagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    setBatchTagsSaving(true);
    try {
      await request<null>('profile.set_tags', { ids, tags });
      setBatchTagsOpen(false);
      await onRefresh();
      onMessage(
        t(
          `Đã cập nhật thẻ cho ${ids.length} profile.`,
          `Updated tags for ${ids.length} profile${ids.length > 1 ? 's' : ''}.`
        ),
        'info'
      );
    } catch (err) {
      onMessage(
        t(
          `Lỗi gán thẻ: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to assign tags: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setBatchTagsSaving(false);
    }
  };

  const handleBatchSetGroup = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchGroupSaving(true);
    try {
      await request<null>('profile.set_group', { ids, group: batchGroupText.trim() });
      setBatchGroupOpen(false);
      await onRefresh();
      onMessage(
        t(
          `Đã cập nhật nhóm cho ${ids.length} profile.`,
          `Updated group for ${ids.length} profile${ids.length > 1 ? 's' : ''}.`
        ),
        'info'
      );
    } catch (err) {
      onMessage(
        t(
          `Lỗi cập nhật nhóm: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to update group: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setBatchGroupSaving(false);
    }
  };

  const handleBatchSetVersion = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (isMixedBatchEngines) {
      onMessage(
        t(
          'Không thể đổi phiên bản hàng loạt cho các profile khác engine. Hãy chọn các profile cùng engine (Camoucat hoặc Camouwolf).',
          'Cannot batch-change version across mixed browser engines. Select profiles using a single engine (Camoucat or Camouwolf).'
        ),
        'warning'
      );
      return;
    }
    setBatchVersionSaving(true);
    try {
      await request<null>('profile.set_version', { ids, browser_version: batchVersionId });
      setBatchVersionOpen(false);
      await onRefresh();
      onMessage(
        t(
          `Đã cập nhật phiên bản trình duyệt cho ${ids.length} profile.`,
          `Updated browser version for ${ids.length} profile${ids.length > 1 ? 's' : ''}.`
        ),
        'info'
      );
    } catch (err) {
      onMessage(
        t(
          `Lỗi đổi phiên bản: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to change version: ${err instanceof Error ? err.message : String(err)}`
        ),
        'error'
      );
    } finally {
      setBatchVersionSaving(false);
    }
  };

  const maxRunning = snapshot.settings.max_running || 4;
  const totalCount = snapshot.profiles.length;
  const selectedCount = selectedIds.size;

  return (
    <div className="cm-page">
      {/* 1. Top Bar */}
      <div className="cm-topbar">
        <div className="cm-topbar-left">
          <h1 className="cm-topbar-title">{t(`Tất cả ${totalCount}`, `All ${totalCount}`)}</h1>
          <span className="cm-pill-counter">
            {t('Đang chạy: ', 'Running: ')}{globalRunningCount}/{maxRunning}
          </span>
        </div>

        <div className="cm-topbar-actions">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('Tìm kiếm profile...', 'Search profiles...')}
            aria-label={t('Tìm kiếm profile', 'Search profiles')}
            style={{ width: 220 }}
          />
          <Button variant="secondary" onClick={() => setHelpOpen(true)}>
            {t('Trợ giúp', 'Help')}
          </Button>
          <Button variant="secondary" onClick={() => onRefresh()}>
            {t('Làm mới', 'Refresh')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => setRestoreOpen(true)}
          >
            {t('Nhập sao lưu', 'Import backup')}
          </Button>
          <Button variant="primary" onClick={() => setEditorState({ open: true, profile: null })}>
            {t('Tạo mới', 'New profile')}
          </Button>
        </div>
      </div>

      {/* 2. Sub Bar */}
      <div className="cm-subbar">
        <div className="cm-subbar-left">
          <Button
            variant="secondary"
            size="sm"
            active={showFilters}
            onClick={() => setShowFilters((v) => !v)}
          >
            {t('Bộ lọc', 'Filters')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={filteredProfiles.length === 0}
            onClick={handleToggleSelectAll}
          >
            {isAllSelected
              ? t('Bỏ chọn tất cả', 'Deselect all')
              : t('Chọn tất cả', 'Select all')}
          </Button>
          <span className="cm-muted-text">
            {t(`${filteredProfiles.length} trên ${totalCount} dòng`, `${filteredProfiles.length} of ${totalCount} rows`)}
          </span>

          {selectedCount > 0 ? (
            <div className="cm-row" style={{ marginLeft: 8, flexWrap: 'wrap' }}>
              <strong>{t(`Đã chọn: ${selectedCount}`, `Selected: ${selectedCount}`)}</strong>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => launchProfiles(Array.from(selectedIds), false)}
              >
                {t('Khởi chạy', 'Launch')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => launchProfiles(Array.from(selectedIds), true)}
              >
                {t('Chạy Headless', 'Launch Headless')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => stopProfiles(Array.from(selectedIds))}
              >
                {t('Dừng', 'Stop')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => {
                  setBatchProxyId('');
                  setBatchProxyAuto(false);
                  setBatchProxyOpen(true);
                }}
              >
                {t('Gán proxy', 'Assign proxy')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => {
                  setBatchVersionId(batchCompatibleVersions[0]?.id || '');
                  setBatchVersionOpen(true);
                }}
              >
                {t('Đổi phiên bản', 'Change version')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => {
                  setBatchGroupText('');
                  setBatchGroupOpen(true);
                }}
              >
                {t('Đổi nhóm', 'Change group')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => {
                  setBatchTagsText('');
                  setBatchTagsOpen(true);
                }}
              >
                {t('Gán nhãn', 'Assign tags')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction}
                onClick={() => openBackupModal(Array.from(selectedIds))}
              >
                {t('Sao lưu', 'Back up')}
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busyAction}
                onClick={() => setDeleteIds(Array.from(selectedIds))}
              >
                {t('Xóa', 'Delete')}
              </Button>
            </div>
          ) : null}
        </div>

        <div className="cm-subbar-right">
          <select
            aria-label={t('Sắp xếp profile', 'Sort profiles')}
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
          >
            <option value="name_asc">{t('Tên (A-Z)', 'Name (A-Z)')}</option>
            <option value="name_desc">{t('Tên (Z-A)', 'Name (Z-A)')}</option>
            <option value="newest">{t('Mới nhất', 'Newest')}</option>
            <option value="oldest">{t('Cũ nhất', 'Oldest')}</option>
          </select>

        </div>
      </div>

      {/* 3. Collapsible Filter Panel */}
      {showFilters ? (
        <div className="cm-filter-panel">
          <div className="cm-filter-item">
            <label htmlFor="filter-group">{t('Nhóm:', 'Group:')}</label>
            <select
              id="filter-group"
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
            >
              <option value="ALL">{t('Tất cả nhóm', 'All groups')}</option>
              {availableGroups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>

          <div className="cm-filter-item">
            <label htmlFor="filter-tag">{t('Thẻ:', 'Tag:')}</label>
            <input
              id="filter-tag"
              type="text"
              list="filter-tag-options"
              value={tagFilterInput}
              onChange={(e) => setTagFilterInput(e.target.value)}
              placeholder={t('Lọc thẻ...', 'Filter tags...')}
              style={{ width: 150 }}
            />
            <datalist id="filter-tag-options">
              {availableTags.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
          </div>

          <div className="cm-filter-item">
            <label htmlFor="filter-status">{t('Trạng thái:', 'Status:')}</label>
            <select
              id="filter-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">{t('Tất cả trạng thái', 'All statuses')}</option>
              <option value="running">{t('Đang chạy', 'Running')}</option>
              <option value="stopped">{t('Đã dừng', 'Stopped')}</option>
              <option value="error">{t('Lỗi', 'Error')}</option>
            </select>
          </div>

          <div className="cm-filter-item">
            <label htmlFor="filter-engine">{t('Engine:', 'Engine:')}</label>
            <select
              id="filter-engine"
              value={engineFilter}
              onChange={(e) => setEngineFilter(e.target.value as 'ALL' | BrowserEngine)}
            >
              <option value="ALL">{t('Tất cả Engine', 'All engines')}</option>
              <option value="camoucat">Camoucat</option>
              <option value="camouwolf">Camouwolf</option>
            </select>
          </div>

          <div className="cm-filter-item">
            <label htmlFor="filter-proxy">{t('Proxy:', 'Proxy:')}</label>
            <select
              id="filter-proxy"
              value={proxyFilter}
              onChange={(e) => setProxyFilter(e.target.value)}
            >
              <option value="ALL">{t('Tất cả proxy', 'All proxies')}</option>
              <option value="with_proxy">{t('Có proxy', 'With proxy')}</option>
              <option value="direct">{t('Trực tiếp', 'Direct')}</option>
            </select>
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearchInput('');
              setDebouncedSearch('');
              setTagFilterInput('');
              setDebouncedTagFilter('');
              setGroupFilter('ALL');
              setStatusFilter('ALL');
              setEngineFilter('ALL');
              setProxyFilter('ALL');
            }}
          >
            {t('Đặt lại', 'Reset')}
          </Button>
        </div>
      ) : null}

      {/* 4. Virtualized Table or Empty State */}
      <div className="cm-content">
        {totalCount === 0 ? (
          <EmptyState
            title={t('Chưa có profile nào', 'No profiles yet')}
            description={t(
              'Tạo profile đầu tiên hoặc nhập bản sao lưu từ máy khác để bắt đầu.',
              'Create your first profile or import a backup from another computer to get started.'
            )}
            actionLabel={t('Tạo profile', 'Create profile')}
            onAction={() => setEditorState({ open: true, profile: null })}
            secondaryLabel={t('Nhập bản sao lưu', 'Import backup')}
            onSecondaryAction={() => setRestoreOpen(true)}
          />
        ) : (
          <>
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <VirtualTable
                key={safePage}
                rows={pagedProfiles}
                rowKey={(r) => r.id}
                columns={columns}
                rowHeight={44}
                selectedKeys={selectedIds}
                onRowDoubleClick={openEditModal}
                onRowContextMenu={(row, e) => {
                  e.preventDefault();
                  setRowMenu({
                    profileId: row.id,
                    x: Math.max(8, Math.min(e.clientX, window.innerWidth - 230)),
                    y: Math.max(8, Math.min(e.clientY, window.innerHeight - 280)),
                  });
                }}
              />
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 16px',
                borderTop: '1px solid var(--border)',
                backgroundColor: 'var(--bg-main)',
                fontSize: 12,
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div className="cm-row" style={{ gap: 8 }}>
                <span className="cm-muted-text">
                  {filteredProfiles.length === 0
                    ? t('0 profile', '0 profiles')
                    : pageSize <= 0
                      ? t(`Hiển thị tất cả ${filteredProfiles.length} profile`, `Showing all ${filteredProfiles.length} profiles`)
                      : t(
                          `Hiển thị ${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, filteredProfiles.length)} / ${filteredProfiles.length} profile`,
                          `Showing ${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, filteredProfiles.length)} of ${filteredProfiles.length} profiles`
                        )}
                </span>
                <select
                  aria-label={t('Số profile mỗi trang', 'Profiles per page')}
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  style={{ padding: '2px 6px', fontSize: 12 }}
                >
                  <option value={25}>25 / {t('trang', 'page')}</option>
                  <option value={50}>50 / {t('trang', 'page')}</option>
                  <option value={100}>100 / {t('trang', 'page')}</option>
                  <option value={200}>200 / {t('trang', 'page')}</option>
                  <option value={0}>{t('Tất cả', 'All')}</option>
                </select>
              </div>
              {pageSize > 0 && totalPages > 1 ? (
                <div className="cm-row" style={{ gap: 6 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                    aria-label={t('Trang trước', 'Previous page')}
                  >
                    ‹
                  </Button>
                  <span className="cm-muted-text" style={{ minWidth: 72, textAlign: 'center' }}>
                    {t(`Trang ${safePage} / ${totalPages}`, `Page ${safePage} / ${totalPages}`)}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safePage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    aria-label={t('Trang sau', 'Next page')}
                  >
                    ›
                  </Button>
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>


      {/* Inline Row Tags Picker Popover */}
      {tagPopover && profileMap.get(tagPopover.profileId) ? (
        <>
          <div
            className="cm-menu-backdrop"
            onClick={() => setTagPopover(null)}
          />
          <div
            className="cm-menu"
            style={{ left: tagPopover.x, top: tagPopover.y, width: 280, padding: 10, gap: 8 }}
            role="dialog"
            aria-label={t('Chọn hoặc tạo thẻ', 'Pick or add tags')}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setTagPopover(null);
              } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
                e.preventDefault();
                const p = profileMap.get(tagPopover.profileId);
                setTagPopover(null);
                if (p) void commitInlineEdit(p, 'tags', tagPopoverText);
              }
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
              {t('Chọn thẻ hoặc nhập mới:', 'Pick existing or type new tags:')}
            </div>
            <TagsSelector
              value={tagPopoverText}
              options={availableTags}
              onChange={setTagPopoverText}
              autoFocus
              placeholder={t('Nhập thẻ mới (cách bởi dấu phẩy)...', 'Type new tags (comma separated)...')}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 2 }}>
              <Button variant="ghost" size="sm" onClick={() => setTagPopover(null)}>
                {t('Hủy', 'Cancel')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  const p = profileMap.get(tagPopover.profileId);
                  setTagPopover(null);
                  if (p) void commitInlineEdit(p, 'tags', tagPopoverText);
                }}
              >
                {t('Lưu', 'Save')}
              </Button>
            </div>
          </div>
        </>
      ) : null}

      {/* Row Context / Action Menu */}
      {rowMenu && activeMenuProfile ? (
        <>
          <div className="cm-menu-backdrop" onClick={() => setRowMenu(null)} />
          <div className="cm-menu" style={{ left: rowMenu.x, top: rowMenu.y }} role="menu">
            {activeMenuProfile.state === 'running' ? (
              <button
                type="button"
                className="cm-menu-item cm-menu-item-danger"
                disabled={busyAction}
                onClick={() => {
                  const id = activeMenuProfile.id;
                  setRowMenu(null);
                  stopProfiles([id]);
                }}
              >
                {t('Dừng hồ sơ', 'Stop profile')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="cm-menu-item"
                  disabled={busyAction || isTransitionState(activeMenuProfile.state)}
                  onClick={() => {
                    const id = activeMenuProfile.id;
                    setRowMenu(null);
                    launchProfiles([id], false);
                  }}
                >
                  {t('Khởi chạy bình thường', 'Launch normal')}
                </button>
                <button
                  type="button"
                  className="cm-menu-item"
                  disabled={busyAction || isTransitionState(activeMenuProfile.state)}
                  onClick={() => {
                    const id = activeMenuProfile.id;
                    setRowMenu(null);
                    launchProfiles([id], true);
                  }}
                >
                  {t('Khởi chạy không đầu (Headless)', 'Launch Headless')}
                </button>
              </>
            )}

            <div className="cm-menu-sep" />

            <button
              type="button"
              className="cm-menu-item"
              disabled={isActiveState(activeMenuProfile.state)}
              onClick={() => {
                const p = activeMenuProfile;
                setRowMenu(null);
                openEditModal(p);
              }}
            >
              {t('Chỉnh sửa cấu hình...', 'Edit configuration...')}
            </button>
            <button
              type="button"
              className="cm-menu-item"
              disabled={isTransitionState(activeMenuProfile.state)}
              onClick={() => {
                const p = activeMenuProfile;
                setRowMenu(null);
                openCloneModal(p);
              }}
            >
              {t('Nhân bản hồ sơ...', 'Duplicate profile...')}
            </button>
            <button
              type="button"
              className="cm-menu-item"
              disabled={isTransitionState(activeMenuProfile.state)}
              onClick={() => {
                const p = activeMenuProfile;
                setRowMenu(null);
                openFingerprintModal(p);
              }}
            >
              {t('Xem & Tái tạo Fingerprint...', 'View & Regenerate Fingerprint...')}
            </button>

            <div className="cm-menu-sep" />

            <button
              type="button"
              className="cm-menu-item"
              disabled={isActiveState(activeMenuProfile.state)}
              onClick={() => {
                const id = activeMenuProfile.id;
                setRowMenu(null);
                openBackupModal([id]);
              }}
            >
              {t('Sao lưu hồ sơ này...', 'Back up this profile...')}
            </button>
            <button
              type="button"
              className="cm-menu-item cm-menu-item-danger"
              disabled={isActiveState(activeMenuProfile.state)}
              onClick={() => {
                const id = activeMenuProfile.id;
                setRowMenu(null);
                setDeleteIds([id]);
              }}
            >
              {t('Xóa hồ sơ...', 'Delete profile...')}
            </button>
          </div>
        </>
      ) : null}

      {/* Profile Editor Modal */}
      {editorState.open ? (
        <ProfileEditor
          open={editorState.open}
          profile={editorState.profile}
          snapshot={snapshot}
          onClose={() => setEditorState({ open: false, profile: null })}
          onSaved={async () => {
            await onRefresh();
          }}
          onMessage={onMessage}
        />
      ) : null}

      {/* Clone Profile Dialog */}
      {cloneTarget ? (
        <Modal
          open={true}
          busy={cloning}
          title={t(`Nhân bản Profile: ${cloneTarget.name}`, `Duplicate Profile: ${cloneTarget.name}`)}
          onClose={() => setCloneTarget(null)}
          width={560}
          footer={
            <>
              <Button variant="secondary" onClick={() => setCloneTarget(null)} disabled={cloning}>
                {t('Hủy bỏ', 'Cancel')}
              </Button>
              <Button variant="primary" onClick={handleConfirmClone} loading={cloning}>
                {cloning ? t('Đang nhân bản...', 'Duplicating...') : t('Xác nhận nhân bản', 'Confirm clone')}
              </Button>
            </>
          }
        >
          <Field label={t('Tên cho profile mới:', 'Name for the new profile:')} htmlFor="clone-profile-name">
            <input
              id="clone-profile-name"
              type="text"
              value={cloneName}
              onChange={(e) => setCloneName(e.target.value)}
            />
          </Field>

          <div className="cm-card">
            <h4 className="cm-card-title">{t('Chọn phương thức nhân bản', 'Choose clone mode')}</h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, cursor: 'pointer' }}>
                <span className="cm-row">
                  <input
                    type="radio"
                    name="clone-mode"
                    checked={!cloneFull}
                    onChange={() => setCloneFull(false)}
                  />
                  <strong>{t('Nhân bản cấu hình (Khuyên dùng)', 'Clone configuration (Recommended)')}</strong>
                </span>
                <span className="cm-muted-text" style={{ marginLeft: 22 }}>
                  {t(
                    'Tạo profile mới cùng cấu hình proxy, nhóm, nhãn nhưng sinh Fingerprint mới và xóa cookie. Tránh trùng lặp danh tính hoặc bị phát hiện dùng chung tài khoản.',
                    'Creates a new profile with the same proxy, group, and tags, but generates a fresh fingerprint and clears cookies. Prevents identity collision or detection.'
                  )}
                </span>
              </label>

              <label
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  cursor: isActiveState(profileMap.get(cloneTarget.id)?.state || cloneTarget.state)
                    ? 'not-allowed'
                    : 'pointer',
                  opacity: isActiveState(profileMap.get(cloneTarget.id)?.state || cloneTarget.state)
                    ? 0.6
                    : 1,
                }}
              >
                <span className="cm-row">
                  <input
                    type="radio"
                    name="clone-mode"
                    checked={cloneFull}
                    disabled={isActiveState(profileMap.get(cloneTarget.id)?.state || cloneTarget.state)}
                    onChange={() => setCloneFull(true)}
                  />
                  <strong>{t('Sao chép toàn bộ dữ liệu & phiên', 'Full copy of data & session')}</strong>
                </span>
                <span className="cm-muted-text" style={{ marginLeft: 22 }}>
                  {isActiveState(profileMap.get(cloneTarget.id)?.state || cloneTarget.state)
                    ? t(
                        'Hồ sơ gốc đang chạy. Hãy đóng hồ sơ gốc trước nếu muốn sao chép toàn bộ dữ liệu & phiên.',
                        'The source profile is currently running. Stop it first to perform a full copy of data & session.'
                      )
                    : t(
                        'Giữ nguyên fingerprint và sao chép toàn bộ cookie, phiên duyệt web, tiện ích mở rộng. Yêu cầu hồ sơ gốc phải đang đóng hoàn toàn.',
                        'Keeps identical fingerprint and copies all cookies, browsing sessions, and extensions. Requires the original profile to be completely closed.'
                      )}
                </span>
              </label>
            </div>
          </div>
        </Modal>
      ) : null}

      {/* Fingerprint Viewer & Regenerate Dialog */}
      {fpTarget ? (
        <Modal
          open={true}
          busy={fpRegenerating}
          title={t(`Fingerprint: ${fpTarget.name}`, `Fingerprint: ${fpTarget.name}`)}
          onClose={() => {
            fpReqRef.current += 1;
            setFpTarget(null);
            setFpConfirmRegen(false);
          }}
          width={650}
          footer={
            <div style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center' }}>
              <Button
                variant="danger"
                disabled={
                  fpLoading ||
                  fpRegenerating ||
                  isActiveState(profileMap.get(fpTarget.id)?.state || fpTarget.state)
                }
                title={
                  isActiveState(profileMap.get(fpTarget.id)?.state || fpTarget.state)
                    ? t('Đóng hồ sơ trước khi tái tạo fingerprint', 'Stop the profile before regenerating its fingerprint')
                    : undefined
                }
                onClick={() => setFpConfirmRegen(true)}
              >
                {fpRegenerating ? t('Đang tái tạo...', 'Regenerating...') : t('Tái tạo Fingerprint mới', 'Regenerate new Fingerprint')}
              </Button>
              <Button
                variant="secondary"
                disabled={fpRegenerating}
                onClick={() => {
                  fpReqRef.current += 1;
                  setFpTarget(null);
                  setFpConfirmRegen(false);
                }}
              >
                {t('Đóng', 'Close')}
              </Button>
            </div>
          }
        >
          <div className="cm-banner cm-banner-info" style={{ marginBottom: 12 }}>
            <strong>{t('Fingerprint danh tính ổn định:', 'Stable identity fingerprint:')}</strong>{' '}
            {t(
              'Cấu hình fingerprint được sinh cố định theo từng profile và không tự thay đổi khi đổi IP hay khởi chạy lại. Điều này giúp duy trì phiên đăng nhập và tránh bị website nghi ngờ là thiết bị mới.',
              'Fingerprint config is fixed per profile and does not automatically change on IP change or restart. This maintains login sessions and prevents websites from suspecting a new device.'
            )}
          </div>

          {fpConfirmRegen ? (
            <div className="cm-banner cm-banner-danger" style={{ marginBottom: 12 }}>
              <div style={{ marginBottom: 8 }}>
                <strong>{t('CẢNH BÁO:', 'WARNING:')}</strong>{' '}
                {t(
                  'Việc tái tạo fingerprint sẽ thay đổi hoàn toàn danh tính thiết bị phần cứng, canvas, WebGL và user-agent của profile này. Các website bạn đã đăng nhập có thể coi đây là thiết bị lạ. Bạn có chắc chắn muốn tạo mới fingerprint không?',
                  'Regenerating the fingerprint completely changes the hardware identity, canvas, WebGL, and user-agent of this profile. Logged-in websites may treat this as an unfamiliar device. Are you sure you want to regenerate the fingerprint?'
                )}
              </div>
              <div className="cm-row">
                <Button variant="danger" size="sm" loading={fpRegenerating} onClick={handleRegenerateFingerprint}>
                  {t('Xác nhận tạo mới', 'Confirm regenerate')}
                </Button>
                <Button variant="secondary" size="sm" disabled={fpRegenerating} onClick={() => setFpConfirmRegen(false)}>
                  {t('Hủy', 'Cancel')}
                </Button>
              </div>
            </div>
          ) : null}

          <Field label={t('Chi tiết thông số Fingerprint JSON:', 'Fingerprint JSON parameters:')}>
            <pre className="cm-code">
              {fpLoading
                ? t('Đang tải thông số fingerprint...', 'Loading fingerprint parameters...')
                : fpTarget.fingerprint && Object.keys(fpTarget.fingerprint).length > 0
                  ? JSON.stringify(fpTarget.fingerprint, null, 2)
                  : t('Chưa khởi tạo fingerprint', 'Fingerprint not initialized')}
            </pre>
          </Field>
        </Modal>
      ) : null}

      {/* Named Delete Confirmation Dialog */}
      {deleteIds ? (
        <ConfirmDialog
          open={true}
          title={t('Xác nhận xóa profile', 'Confirm delete profile')}
          message={t(
            'CẢNH BÁO: Dữ liệu sẽ bị xóa vĩnh viễn!\nToàn bộ dữ liệu duyệt web, cookie, lịch sử và tiện ích mở rộng của các profile sau sẽ bị xóa hoàn toàn khỏi máy tính:',
            'WARNING: Data will be permanently deleted!\nAll browsing data, cookies, history, and extensions of the following profiles will be completely removed from the computer:'
          )}
          confirmText={deleting ? t('Đang xóa...', 'Deleting...') : t('Xác nhận xóa', 'Confirm delete')}
          cancelText={t('Hủy bỏ', 'Cancel')}
          variant="danger"
          loading={deleting}
          onConfirm={handleConfirmDelete}
          onCancel={() => {
            if (!deleting) setDeleteIds(null);
          }}
        >
          <div className="cm-list-box">
            {deleteIds.map((id) => {
              const p = profileMap.get(id);
              return (
                <div key={id} className="cm-list-item">
                  <span>{p ? p.name : id}</span>
                  <span className="cm-muted-text">{id.slice(0, 8)}</span>
                </div>
              );
            })}
          </div>
        </ConfirmDialog>
      ) : null}

      {/* Batch Assign Proxy Dialog */}
      {batchProxyOpen ? (
        <Modal
          open={true}
          busy={batchProxySaving}
          title={t('Gán Proxy hàng loạt', 'Batch Assign Proxy')}
          onClose={() => setBatchProxyOpen(false)}
          width={440}
          footer={
            <>
              <Button variant="secondary" onClick={() => setBatchProxyOpen(false)} disabled={batchProxySaving}>
                {t('Hủy bỏ', 'Cancel')}
              </Button>
              <Button variant="primary" onClick={batchProxyAuto ? handleBatchDistributeProxy : handleBatchAssignProxy} loading={batchProxySaving}>
                {batchProxyAuto ? t('Tự động chia proxy', 'Auto-assign proxies') : t('Xác nhận gán', 'Confirm assign')}
              </Button>
            </>
          }
        >
          <div style={{ marginBottom: 12 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
              <input
                type="checkbox"
                className="cm-checkbox"
                checked={batchProxyAuto}
                onChange={(e) => setBatchProxyAuto(e.target.checked)}
              />
              {t(
                'Tự động gán: mỗi profile một proxy đang bật trong kho (hết proxy thì dùng lại và báo proxy nào trùng)',
                'Auto-assign: one enabled proxy per profile (reuses when the pool runs out and reports which proxies repeat)'
              )}
            </label>
          </div>
          <Field
            label={t(
              `Chọn proxy để gán cho ${selectedIds.size} profile đã chọn:`,
              `Select proxy to assign to ${selectedIds.size} selected profile${selectedIds.size > 1 ? 's' : ''}:`
            )}
            htmlFor="batch-proxy-select"
          >
            <select
              id="batch-proxy-select"
              value={batchProxyId}
              disabled={batchProxyAuto}
              onChange={(e) => setBatchProxyId(e.target.value)}
            >
              <option value="">{t('Không dùng proxy (Trực tiếp)', 'No proxy (Direct connection)')}</option>
              {snapshot.proxies.map((px) => (
                <option key={px.id} value={px.id}>
                  {px.name || px.id} ({maskServerString(px.server)})
                  {px.enabled === false ? ` [${t('Đang tắt', 'Disabled')}]` : ''}
                </option>
              ))}
            </select>
          </Field>
        </Modal>
      ) : null}

      {/* Batch Change Browser Version Dialog */}
      {batchVersionOpen ? (
        <Modal
          open={true}
          busy={batchVersionSaving}
          title={t('Đổi phiên bản trình duyệt hàng loạt', 'Batch Change Browser Version')}
          onClose={() => setBatchVersionOpen(false)}
          width={460}
          footer={
            <>
              <Button variant="secondary" onClick={() => setBatchVersionOpen(false)} disabled={batchVersionSaving}>
                {t('Hủy bỏ', 'Cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={handleBatchSetVersion}
                loading={batchVersionSaving}
                disabled={isMixedBatchEngines || batchVersionSaving}
              >
                {t('Lưu phiên bản', 'Save version')}
              </Button>
            </>
          }
        >
          {isMixedBatchEngines ? (
            <div className="cm-banner cm-banner-danger" style={{ marginBottom: 12 }}>
              {t(
                'Các hồ sơ đang chọn sử dụng nhiều Engine khác nhau (Camoucat và Camouwolf). Vui lòng chỉ chọn các hồ sơ cùng một Engine để đổi phiên bản hàng loạt.',
                'Selected profiles use mixed browser engines (Camoucat and Camouwolf). Please select profiles of a single engine to batch-change their version.'
              )}
            </div>
          ) : null}

          <Field
            label={t(
              `Chọn phiên bản ${batchTargetEngine ? engineLabel(batchTargetEngine) : ''} cho ${selectedIds.size} profile đã chọn:`,
              `Select ${batchTargetEngine ? engineLabel(batchTargetEngine) : 'browser'} version for ${selectedIds.size} selected profile${selectedIds.size > 1 ? 's' : ''}:`
            )}
            htmlFor="batch-version-select"
          >
            <select
              id="batch-version-select"
              value={batchVersionId}
              disabled={isMixedBatchEngines}
              onChange={(e) => setBatchVersionId(e.target.value)}
            >
              <option value="">{t('Mặc định hệ thống', 'System default')}</option>
              {batchCompatibleVersions.map((v) => (
                <option key={v.id} value={v.id}>
                  {formatVersionLabel(v.name || v.id) || v.id} {v.id && v.name && v.name !== v.id ? `(${v.id})` : ''}
                </option>
              ))}
            </select>
          </Field>
          <div className="cm-banner cm-banner-warning" style={{ marginTop: 12 }}>
            {t(
              'Lưu ý: Thay đổi phiên bản trình duyệt có thể cập nhật User-Agent đối với các website đã truy cập.',
              'Note: Changing the browser version may update User-Agent for previously visited websites.'
            )}
          </div>
        </Modal>
      ) : null}

      {/* Batch Set Group Dialog */}
      {batchGroupOpen ? (
        <Modal
          open={true}
          busy={batchGroupSaving}
          title={t('Đổi Nhóm hàng loạt', 'Batch Change Group')}
          onClose={() => setBatchGroupOpen(false)}
          width={440}
          footer={
            <>
              <Button variant="secondary" onClick={() => setBatchGroupOpen(false)} disabled={batchGroupSaving}>
                {t('Hủy bỏ', 'Cancel')}
              </Button>
              <Button variant="primary" onClick={handleBatchSetGroup} loading={batchGroupSaving}>
                {t('Lưu nhóm', 'Save group')}
              </Button>
            </>
          }
        >
          <Field
            label={t(
              `Chọn hoặc tạo nhóm mới cho ${selectedIds.size} profile:`,
              `Choose or create a group for ${selectedIds.size} selected profile${selectedIds.size > 1 ? 's' : ''}:`
            )}
            htmlFor="batch-group-input"
          >
            <GroupSelector
              id="batch-group-input"
              value={batchGroupText}
              options={availableGroups}
              onChange={setBatchGroupText}
              placeholder={t('Nhập tên nhóm mới...', 'Enter new group name...')}
            />
          </Field>
        </Modal>
      ) : null}

      {/* Batch Set Tags Dialog */}
      {batchTagsOpen ? (
        <Modal
          open={true}
          busy={batchTagsSaving}
          title={t('Gán Thẻ (Tags) hàng loạt', 'Batch Assign Tags')}
          onClose={() => setBatchTagsOpen(false)}
          width={440}
          footer={
            <>
              <Button variant="secondary" onClick={() => setBatchTagsOpen(false)} disabled={batchTagsSaving}>
                {t('Hủy bỏ', 'Cancel')}
              </Button>
              <Button variant="primary" onClick={handleBatchSetTags} loading={batchTagsSaving}>
                {t('Lưu thẻ', 'Save tags')}
              </Button>
            </>
          }
        >
          <Field
            label={t(
              `Chọn thẻ sẵn có hoặc nhập thêm (cách bởi dấu phẩy) cho ${selectedIds.size} profile:`,
              `Pick existing tags or type new ones (comma separated) for ${selectedIds.size} selected profile${selectedIds.size > 1 ? 's' : ''}:`
            )}
            htmlFor="batch-tags-input"
          >
            <TagsSelector
              id="batch-tags-input"
              value={batchTagsText}
              options={availableTags}
              onChange={setBatchTagsText}
              placeholder={t('Ví dụ: clone, shop1, test...', 'e.g. clone, shop1, test...')}
            />
          </Field>
        </Modal>
      ) : null}

      {/* Backup Create Dialog */}
      {backupModalIds ? (
        <BackupCreateModal
          profiles={snapshot.profiles}
          initialSelectedIds={backupModalIds}
          onClose={() => setBackupModalIds(null)}
          onCreated={async () => {
            setBackupModalIds(null);
            await onRefresh();
            if (onNavigate) onNavigate('backups');
          }}
          onMessage={onMessage}
        />
      ) : null}

      {/* Backup Inspect & Restore Dialog */}
      {restoreOpen ? (
        <BackupInspectRestoreModal
          mode="restore"
          onClose={() => setRestoreOpen(false)}
          onRestored={async () => {
            setRestoreOpen(false);
            await onRefresh();
          }}
          onMessage={onMessage}
        />
      ) : null}

      {/* Quick Help Dialog */}
      {helpOpen ? (
        <Modal
          open={true}
          title={t('CamouManager - Hướng dẫn nhanh', 'CamouManager - Quick Help')}
          onClose={() => setHelpOpen(false)}
          width={600}
          footer={
            <Button variant="primary" onClick={() => setHelpOpen(false)}>
              {t('Đóng', 'Close')}
            </Button>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p style={{ margin: 0 }}>
              <strong>{t('Bắt đầu:', 'Getting started:')}</strong>{' '}
              {t(
                'Vào Cài đặt - Phiên bản, kiểm tra và cài Camoucat hoặc Camouwolf trước khi chạy profile.',
                'Go to Settings - Versions, check and install Camoucat or Camouwolf before launching profiles.'
              )}
            </p>
            <div>
              <strong>{t('Các tính năng chính:', 'Key features:')}</strong>
              <ul style={{ margin: '6px 0', paddingLeft: 20 }}>
                <li>{t('Fingerprint ổn định: Cố định theo profile, không tự đổi khi khởi động lại.', 'Stable fingerprint: Fixed per profile, does not change on restart.')}</li>
                <li>
                  {t(
                    'Nhân bản profile: Lựa chọn giữa Nhân bản cấu hình (sinh fingerprint mới, xóa cookie) và Sao chép toàn bộ phiên (giữ nguyên fingerprint).',
                    'Profile cloning: Choose between Clone configuration (fresh fingerprint, clear cookies) and Full copy (keeps fingerprint & sessions).'
                  )}
                </li>
                <li>{t('Proxy an toàn: Kết nối fail-closed, không rò rỉ IP thật nếu proxy gặp sự cố.', 'Safe proxy: Fail-closed connection, no real IP leaks if proxy fails.')}</li>
                <li>{t('Sao lưu & Khôi phục: Đóng gói dữ liệu trình duyệt, mã hóa AES-GCM với mật khẩu.', 'Backup & Restore: Package browser data, AES-GCM encrypted with password.')}</li>
                <li>{t('Quản lý phiên bản: Ghim phiên bản Camoucat / Camouwolf độc lập cho từng profile.', 'Version management: Pin Camoucat / Camouwolf versions independently per profile.')}</li>
                <li>{t('Cập nhật dữ liệu fingerprint không thay đổi fingerprint đã lưu của profile cũ.', 'Updating fingerprint dataset does not alter existing profiles.')}</li>
              </ul>
            </div>
            <p style={{ margin: 0 }}>
              <strong>{t('Chuyển máy:', 'Migration:')}</strong>{' '}
              {t(
                'Đóng profile, tạo bản sao lưu có mật khẩu, chuyển file sang máy mới, cài đúng phiên bản trình duyệt đã ghim rồi khôi phục. Bản sao lưu không chứa browser binary.',
                'Close profiles, create password-protected backup, move file to new machine, install matching pinned browser version, then restore. Backups do not contain browser binaries.'
              )}
            </p>
            <p style={{ margin: 0 }}>
              <strong>{t('Sao lưu tự động:', 'Automatic backup:')}</strong>{' '}
              {t(
                'Chỉ chạy khi manager đang mở, bỏ qua profile đang chạy. Mật khẩu tự động chỉ giữ trong phiên ứng dụng và phải nhập lại sau khi mở lại manager.',
                'Only runs while manager is open, skips running profiles. Auto-backup password is only kept in the session memory and must be re-entered upon restart.'
              )}
            </p>
            <div className="cm-banner cm-banner-info">
              <div>
                <strong>{t('Thư mục dữ liệu:', 'Data directory:')}</strong> {snapshot.root}
              </div>
              <div>
                {t(
                  'Dữ liệu được giữ lại khi gỡ ứng dụng. Không chia sẻ backup hoặc thư mục profile vì chứa cookie và phiên đăng nhập.',
                  'Data is retained when uninstalling. Do not share backups or profile directories as they contain cookies and login sessions.'
                )}
              </div>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
