import React, { useEffect, useMemo, useRef, useState } from 'react';
import { openPath, request } from './api';
import { Button, Field, GroupSelector, Modal, TagsSelector } from './components';
import { useI18n } from './i18n';
import type {
  AppSnapshot,
  BrowserEngine,
  Location,
  MessageLevel,
  Profile,
  ProxyCheck,
} from './types';
import {
  engineLabel,
  extractGroupsAndTags,
  formatVersionLabel,
  maskServerString,
  validateBrowserUrl,
} from './utils';

const SCREEN_RESOLUTION_PRESETS = [
  '1920x1080',
  '1366x768',
  '1536x864',
  '1440x900',
  '1600x900',
  '2560x1440',
];

export interface ProfileEditorProps {
  open?: boolean;
  profile: Profile | null;
  snapshot: AppSnapshot;
  onClose: () => void;
  onSaved: (saved: Profile) => Promise<void> | void;
  onMessage: (message: string, level?: MessageLevel) => void;
}

type ProxyMode = 'default' | 'direct' | 'specific' | 'auto';
type EditorTab = 'general' | 'proxy' | 'location' | 'startup' | 'extensions';

export default function ProfileEditor({
  open = true,
  profile,
  snapshot,
  onClose,
  onSaved,
  onMessage,
}: ProfileEditorProps) {
  const { t, locale } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const [activeTab, setActiveTab] = useState<EditorTab>('general');
  const [savedProfile, setSavedProfile] = useState<Profile | null>(profile);
  const [loadingFull, setLoadingFull] = useState(false);

  // Tab 1: General
  const [name, setName] = useState('');
  const [engine, setEngine] = useState<BrowserEngine>(snapshot.settings?.default_engine || 'camoucat');
  const [group, setGroup] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [os, setOs] = useState('windows');
  const [browserVersion, setBrowserVersion] = useState('');
  const [screenResolution, setScreenResolution] = useState('');
  const [usePreset, setUsePreset] = useState(true);
  const [note, setNote] = useState('');
  const [searchEngine, setSearchEngine] = useState('');
  const [versionNotice, setVersionNotice] = useState(false);

  const { groups: availableGroups, tags: availableTags } = useMemo(
    () => extractGroupsAndTags(snapshot.profiles, locale),
    [snapshot.profiles, locale]
  );
  // Tab 2: Proxy & Network
  const [proxyMode, setProxyMode] = useState<ProxyMode>('default');
  const [selectedProxyId, setSelectedProxyId] = useState('');
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{ ok: boolean; vi: string; en: string } | null>(null);

  // Tab 3: Location & GeoIP
  const [locIp, setLocIp] = useState('');
  const [locCountry, setLocCountry] = useState('');
  const [locTimezone, setLocTimezone] = useState('');
  const [locLocale, setLocLocale] = useState('');
  const [locLat, setLocLat] = useState('');
  const [locLng, setLocLng] = useState('');
  const [locLocked, setLocLocked] = useState(false);
  const [detectingLoc, setDetectingLoc] = useState(false);

  // Tab 4: Startup URLs & Bookmarks
  const [startupUrls, setStartupUrls] = useState<string[]>([]);
  const [newStartupUrl, setNewStartupUrl] = useState('');
  const [bookmarks, setBookmarks] = useState<{ title: string; url: string }[]>([]);
  const [newBmTitle, setNewBmTitle] = useState('');
  const [newBmUrl, setNewBmUrl] = useState('');

  // Tab 5: Extensions
  const [extensions, setExtensions] = useState<string[]>([]);
  const extensionsRef = useRef<string[]>(extensions);
  extensionsRef.current = extensions;
  const [disabledSharedExtensions, setDisabledSharedExtensions] = useState<string[]>([]);
  const [busyExt, setBusyExt] = useState(false);

  const [saving, setSaving] = useState(false);

  const populateFromProfile = (p: Profile) => {
    const nextEngine: BrowserEngine = p.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
    setSavedProfile(p);
    setName(p.name || '');
    setEngine(nextEngine);
    setGroup(p.group || '');
    setTagsText((p.tags || []).join(', '));
    setOs(nextEngine === 'camouwolf' ? 'windows' : p.os || 'windows');
    setBrowserVersion(p.browser_version || '');
    setScreenResolution(p.fingerprint_meta?.screen || '');
    setUsePreset(Boolean(p.fingerprint_meta?.use_preset));
    setNote(p.note || '');
    setSearchEngine(p.search_engine || '');
    setVersionNotice(false);

    if (p.proxy_id) {
      setProxyMode('specific');
      setSelectedProxyId(p.proxy_id);
    } else {
      setProxyMode('direct');
      setSelectedProxyId(snapshot.proxies[0]?.id || '');
    }
    setProxyTestResult(null);

    const loc = p.location || {};
    setLocIp(loc.ip || '');
    setLocCountry(loc.country || '');
    setLocTimezone(loc.timezone || '');
    setLocLocale(loc.locale || '');
    setLocLat(loc.latitude !== undefined && loc.latitude !== null ? String(loc.latitude) : '');
    setLocLng(loc.longitude !== undefined && loc.longitude !== null ? String(loc.longitude) : '');
    setLocLocked(Boolean(loc.locked));

    setStartupUrls([...(p.startup_urls || [])]);
    setNewStartupUrl('');
    setBookmarks((p.bookmarks || []).map((b) => ({ title: b.title || '', url: b.url || '' })));
    setNewBmTitle('');
    setNewBmUrl('');
    const nextExts = [...(p.extensions || [])];
    extensionsRef.current = nextExts;
    setExtensions(nextExts);
    setDisabledSharedExtensions([...(p.disabled_shared_extensions || [])]);
  };

  useEffect(() => {
    if (!open) {
      setLoadingFull(false);
      return;
    }
    setActiveTab('general');
    if (!profile) {
      setLoadingFull(false);
      setSavedProfile(null);
      setName('');
      setEngine(snapshot.settings?.default_engine || 'camoucat');
      setGroup('');
      setTagsText('');
      setOs('windows');
      setBrowserVersion('');
      setScreenResolution('');
      setUsePreset(true);
      setNote('');
      setSearchEngine('');
      setVersionNotice(false);
      setProxyMode('default');
      setSelectedProxyId(snapshot.proxies[0]?.id || '');
      setProxyTestResult(null);
      setLocIp('');
      setLocCountry('');
      setLocTimezone('');
      setLocLocale('');
      setLocLat('');
      setLocLng('');
      setLocLocked(false);
      setStartupUrls([snapshot.settings?.default_startup_url || 'https://duckduckgo.com']);
      setNewStartupUrl('');
      setBookmarks([]);
      setNewBmTitle('');
      setNewBmUrl('');
      extensionsRef.current = [];
      setExtensions([]);
      setDisabledSharedExtensions([]);
      return;
    }

    populateFromProfile(profile);
    let cancelled = false;
    setLoadingFull(true);
    request<Profile>('profile.get', { id: profile.id })
      .then((full) => {
        if (!cancelled && full) {
          populateFromProfile(full);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onMessage(
            `${tRef.current('Không thể tải chi tiết profile: ', 'Failed to load profile details: ')}${err instanceof Error ? err.message : String(err)}`,
            'error'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFull(false);
      });

    const matchingSharedExtensions = useMemo(
    () => (snapshot.shared_extensions || []).filter((ext) => ext.engine === engine),
    [snapshot.shared_extensions, engine]
  );

  const activeSharedCount = useMemo(
    () =>
      matchingSharedExtensions.filter(
        (ext) => ext.enabled && !disabledSharedExtensions.includes(ext.id)
      ).length,
    [matchingSharedExtensions, disabledSharedExtensions]
  );

  const toggleProfileSharedExtension = (extId: string) => {
    setDisabledSharedExtensions((prev) =>
      prev.includes(extId) ? prev.filter((id) => id !== extId) : [...prev, extId]
    );
  };

  return () => {
      cancelled = true;
    };
  }, [open, profile?.id]);

  const matchingVersions = useMemo(
    () => snapshot.versions.filter((v) => (v.engine || 'camoucat') === engine),
    [snapshot.versions, engine]
  );

  const hasMissingPinnedVersion = Boolean(
    browserVersion && !matchingVersions.some((v) => v.id === browserVersion)
  );

  if (!open) return null;

  const isEdit = Boolean(savedProfile?.id);
  const isCamouwolf = engine === 'camouwolf';
  const savedEngine: BrowserEngine = savedProfile?.engine === 'camouwolf' ? 'camouwolf' : 'camoucat';
  const engineChanged = Boolean(isEdit && savedProfile && engine !== savedEngine);
  const fingerprintChanged = Boolean(
    isEdit &&
      savedProfile &&
      (engineChanged ||
        os !== (savedProfile.os || 'windows') ||
        screenResolution !== (savedProfile.fingerprint_meta?.screen || '') ||
        (!isCamouwolf && usePreset !== Boolean(savedProfile.fingerprint_meta?.use_preset)))
  );

  const resolveLeastUsedProxyId = (): string => {
    const enabledProxies = snapshot.proxies.filter((px) => px.enabled !== false);
    if (enabledProxies.length === 0) return '';
    const counts: Record<string, number> = {};
    for (const px of enabledProxies) counts[px.id] = 0;
    for (const prof of snapshot.profiles) {
      if (prof.id === savedProfile?.id) continue;
      if (prof.proxy_id && prof.proxy_id in counts) {
        counts[prof.proxy_id] += 1;
      }
    }
    let best = enabledProxies[0];
    for (const px of enabledProxies) {
      if (counts[px.id] < counts[best.id]) {
        best = px;
      }
    }
    return best.id;
  };

  const resolveEffectiveProxyId = (): string => {
    if (proxyMode === 'specific') return selectedProxyId;
    if (proxyMode === 'default') {
      if (!isEdit && snapshot.settings.auto_assign_proxy) {
        return resolveLeastUsedProxyId();
      }
      const defId = snapshot.settings.default_proxy_id || '';
      const defProxy = defId ? snapshot.proxies.find((px) => px.id === defId) : null;
      return defProxy && defProxy.enabled !== false ? defId : '';
    }
    if (proxyMode === 'auto') return resolveLeastUsedProxyId();
    return '';
  };

  const effectiveProxyId = resolveEffectiveProxyId();
  const proxy = effectiveProxyId ? snapshot.proxies.find((p) => p.id === effectiveProxyId) : null;
  const isProxyMismatch = Boolean(
    effectiveProxyId &&
      proxy?.last_check?.country &&
      locCountry &&
      proxy.last_check.country.trim().toUpperCase() !== locCountry.trim().toUpperCase()
  );

  const handleSyncProxyWithLocation = async () => {
    await handleDetectLocation();
  };

  const renderProxyMismatchWarning = () => {
    if (!isProxyMismatch || !proxy?.last_check?.country) return null;
    const matchingSharedExtensions = useMemo(
    () => (snapshot.shared_extensions || []).filter((ext) => ext.engine === engine),
    [snapshot.shared_extensions, engine]
  );

  const activeSharedCount = useMemo(
    () =>
      matchingSharedExtensions.filter(
        (ext) => ext.enabled && !disabledSharedExtensions.includes(ext.id)
      ).length,
    [matchingSharedExtensions, disabledSharedExtensions]
  );

  const toggleProfileSharedExtension = (extId: string) => {
    setDisabledSharedExtensions((prev) =>
      prev.includes(extId) ? prev.filter((id) => id !== extId) : [...prev, extId]
    );
  };

  return (
      <div
        className="cm-banner cm-banner-warning cm-row"
        style={{
          marginTop: 8,
          marginBottom: 12,
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <span>
          {t(
            `⚠️ Quốc gia proxy (${proxy.last_check.country.toUpperCase()}) khác với vị trí hồ sơ (${locCountry.toUpperCase()}).`,
            `⚠️ Proxy country (${proxy.last_check.country.toUpperCase()}) differs from profile location (${locCountry.toUpperCase()}).`
          )}
        </span>
        <Button variant="secondary" size="sm" loading={detectingLoc} disabled={detectingLoc} onClick={handleSyncProxyWithLocation}>
          {t('Đồng bộ theo Proxy', 'Sync with Proxy')}
        </Button>
      </div>
    );
  };

  const urlErrorMessage = (raw: string, reason: 'empty' | 'prefix' | 'invalid' | 'scheme') => {
    if (reason === 'scheme') {
      return t(`Giao thức URL không được hỗ trợ: ${raw}`, `Unsupported URL scheme: ${raw}`);
    }
    if (reason === 'prefix') {
      return t(`URL không được bắt đầu bằng dấu '-': ${raw}`, `URL cannot start with '-': ${raw}`);
    }
    return t(`URL không hợp lệ: ${raw}`, `Invalid URL: ${raw}`);
  };

  const handleAddStartupUrl = () => {
    const raw = newStartupUrl.trim();
    if (!raw) return;
    const res = validateBrowserUrl(raw);
    if (!res.ok) {
      onMessage(urlErrorMessage(raw, res.reason), 'warning');
      return;
    }
    setStartupUrls((prev) => [...prev, res.value]);
    setNewStartupUrl('');
  };

  const handleAddBookmark = () => {
    const rawUrl = newBmUrl.trim();
    const rawTitle = newBmTitle.trim();
    if (!rawUrl) {
      if (rawTitle) {
        onMessage(t('Vui lòng nhập URL cho dấu trang.', 'Please enter a URL for the bookmark.'), 'warning');
      }
      return;
    }
    const res = validateBrowserUrl(rawUrl);
    if (!res.ok) {
      onMessage(urlErrorMessage(rawUrl, res.reason), 'warning');
      return;
    }
    setBookmarks((prev) => [...prev, { title: rawTitle || res.value, url: res.value }]);
    setNewBmTitle('');
    setNewBmUrl('');
  };

  const buildPayload = (): Record<string, unknown> | null => {
    const cleanName = name.trim();
    if (!cleanName) {
      onMessage(t('Vui lòng nhập tên cho hồ sơ.', 'Please enter a profile name.'), 'warning');
      setActiveTab('general');
      return null;
    }

    const proxyParam = resolveEffectiveProxyId();
    if (proxyMode === 'specific' && !proxyParam) {
      onMessage(t('Vui lòng chọn một proxy từ danh sách hoặc đổi sang chế độ khác.', 'Please select a proxy from the list or switch to another mode.'), 'warning');
      setActiveTab('proxy');
      return null;
    }
    if (proxyMode === 'auto' && !proxyParam) {
      onMessage(t('Kho proxy không có proxy nào đang được kích hoạt để tự động gán.', 'No enabled proxies available in the proxy pool for automatic assignment.'), 'warning');
      setActiveTab('proxy');
      return null;
    }

    let latVal: number | null = null;
    let lngVal: number | null = null;
    if (locLat.trim() !== '') {
      const parsedLat = Number(locLat.trim());
      if (Number.isNaN(parsedLat) || parsedLat < -90 || parsedLat > 90) {
        onMessage(t('Vĩ độ (Latitude) phải nằm trong khoảng -90 đến 90.', 'Latitude must be between -90 and 90.'), 'warning');
        setActiveTab('location');
        return null;
      }
      latVal = parsedLat;
    }
    if (locLng.trim() !== '') {
      const parsedLng = Number(locLng.trim());
      if (Number.isNaN(parsedLng) || parsedLng < -180 || parsedLng > 180) {
        onMessage(t('Kinh độ (Longitude) phải nằm trong khoảng -180 đến 180.', 'Longitude must be between -180 and 180.'), 'warning');
        setActiveTab('location');
        return null;
      }
      lngVal = parsedLng;
    }

    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const rawStartupUrls = newStartupUrl.trim()
      ? [...startupUrls, newStartupUrl.trim()]
      : [...startupUrls];
    const pendingStartupUrls: string[] = [];
    for (const rawUrl of rawStartupUrls) {
      const res = validateBrowserUrl(rawUrl);
      if (!res.ok) {
        onMessage(urlErrorMessage(rawUrl, res.reason), 'warning');
        setActiveTab('startup');
        return null;
      }
      pendingStartupUrls.push(res.value);
    }

    if (newBmTitle.trim() && !newBmUrl.trim()) {
      onMessage(
        t('Bạn đã nhập tiêu đề dấu trang nhưng chưa nhập URL. Vui lòng nhập URL hoặc xóa tiêu đề.', 'You entered a bookmark title without a URL. Please enter a URL or clear the title.'),
        'warning'
      );
      setActiveTab('startup');
      return null;
    }

    const rawBookmarks = newBmUrl.trim()
      ? [...bookmarks, { title: newBmTitle.trim(), url: newBmUrl.trim() }]
      : [...bookmarks];
    const pendingBookmarks: { title: string; url: string }[] = [];
    for (const bm of rawBookmarks) {
      const res = validateBrowserUrl(bm.url);
      if (!res.ok) {
        onMessage(urlErrorMessage(bm.url, res.reason), 'warning');
        setActiveTab('startup');
        return null;
      }
      pendingBookmarks.push({ title: bm.title.trim() || res.value, url: res.value });
    }

    const meta = {
      ...(savedProfile?.fingerprint_meta || {}),
      ...(isCamouwolf ? {} : { use_preset: usePreset }),
      screen: screenResolution,
    };

    const effectiveOs = isCamouwolf ? 'windows' : os;
    const payload: Record<string, unknown> = {
      name: cleanName,
      engine,
      group: group.trim(),
      tags,
      note: note.trim(),
      os: effectiveOs,
      browser_version: browserVersion,
      ...(isCamouwolf ? {} : { search_engine: searchEngine.trim() }),
      location: {
        ip: locIp.trim(),
        country: locCountry.trim(),
        timezone: locTimezone.trim(),
        locale: locLocale.trim(),
        latitude: latVal,
        longitude: lngVal,
        locked: locLocked,
      },
      startup_urls: pendingStartupUrls,
      bookmarks: pendingBookmarks,
      extensions: extensionsRef.current,
      disabled_shared_extensions: disabledSharedExtensions,
      fingerprint_meta: meta,
    };

    // When creating a new profile in 'default' mode, omit proxy_id so backend auto_assign_proxy / default_proxy_id runs.
    if (isEdit || proxyMode !== 'default') {
      payload.proxy_id = proxyParam;
    }

    return payload;
  };

  const persistProfile = async (closeAfterSave: boolean): Promise<Profile | null> => {
    if (loadingFull || saving) return null;
    const payload = buildPayload();
    if (!payload) return null;

    setSaving(true);
    try {
      const saved = savedProfile?.id
        ? await request<Profile>('profile.update', { id: savedProfile.id, data: payload })
        : await request<Profile>('profile.create', { data: payload });
      populateFromProfile(saved);
      setNewStartupUrl('');
      setNewBmTitle('');
      setNewBmUrl('');
      await onSaved(saved);
      if (closeAfterSave) {
        onClose();
      }
      return saved;
    } catch (err) {
      onMessage(`${t('Lỗi lưu profile: ', 'Failed to save profile: ')}${err instanceof Error ? err.message : String(err)}`, 'error');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleTestProxy = async () => {
    const pxId = resolveEffectiveProxyId();
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      if (pxId) {
        const res = await request<ProxyCheck>('proxy.check', { id: pxId });
        const ok = Boolean(res.ok ?? res.status === 'ok');
        const ip = String(res.ip || res.egress_ip || '');
        const country = String(res.country || '');
        const latency = Number(res.latency_ms || 0);
        if (ok) {
          setProxyTestResult({
            ok: true,
            vi: `Kết nối tốt: IP ${ip} (${country}), độ trễ ${latency.toFixed(0)}ms`,
            en: `Good connection: IP ${ip} (${country}), latency ${latency.toFixed(0)}ms`,
          });
        } else {
          const errDetail = String(res.error || '');
          setProxyTestResult({
            ok: false,
            vi: `Lỗi kết nối: ${errDetail || 'Không phản hồi'}`,
            en: `Connection error: ${errDetail || 'No response'}`,
          });
        }
      } else {
        const loc = await request<Location>('location.detect', {});
        setProxyTestResult({
          ok: true,
          vi: `Kết nối trực tiếp tốt: IP ${loc.ip || '-'} (${loc.country || '-'})`,
          en: `Direct connection successful: IP ${loc.ip || '-'} (${loc.country || '-'})`,
        });
      }
    } catch (err) {
      const errStr = err instanceof Error ? err.message : String(err);
      setProxyTestResult({
        ok: false,
        vi: `Lỗi kiểm tra: ${errStr}`,
        en: `Check error: ${errStr}`,
      });
    } finally {
      setTestingProxy(false);
    }
  };
  const handleDetectLocation = async () => {
    const pxId = resolveEffectiveProxyId();
    setDetectingLoc(true);
    try {
      const loc = await request<Location>('location.detect', pxId ? { proxy_id: pxId } : {});
      if (loc) {
        setLocIp(loc.ip || '');
        setLocCountry(loc.country || '');
        setLocTimezone(loc.timezone || '');
        setLocLocale(loc.locale || '');
        setLocLat(loc.latitude !== undefined && loc.latitude !== null ? String(loc.latitude) : '');
        setLocLng(loc.longitude !== undefined && loc.longitude !== null ? String(loc.longitude) : '');
        onMessage(t('Đã cập nhật thông tin vị trí từ IP/Proxy.', 'Updated location information from IP/Proxy.'), 'info');
      }
    } catch (err) {
      onMessage(
        `${t('Tra cứu vị trí thất bại: ', 'Location lookup failed: ')}${err instanceof Error ? err.message : String(err)}. ${t('Hệ thống không áp đặt vị trí giả định; vui lòng nhập thủ công.', 'System does not enforce assumed location; please enter manually.')}`,
        'warning'
      );
    } finally {
      setDetectingLoc(false);
    }
  };
  const handleImportExtension = async (directory: boolean) => {
    if (busyExt || saving || loadingFull) return;
    let path: string | null = null;
    try {
      path = await openPath(
        directory
          ? { directory: true }
          : {
              directory: false,
              filters: [
                {
                  name: t('Tệp nén tiện ích', 'Extension Archive'),
                  extensions: engine === 'camouwolf' ? ['zip', 'crx'] : ['xpi', 'zip'],
                },
              ],
            }
      );
    } catch (err) {
      onMessage(
        `${t('Lỗi chọn tiện ích: ', 'Failed to select extension: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
      return;
    }
    if (!path) return;

    // Save profile before importing extension so unsaved changes are never dropped and profile ID exists.
    const current = await persistProfile(false);
    if (!current) return;

    setBusyExt(true);
    try {
      const extName = await request<string>('profile.import_extension', {
        id: current.id,
        path,
      });
      const baseList = extensionsRef.current.length > 0 ? extensionsRef.current : current.extensions || [];
      const nextExts = baseList.includes(extName) ? baseList : [...baseList, extName];
      extensionsRef.current = nextExts;
      setExtensions(nextExts);
      const updatedProfile = { ...current, extensions: nextExts };
      setSavedProfile(updatedProfile);
      await onSaved(updatedProfile);
      onMessage(`${t('Đã thêm tiện ích: ', 'Added extension: ')}${extName}`, 'info');
    } catch (err) {
      onMessage(
        `${t('Lỗi thêm tiện ích: ', 'Failed to add extension: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setBusyExt(false);
    }
  };
  const handleRemoveExtension = async (extName: string) => {
    if (busyExt || saving || loadingFull) return;
    if (!savedProfile?.id) {
      const next = extensionsRef.current.filter((e) => e !== extName);
      extensionsRef.current = next;
      setExtensions(next);
      return;
    }
    setBusyExt(true);
    try {
      await request<null>('profile.remove_extension', {
        id: savedProfile.id,
        name: extName,
      });
      const next = extensionsRef.current.filter((e) => e !== extName);
      extensionsRef.current = next;
      setExtensions(next);
      const updatedProfile = { ...savedProfile, extensions: next };
      setSavedProfile(updatedProfile);
      await onSaved(updatedProfile);
      onMessage(`${t('Đã xóa tiện ích: ', 'Removed extension: ')}${extName}`, 'info');
    } catch (err) {
      onMessage(
        `${t('Lỗi xóa tiện ích: ', 'Failed to remove extension: ')}${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      setBusyExt(false);
    }
  };

  const matchingSharedExtensions = useMemo(
    () => (snapshot.shared_extensions || []).filter((ext) => ext.engine === engine),
    [snapshot.shared_extensions, engine]
  );

  const activeSharedCount = useMemo(
    () =>
      matchingSharedExtensions.filter(
        (ext) => ext.enabled && !disabledSharedExtensions.includes(ext.id)
      ).length,
    [matchingSharedExtensions, disabledSharedExtensions]
  );

  const toggleProfileSharedExtension = (extId: string) => {
    setDisabledSharedExtensions((prev) =>
      prev.includes(extId) ? prev.filter((id) => id !== extId) : [...prev, extId]
    );
  };

  return (
    <Modal
      open={open}
      busy={saving || busyExt || loadingFull}
      title={isEdit ? `${t('Chỉnh sửa Profile: ', 'Edit Profile: ')}${savedProfile?.name || ''}` : t('Tạo Profile Mới', 'Create New Profile')}
      onClose={onClose}
      width={720}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving || busyExt || loadingFull}>
            {t('Hủy bỏ', 'Cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => void persistProfile(true)}
            loading={saving}
            disabled={saving || busyExt || loadingFull}
          >
            {saving ? t('Đang lưu profile...', 'Saving profile...') : t('Lưu profile', 'Save profile')}
          </Button>
        </>
      }
    >
      {loadingFull ? (
        <div className="cm-banner cm-banner-info" style={{ marginBottom: 12 }}>
          {t('Đang tải dữ liệu chi tiết của profile...', 'Loading detailed profile data...')}
        </div>
      ) : null}

      <div className="cm-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'general'}
          className={`cm-tab ${activeTab === 'general' ? 'cm-tab-active' : ''}`}
          onClick={() => setActiveTab('general')}
        >
          {t('Tổng quan', 'General')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'proxy'}
          className={`cm-tab ${activeTab === 'proxy' ? 'cm-tab-active' : ''}`}
          onClick={() => setActiveTab('proxy')}
        >
          {t('Proxy & Mạng', 'Proxy & Network')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'location'}
          className={`cm-tab ${activeTab === 'location' ? 'cm-tab-active' : ''}`}
          onClick={() => setActiveTab('location')}
        >
          {t('Vị trí & GeoIP', 'Location & GeoIP')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'startup'}
          className={`cm-tab ${activeTab === 'startup' ? 'cm-tab-active' : ''}`}
          onClick={() => setActiveTab('startup')}
        >
          {t('Trang mở đầu & Bookmark', 'Startup URLs & Bookmarks')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'extensions'}
          className={`cm-tab ${activeTab === 'extensions' ? 'cm-tab-active' : ''}`}
          onClick={() => setActiveTab('extensions')}
        >
          {t('Tiện ích mở rộng', 'Extensions')} ({activeSharedCount + extensions.length})
        </button>
      </div>

      {activeTab === 'general' ? (
        <div>
          <Field label={t('Tên profile (*):', 'Profile Name (*):')} htmlFor="profile-name">
            <input
              id="profile-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('Ví dụ: Tài khoản chính, Nuôi nick 01...', 'e.g. Main Account, Farming 01...')}
            />
          </Field>

          <div className="cm-grid-2">
            <Field label={t('Nhóm:', 'Group:')} htmlFor="profile-group">
              <GroupSelector
                id="profile-group"
                value={group}
                options={availableGroups}
                onChange={setGroup}
                placeholder={t('Nhập tên nhóm mới...', 'Enter new group name...')}
              />
            </Field>
            <Field label={t('Thẻ (chọn sẵn hoặc nhập mới, cách bởi dấu phẩy):', 'Tags (pick or type new, comma separated):')} htmlFor="profile-tags">
              <TagsSelector
                id="profile-tags"
                value={tagsText}
                options={availableTags}
                onChange={setTagsText}
                placeholder="tag1, tag2, proxy_us..."
              />
            </Field>
          </div>

          <div className="cm-grid-2">
            <Field label={t('Engine trình duyệt:', 'Browser Engine:')} htmlFor="profile-engine">
              <select
                id="profile-engine"
                value={engine}
                onChange={(e) => {
                  const nextEngine = e.target.value as BrowserEngine;
                  setEngine(nextEngine);
                  if (nextEngine === 'camouwolf') {
                    setOs('windows');
                  }
                  setBrowserVersion('');
                  setVersionNotice(isEdit && (savedProfile?.browser_version || '') !== '');
                }}
              >
                <option value="camoucat">Camoucat (Firefox)</option>
                <option value="camouwolf">Camouwolf (Chromium)</option>
              </select>
            </Field>
            <Field
              label={t('Hệ điều hành (OS):', 'Operating System (OS):')}
              htmlFor="profile-os"
              hint={
                isCamouwolf
                  ? t(
                      'Camouwolf trên Windows hiện chỉ hỗ trợ Windows vì sandbox renderer của bản build upstream (v158) lọc biến môi trường cấu hình, khiến giả lập macOS/Linux bị lệch danh tính. Hãy dùng Camoucat nếu cần macOS/Linux.',
                      'Camouwolf on Windows currently supports Windows only because upstream’s renderer sandbox (v158) filters config env vars, causing macOS/Linux spoofing mismatches. Use Camoucat for macOS/Linux.'
                    )
                  : undefined
              }
            >
              <select id="profile-os" value={isCamouwolf ? 'windows' : os} onChange={(e) => setOs(e.target.value)}>
                <option value="windows">Windows</option>
                {!isCamouwolf ? <option value="macos">macOS</option> : null}
                {!isCamouwolf ? <option value="linux">Linux</option> : null}
              </select>
            </Field>
          </div>

          <div className="cm-grid-2">
            <Field label={t('Phiên bản trình duyệt ghim:', 'Pinned Browser Version:')} htmlFor="profile-version">
              <select
                id="profile-version"
                value={browserVersion}
                onChange={(e) => {
                  const nextVer = e.target.value;
                  setBrowserVersion(nextVer);
                  setVersionNotice(isEdit && nextVer !== (savedProfile?.browser_version || ''));
                }}
              >
                <option value="">{t('Mặc định hệ thống', 'System default')}</option>
                {hasMissingPinnedVersion ? (
                  <option value={browserVersion}>
                    {formatVersionLabel(browserVersion) || browserVersion} ({t('Chưa cài đặt', 'Not installed')})
                  </option>
                ) : null}
                {matchingVersions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {formatVersionLabel(v.name || v.id) || v.id} {v.id && v.name && v.name !== v.id ? `(${v.id})` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('Độ phân giải màn hình:', 'Screen Resolution:')} htmlFor="profile-screen-resolution">
              <select
                id="profile-screen-resolution"
                value={screenResolution}
                onChange={(e) => setScreenResolution(e.target.value)}
              >
                <option value="">{t('Mặc định (Ngẫu nhiên)', 'Default (Random)')}</option>
                {screenResolution && !SCREEN_RESOLUTION_PRESETS.includes(screenResolution) ? (
                  <option value={screenResolution}>
                    {screenResolution} ({t('Tùy chỉnh', 'Custom')})
                  </option>
                ) : null}
                <option value="1920x1080">1920 × 1080 (FHD)</option>
                <option value="1366x768">1366 × 768 (Laptop)</option>
                <option value="1536x864">1536 × 864</option>
                <option value="1440x900">1440 × 900 (MacBook)</option>
                <option value="1600x900">1600 × 900</option>
                <option value="2560x1440">2560 × 1440 (2K QHD)</option>
              </select>
            </Field>
          </div>

          {versionNotice ? (
            <div className="cm-banner cm-banner-warning" style={{ marginBottom: 12 }}>
              {t(
                `Lưu ý: Thay đổi phiên bản ${engineLabel(engine)} có thể cập nhật User-Agent đối với các website đã truy cập.`,
                `Note: Changing the ${engineLabel(engine)} version may update User-Agent for previously visited websites.`
              )}
            </div>
          ) : null}

          {!isCamouwolf ? (
            <>
              <Field label={t('Công cụ tìm kiếm:', 'Search Engine:')} htmlFor="profile-search-engine">
                <select id="profile-search-engine" value={searchEngine} onChange={(e) => setSearchEngine(e.target.value)}>
                  <option value="">
                    {t(
                      `Mặc định hệ thống (${snapshot.settings?.default_search_engine || 'DuckDuckGo'})`,
                      `System default (${snapshot.settings?.default_search_engine || 'DuckDuckGo'})`
                    )}
                  </option>
                  <option value="DuckDuckGo">DuckDuckGo</option>
                  <option value="Google">Google</option>
                  <option value="Bing">Bing</option>
                </select>
              </Field>
              <div className="cm-field">
                <label className="cm-row" style={{ cursor: 'pointer', fontWeight: 500 }}>
                  <input
                    type="checkbox"
                    className="cm-checkbox"
                    checked={usePreset}
                    onChange={(e) => setUsePreset(e.target.checked)}
                  />
                  <span>
                    {t(
                      `Fingerprint mẫu ${engineLabel(engine)} (dữ liệu mới nhất)`,
                      `${engineLabel(engine)} Preset Fingerprint (latest data)`
                    )}
                  </span>
                </label>
              </div>
            </>
          ) : null}

          {fingerprintChanged ? (
            <div className="cm-banner cm-banner-warning" style={{ marginBottom: 12 }}>
              {isCamouwolf
                ? t(
                    'Lưu ý: Thay đổi Engine, Hệ điều hành hoặc Độ phân giải màn hình sẽ tái tạo fingerprint mới và thay đổi danh tính thiết bị của hồ sơ này.',
                    'Note: Changing Engine, OS, or Screen Resolution will regenerate the fingerprint and alter this profile’s device identity.'
                  )
                : t(
                    'Lưu ý: Thay đổi Engine, Hệ điều hành, Độ phân giải màn hình hoặc chế độ Fingerprint mẫu sẽ tái tạo fingerprint mới và thay đổi danh tính thiết bị của hồ sơ này.',
                    'Note: Changing Engine, OS, Screen Resolution, or Preset Fingerprint mode will regenerate the fingerprint and alter this profile’s device identity.'
                  )}
            </div>
          ) : null}

          {engineChanged && extensions.length > 0 ? (
            <div className="cm-banner cm-banner-warning" style={{ marginBottom: 12 }}>
              {t(
                `Lưu ý: Hồ sơ này đang có ${extensions.length} tiện ích mở rộng. Tiện ích của Firefox (Camoucat) và Chromium (Camouwolf) có thể không tương thích nhau — hãy kiểm tra lại tab Tiện ích mở rộng sau khi đổi engine.`,
                `Note: This profile currently has ${extensions.length} extension(s). Firefox (Camoucat) and Chromium (Camouwolf) extensions may not be compatible — review the Extensions tab after switching engines.`
              )}
            </div>
          ) : null}

          <Field label={t('Ghi chú:', 'Notes:')} htmlFor="profile-note">
            <textarea
              id="profile-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('Ghi chú thông tin tài khoản hoặc mục đích sử dụng...', 'Account notes or intended usage...')}
              rows={4}
            />
          </Field>
        </div>
      ) : null}

      {activeTab === 'proxy' ? (
        <div>
          <Field label={t('Chế độ mạng & Proxy:', 'Network & Proxy Mode:')} htmlFor="profile-proxy-mode">
            <select
              id="profile-proxy-mode"
              value={proxyMode}
              onChange={(e) => {
                setProxyMode(e.target.value as ProxyMode);
                setProxyTestResult(null);
              }}
            >
              <option value="default">
                {!isEdit && snapshot.settings.auto_assign_proxy
                  ? t('Mặc định hệ thống (Tự động gán từ kho proxy)', 'System default (Auto-assign from proxy pool)')
                  : t('Dùng proxy mặc định hệ thống', 'Use system default proxy')}
              </option>
              <option value="direct">{t('Không dùng proxy (Trực tiếp)', 'No proxy (Direct)')}</option>
              <option value="specific">{t('Chọn proxy cụ thể từ kho', 'Select specific proxy from pool')}</option>
              <option value="auto">{t('Tự động gán proxy khả dụng', 'Auto-assign available proxy')}</option>
            </select>
          </Field>

          {proxyMode === 'specific' ? (
            <Field label={t('Proxy đã chọn:', 'Selected Proxy:')} htmlFor="profile-proxy-select">
              <select
                id="profile-proxy-select"
                value={selectedProxyId}
                onChange={(e) => {
                  setSelectedProxyId(e.target.value);
                  setProxyTestResult(null);
                }}
              >
                <option value="">{t('-- Chọn proxy --', '-- Select proxy --')}</option>
                {snapshot.proxies.map((px) => (
                  <option key={px.id} value={px.id}>
                    {px.name || px.id} ({maskServerString(px.server)})
                    {px.enabled === false ? ` [${t('Đang tắt', 'Disabled')}]` : ''}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <div className="cm-row" style={{ marginTop: 8, marginBottom: 12 }}>
            <Button variant="secondary" onClick={handleTestProxy} loading={testingProxy}>
              {testingProxy ? t('Đang kiểm tra kết nối...', 'Testing connection...') : t('Kiểm tra kết nối', 'Test connection')}
            </Button>
          </div>

          {proxyTestResult ? (
            <div className={`cm-banner ${proxyTestResult.ok ? 'cm-banner-info' : 'cm-banner-danger'}`}>
              {t(proxyTestResult.vi, proxyTestResult.en)}
            </div>
          ) : null}

          {renderProxyMismatchWarning()}
        </div>
      ) : null}

      {activeTab === 'location' ? (
        <div>
          <div className="cm-row" style={{ marginBottom: 14, flexWrap: 'wrap', justifyContent: 'space-between' }}>
            <Button variant="secondary" onClick={handleDetectLocation} loading={detectingLoc}>
              {detectingLoc ? t('Đang phát hiện...', 'Detecting...') : t('Tự động phát hiện vị trí từ IP/Proxy', 'Auto-detect location from IP/Proxy')}
            </Button>
            <label className="cm-row" style={{ cursor: 'pointer', fontWeight: 500 }}>
              <input
                type="checkbox"
                checked={locLocked}
                onChange={(e) => setLocLocked(e.target.checked)}
              />
              <span>{t('Khóa thông tin vị trí (Không tự động thay đổi)', 'Lock location info (Do not auto-update)')}</span>
            </label>
          </div>

          {renderProxyMismatchWarning()}

          <div className="cm-grid-2">
            <Field label={t('Địa chỉ IP:', 'IP Address:')} htmlFor="loc-ip">
              <input id="loc-ip" type="text" value={locIp} onChange={(e) => setLocIp(e.target.value)} />
            </Field>
            <Field label={t('Quốc gia (Country code):', 'Country (Country code):')} htmlFor="loc-country">
              <input
                id="loc-country"
                type="text"
                value={locCountry}
                onChange={(e) => setLocCountry(e.target.value)}
                placeholder="VN, US, JP..."
              />
            </Field>
          </div>

          <div className="cm-grid-2">
            <Field label={t('Múi giờ (Timezone):', 'Timezone:')} htmlFor="loc-timezone">
              <input
                id="loc-timezone"
                type="text"
                value={locTimezone}
                onChange={(e) => setLocTimezone(e.target.value)}
                placeholder="Asia/Ho_Chi_Minh, America/New_York..."
              />
            </Field>
            <Field label={t('Ngôn ngữ (Locale):', 'Language (Locale):')} htmlFor="loc-locale">
              <input
                id="loc-locale"
                type="text"
                value={locLocale}
                onChange={(e) => setLocLocale(e.target.value)}
                placeholder="vi-VN, en-US..."
              />
            </Field>
          </div>

          <div className="cm-grid-2">
            <Field label={t('Vĩ độ (Latitude):', 'Latitude:')} htmlFor="loc-lat">
              <input
                id="loc-lat"
                type="text"
                value={locLat}
                onChange={(e) => setLocLat(e.target.value)}
                placeholder={t('Ví dụ: 10.7769', 'e.g. 10.7769')}
              />
            </Field>
            <Field label={t('Kinh độ (Longitude):', 'Longitude:')} htmlFor="loc-lng">
              <input
                id="loc-lng"
                type="text"
                value={locLng}
                onChange={(e) => setLocLng(e.target.value)}
                placeholder={t('Ví dụ: 106.7009', 'e.g. 106.7009')}
              />
            </Field>
          </div>
        </div>
      ) : null}

      {activeTab === 'startup' ? (
        <div>
          <Field label={t('Trang khởi động (Startup URLs):', 'Startup URLs:')}>
            <div className="cm-list-box" style={{ marginBottom: 8 }}>
              {startupUrls.length === 0 ? (
                <div className="cm-list-item cm-muted-text">{t('Chưa có URL khởi động nào.', 'No startup URLs configured.')}</div>
              ) : (
                startupUrls.map((u, idx) => (
                  <div key={`${u}-${idx}`} className="cm-list-item">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{u}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setStartupUrls((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      {t('Xóa', 'Delete')}
                    </Button>
                  </div>
                ))
              )}
            </div>
            <div className="cm-row">
              <input
                type="text"
                style={{ flex: 1 }}
                value={newStartupUrl}
                onChange={(e) => setNewStartupUrl(e.target.value)}
                placeholder="https://example.com..."
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newStartupUrl.trim()) {
                    e.preventDefault();
                    handleAddStartupUrl();
                  }
                }}
              />
              <Button variant="secondary" onClick={handleAddStartupUrl}>
                {t('Thêm URL', 'Add URL')}
              </Button>
            </div>
          </Field>

          <Field label={t('Dấu trang (Bookmarks):', 'Bookmarks:')}>
            <div className="cm-list-box" style={{ marginBottom: 8 }}>
              {bookmarks.length === 0 ? (
                <div className="cm-list-item cm-muted-text">{t('Chưa có dấu trang nào.', 'No bookmarks configured.')}</div>
              ) : (
                bookmarks.map((bm, idx) => (
                  <div key={`${bm.url}-${idx}`} className="cm-list-item">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong>{bm.title}</strong> — <span className="cm-muted-text">{bm.url}</span>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setBookmarks((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      {t('Xóa', 'Delete')}
                    </Button>
                  </div>
                ))
              )}
            </div>
            <div className="cm-row" style={{ flexWrap: 'wrap' }}>
              <input
                type="text"
                style={{ flex: 1, minWidth: 140 }}
                value={newBmTitle}
                onChange={(e) => setNewBmTitle(e.target.value)}
                placeholder={t('Tiêu đề...', 'Title...')}
              />
              <input
                type="text"
                style={{ flex: 2, minWidth: 180 }}
                value={newBmUrl}
                onChange={(e) => setNewBmUrl(e.target.value)}
                placeholder="https://..."
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newBmUrl.trim()) {
                    e.preventDefault();
                    handleAddBookmark();
                  }
                }}
              />
              <Button variant="secondary" onClick={handleAddBookmark}>
                {t('Thêm Bookmark', 'Add Bookmark')}
              </Button>
            </div>
          </Field>
        </div>
      ) : null}

      {activeTab === 'extensions' ? (
        <div>
          <Field
            label={t(
              `Tiện ích dùng chung cho ${engineLabel(engine)} (${activeSharedCount}/${matchingSharedExtensions.length}):`,
              `Shared Extensions for ${engineLabel(engine)} (${activeSharedCount}/${matchingSharedExtensions.length}):`
            )}
            hint={t(
              'Quản lý kho tiện ích dùng chung & đồng bộ dữ liệu (như Bitwarden) tại mục "Tiện ích" trên thanh điều hướng bên trái. Bỏ tick nếu muốn tắt tiện ích đó trên riêng hồ sơ này.',
              'Manage shared extensions & data sync (e.g. Bitwarden) in the "Extensions" section on the left sidebar. Uncheck any item to disable it for this profile only.'
            )}
          >
            <div className="cm-list-box" style={{ marginBottom: 14 }}>
              {matchingSharedExtensions.length === 0 ? (
                <div className="cm-list-item cm-muted-text">
                  {t(
                    `Chưa có tiện ích dùng chung nào cho ${engineLabel(engine)}.`,
                    `No shared extensions installed for ${engineLabel(engine)} yet.`
                  )}
                </div>
              ) : (
                matchingSharedExtensions.map((ext) => {
                  const excluded = disabledSharedExtensions.includes(ext.id);
                  const active = ext.enabled && !excluded;
                  return (
                    <label
                      key={ext.id}
                      className="cm-list-item"
                      style={{
                        cursor: ext.enabled ? 'pointer' : 'not-allowed',
                        opacity: ext.enabled ? 1 : 0.65,
                        gap: 8,
                      }}
                    >
                      <div className="cm-row" style={{ gap: 8, minWidth: 0, flex: 1 }}>
                        <input
                          type="checkbox"
                          className="cm-checkbox"
                          checked={active}
                          disabled={!ext.enabled || busyExt || saving || loadingFull}
                          onChange={() => toggleProfileSharedExtension(ext.id)}
                        />
                        <span className="cm-cell-truncate" style={{ fontWeight: 500 }} title={ext.name}>
                          {ext.name}
                        </span>
                        {ext.version ? (
                          <span className="cm-muted-text" style={{ fontSize: 11 }}>
                            v{ext.version}
                          </span>
                        ) : null}
                      </div>
                      <span className={`cm-badge ${active ? 'cm-badge-running' : 'cm-badge-stopped'}`}>
                        {!ext.enabled
                          ? t('Tắt toàn cục', 'Globally off')
                          : excluded
                            ? t('Bỏ qua', 'Excluded')
                            : t('Tự động nạp', 'Auto-load')}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </Field>

          <div className="cm-banner cm-banner-info" style={{ marginBottom: 12 }}>
            {isEdit
              ? t(
                  'Các thay đổi thông tin profile sẽ được lưu tự động trước khi cài đặt thêm tiện ích mở rộng riêng.',
                  'Profile changes will be automatically saved before installing profile-specific extensions.'
                )
              : t(
                  'Profile mới sẽ được lưu tự động trước khi thêm tiện ích mở rộng riêng.',
                  'New profile will be automatically saved before adding profile-specific extensions.'
                )}
          </div>

          <div className="cm-field-hint" style={{ marginBottom: 10 }}>
            {engine === 'camouwolf'
              ? t(
                  'Camouwolf (Chromium) hỗ trợ tệp tiện ích (.zip / .crx) hoặc thư mục tiện ích đã giải nén (chứa manifest.json).',
                  'Camouwolf (Chromium) supports extension packages (.zip / .crx) or unpacked extension folders (containing manifest.json).'
                )
              : t(
                  'Camoucat (Firefox) hỗ trợ tệp tiện ích (.xpi / .zip) hoặc thư mục tiện ích đã giải nén.',
                  'Camoucat (Firefox) supports extension archives (.xpi / .zip) or unpacked extension folders.'
                )}
          </div>

          <Field label={t('Tiện ích riêng của hồ sơ này (Profile-only Extensions):', 'Profile-only Extensions:')}>
            <div className="cm-list-box" style={{ marginBottom: 10 }}>
              {extensions.length === 0 ? (
                <div className="cm-list-item cm-muted-text">{t('Chưa cài đặt tiện ích riêng nào.', 'No profile-only extensions installed.')}</div>
              ) : (
                extensions.map((ext) => (
                  <div key={ext} className="cm-list-item">
                    <span className="cm-cell-truncate" title={ext}>{ext}</span>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={busyExt || saving || loadingFull}
                      onClick={() => handleRemoveExtension(ext)}
                    >
                      {t('Xóa tiện ích', 'Remove extension')}
                    </Button>
                  </div>
                ))
              )}
            </div>
            <div className="cm-row" style={{ flexWrap: 'wrap' }}>
              <Button
                variant="secondary"
                disabled={busyExt || saving || loadingFull}
                onClick={() => handleImportExtension(false)}
              >
                {engine === 'camouwolf'
                  ? t('Thêm tệp tiện ích (.zip / .crx)', 'Add extension package (.zip / .crx)')
                  : t('Thêm file tiện ích (.xpi / .zip)', 'Add extension archive (.xpi / .zip)')}
              </Button>
              <Button
                variant="secondary"
                disabled={busyExt || saving || loadingFull}
                onClick={() => handleImportExtension(true)}
              >
                {t('Thêm thư mục tiện ích', 'Add extension directory')}
              </Button>
            </div>
          </Field>
        </div>
      ) : null}
    </Modal>
  );
}
