export type MessageLevel = 'info' | 'warning' | 'error';

export type BrowserEngine = 'camoucat' | 'camouwolf';

export interface Status {
  state: 'starting' | 'running' | 'stopping' | 'stopped' | 'error';
  pid: number | null;
  cpu_percent: number;
  memory_mb: number;
  error: string;
  egress_ip?: string;
}

export interface Location {
  ip?: string;
  country?: string;
  timezone?: string;
  locale?: string;
  latitude?: number | null;
  longitude?: number | null;
  locked?: boolean;
}

export interface Profile {
  id: string;
  name: string;
  engine?: BrowserEngine;
  group: string;
  tags: string[];
  note: string;
  os: string;
  browser_version: string;
  search_engine?: string;
  proxy_id: string;
  proxy_name?: string;
  location: Location;
  startup_urls: string[];
  bookmarks: {title: string; url: string}[];
  extensions: string[];
  disabled_shared_extensions?: string[];
  fingerprint?: Record<string, unknown>;
  fingerprint_meta?: {
    use_preset?: boolean;
    generated_at?: string;
    regenerated_at?: string;
    duplicated_from?: string;
    screen?: string;
  };
  created_at: string;
  updated_at: string;
  state?: Status['state'];
  pid?: number | null;
  cpu_percent?: number;
  memory_mb?: number;
  error?: string;
}

export interface ProxyCheck {
  ok?: boolean;
  ip?: string;
  latency_ms?: number;
  error?: string;
  checked_at?: string;
  country?: string;
  [key: string]: unknown;
}

export interface Proxy {
  id: string;
  name: string;
  server: string;
  enabled: boolean;
  username?: string;
  password?: string;
  has_password?: boolean;
  has_credentials?: boolean;
  last_check: ProxyCheck;
  created_at?: string;
  updated_at?: string;
}

export interface Version {
  id: string;
  name: string;
  engine?: BrowserEngine;
  tag?: string;
  path?: string;
  release_url?: string;
  asset_url?: string;
  sha256?: string;
  prerelease?: boolean;
  draft?: boolean;
  size?: number;
  installed_at?: string;
  status?: string;
  [key: string]: unknown;
}

export interface Settings {
  max_running: number;
  default_engine?: BrowserEngine;
  default_proxy_id: string;
  auto_assign_proxy: boolean;
  backup_interval_hours: number;
  backup_retention: number;
  default_startup_url?: string;
  default_search_engine?: string;
  auto_check_updates?: boolean;
  update_check_hours: number;
  auto_download_updates: boolean;
  auto_update_app?: boolean;
  last_scheduled_backup_at?: string;
  last_update_check_at?: string;
  [key: string]: unknown;
}
export interface BackupProgress {
  active: boolean;
  current: number;
  total: number;
  percent?: number;
  profile_name: string;
  phase: string;
}

export interface BackupState {
  state: 'disabled' | 'password_required' | 'waiting' | 'running' | 'error';
  message: string;
  last_at: string;
  progress?: BackupProgress;
}

export interface Backup {
  path: string;
  filename: string;
  size: number;
  size_mb?: number;
  created_at: string;
  is_encrypted: boolean;
  is_scheduled: boolean;
  profiles_count: number | null;
  has_proxy_credentials: boolean | null;
  warning?: string;
}

export interface BackupProfileSummary {
  id: string;
  name: string;
  os?: string;
  engine?: BrowserEngine;
  browser_version?: string;
  proxy_id?: string;
  group?: string;
  tags?: string[];
  note?: string;
}

export interface BackupProxySummary {
  id: string;
  name: string;
  server: string;
  has_credentials?: boolean;
  has_password?: boolean;
}

export interface BackupInspection {
  path: string;
  created_at: string;
  is_encrypted: boolean;
  profiles_count: number;
  profiles: BackupProfileSummary[];
  proxies: BackupProxySummary[];
  missing_versions: string[];
  warning: string;
  compatibility_warning: string;
  compatibility_notes: string;
  file_count: number;
  total_size: number;
  [key: string]: unknown;
}

export interface FingerprintData {
  updated_at: string;
  files: {name: string; count?: number; min_firefox_version?: number; [key: string]: unknown}[];
  snapshot?: string;
  source?: string;
}

export interface AppUpdateStatus {
  current_version: string;
  latest_version: string;
  state: 'idle' | 'checking' | 'downloading' | 'ready' | 'up_to_date' | 'error';
  error: string;
}

export interface SharedExtension {
  id: string;
  engine: BrowserEngine;
  name: string;
  version: string;
  identity: string;
  gecko_id?: string;
  folder: string;
  enabled: boolean;
  missing?: boolean;
  sync_supported?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ExtensionSyncProfileInfo {
  id: string;
  name: string;
  group: string;
  running: boolean;
  disabled_for_profile: boolean;
  has_data: boolean;
  data_bytes: number;
  storage_id?: string | null;
}

export interface ExtensionSyncInspection {
  extension_id: string;
  extension_name: string;
  engine: BrowserEngine;
  sync_supported: boolean;
  profiles: ExtensionSyncProfileInfo[];
}

export interface ExtensionSyncResult {
  extension_id: string;
  extension_name: string;
  source_profile_id: string;
  succeeded: string[];
  errors: {id: string; message: string}[];
}

export interface AppSnapshot {
  profiles: Profile[];
  proxies: Proxy[];
  shared_extensions?: SharedExtension[];
  versions: Version[];
  settings: Settings;
  fingerprint_data: FingerprintData;
  root: string;
  backup: BackupState;
  installation?: InstallationStatus;
  app_update?: AppUpdateStatus;
}

export type InstallationState =
  | 'idle'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'extracting'
  | 'installing'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface InstallationStatus {
  version_id: string;
  name: string;
  engine?: BrowserEngine;
  state: InstallationState;
  downloaded_bytes: number;
  total_bytes: number | null;
  error: string;
}

export type InstallationAction = 'pause' | 'resume' | 'cancel';

export interface StatusEvent {
  statuses: Record<string, Status>;
  running_count: number;
  max_running: number;
  backup: BackupState;
  busy: number;
  installation?: InstallationStatus;
  app_update?: AppUpdateStatus;
}

export interface PageProps {
  snapshot: AppSnapshot;
  onRefresh: () => Promise<void>;
  onMessage: (message: string, level?: MessageLevel) => void;
}

export interface BatchResult {
  succeeded: string[];
  errors: {id: string; message: string}[];
}

export interface LogRow {
  id: number;
  time: string;
  level: string;
  profile_id: string;
  message: string;
}
