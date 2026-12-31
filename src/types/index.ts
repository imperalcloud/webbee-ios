// Webbee Code Desktop — Core Types & Contracts

export type ThemeMode = 'dark' | 'light' | 'system';
export type LanguageMode = string;
export type AgentMode = 'default' | 'plan' | 'autopilot';
export type ModelTier = '' | 'webbeesmart' | 'supersmart' | 'ultrasmart';
export type NavSection =
  | 'conversation'
  | 'code'
  | 'agents'
  | 'verify'
  | 'coworking'
  | 'ops'
  | 'dev'
  | 'machine'
  | 'apps'
  | 'automations'
  | 'billing'
  | 'ext_app'
  | 'settings'
  | 'workspace'
  | 'rooms'
  | 'ecosystem';

export interface DesktopEnabledModules {
  conversations: boolean;
  code: boolean;
  dev: boolean;
  agents: boolean;
  ops: boolean;
  coworking: boolean;
  apps: boolean;
  automations: boolean;
}

export interface UserAccount {
  id?: string;
  user_id?: string;
  imperal_id?: string;
  signed_in?: boolean;
  email: string;
  nickname: string;
  plan: string;
  plan_status: string;
  plan_renews?: string;
  dev_tier?: string;
  member_since?: string;
  balance?: number;
  balance_tokens?: number;
}

export interface AgentSession {
  id: string;
  title: string;
  mode?: AgentMode | string;
  status?: 'active' | 'idle' | 'stopped' | 'running' | 'completed' | 'paused';
  created_at?: string;
  updated_at?: string;
  surface?: string;
  model?: string;
  slot_id?: string;
  repo_key?: string;
}

// ─── Local Workspace, Files & Git Contracts ────────────────────────────────

export interface WorkspaceProject {
  id: string;
  name: string;
  path: string;
  repo_key: string;
  git_branch?: string | null;
  last_opened: number;
}

export interface DirEntry {
  name: string;
  path: string;
  rel_path: string;
  is_dir: boolean;
  size: number;
  extension?: string | null;
}

export interface FileReadResult {
  path: string;
  rel_path: string;
  content: string;
  size: number;
  line_count: number;
  language: string;
  truncated: boolean;
}

export interface SearchMatch {
  rel_path: string;
  line: number;
  text: string;
}

export interface GitStatusEntry {
  path: string;
  code: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitStatusInfo {
  is_repo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  clean: boolean;
  entries: GitStatusEntry[];
}

export interface GitCommitItem {
  hash: string;
  short_hash: string;
  author: string;
  date: string;
  subject: string;
}

// ─── Native Local Agent Engine Contracts ───────────────────────────────────

export interface LiveTodoItem {
  id?: string;
  n: number;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled' | 'blocked';
  blocked_on?: string;
  kind?: 'parent_goal' | 'task' | 'interrupt' | 'subtask';
  // spec v1 §P (kernel P-b4, #3580 depends_on): sent only while plan closure by proof is on; absent otherwise
  level?: { have?: number; need?: number; words?: string };
  waits_for?: string;
  answered?: string;
  depends_on?: number[];
  waiting_on_deps?: number[];
}

export interface AgentStreamEvent {
  run_id?: string;
  session_id?: string;
  type?: string;
  event_type?: string;
  kind?: string;
  task_id?: string;
  req_id?: string;
  tool?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  text?: string;
  delta?: string;
  content?: string;
  answer?: string;
  message?: string;
  error?: string;
  diff?: string;
  summary?: string;
  result?: {
    ok?: boolean;
    content?: string;
    diff?: string;
    summary?: string;
    [key: string]: unknown;
  };
  tokens?: number;
  credits?: number;
  todos?: LiveTodoItem[];
  raw?: Record<string, unknown>;
  // frame pipeline spec v1 §D (K2): the Guide's phase, proof under a final, the proof mode, the run's end
  phase?: string;
  mode?: string;
  proof?: unknown;
  proof_mode?: string;
  ends_run?: boolean;
  late?: boolean;
  // table D gaps 1, 3, 4: a confirm answered elsewhere, a turn waiting to be attached, who answered and how
  reason?: string;
  attach?: { task_id?: string | null; last_id?: string | null; kind?: string } | null;
  answered_by?: string;
  tier?: string;
  awaits_reply?: boolean;
  kernel_notes?: string[];
}

export interface AgentTimelineItem {
  id: string;
  kind: 'user' | 'assistant' | 'thinking' | 'tool' | 'confirm' | 'diff' | 'note' | 'error' | 'guide';
  text?: string;
  timestamp: string | number;
  tool?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  diff?: string;
  req_id?: string;
  session_id?: string;
  resolved?: 'approved' | 'denied';
  streaming?: boolean;
}

export interface PendingConfirm {
  req_id: string;
  tool: string;
  summary?: string;
  args?: Record<string, unknown>;
}

export type AgentEventPayload = AgentStreamEvent;

// ─── Rooms & Conversations Contracts ───────────────────────────────────────

export type ResourceAccessKind = 'own' | 'shared_in' | 'shared_out';
export type ResourceAccessRight = 'owner' | 'manage' | 'decide' | 'work' | 'view';
export type ResourceAccessRole = 'owner' | 'manager' | 'decider' | 'editor' | 'viewer';
export type ResourceAccessVia = 'owner' | 'direct' | 'project' | 'conversation' | 'account';
export type ResourceCapability =
  | 'read'
  | 'write'
  | 'run'
  | 'steer'
  | 'poke'
  | 'approve'
  | 'manage_shares'
  | 'rename'
  | 'delete'
  | 'invite_agent';

export interface ResourceAccess {
  kind: ResourceAccessKind;
  owner_id: string;
  owner_label: string;
  right: ResourceAccessRight;
  role: ResourceAccessRole;
  share_id: string | null;
  via: ResourceAccessVia;
  capabilities: ResourceCapability[];
}

export interface ConversationInfo {
  id: string;
  title: string;
  room_id: string;
  room_name: string;
  surface: string;
  kind?: string | null;
  updated_at: string;
  message_count: number;
  last_message_preview?: string | null;
  status?: string | null;
  pinned?: boolean;
  archived?: boolean;
  project_id?: string | null;
  owner_id?: string | null;
  owner_label?: string | null;
  my_role?: string | null;
  my_right?: ResourceAccessRight | string | null;
  direction?: ResourceAccessKind | string | null;
  via?: string | null;
  share_id?: string | null;
  shared?: boolean;
  member_count?: number;
  access?: ResourceAccess | null;
  /** Realtime Chat Sync v1 / Local-First SQLite metadata */
  last_seq?: number;
  local_read_seq?: number;
  unread_count?: number;
  title_generated?: boolean;
  is_draft?: boolean;
}

export interface ChatProject {
  id: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  color?: string | null;
  archived?: boolean;
  owner_id?: string | null;
  owner_label?: string | null;
  role?: string | null;
  my_role?: string | null;
  my_right?: ResourceAccessRight | string | null;
  direction?: ResourceAccessKind | string | null;
  share_id?: string | null;
  via?: string | null;
  shared?: boolean;
  member_count?: number;
  access?: ResourceAccess | null;
  created_at?: string | null;
  updated_at?: string | null;
  /** Legacy numeric timestamp alias kept for UI sorting compatibility */
  createdAt?: number;
}

export interface ChatProjectsListApiResult {
  ok: boolean;
  status: number;
  unsupported?: boolean;
  projects: ChatProject[];
  version?: number;
  error?: string | null;
}

export interface ChatProjectMutationApiResult {
  ok: boolean;
  status: number;
  unsupported?: boolean;
  project: ChatProject | null;
  error?: string | null;
}

export interface ChatProjectDeleteApiResult {
  ok: boolean;
  status: number;
  unsupported?: boolean;
  deleted_id?: string | null;
  unassigned_conversations?: number;
  error?: string | null;
}

export interface ProjectMember {
  share_id?: string | null;
  kind: 'user' | 'agent' | string;
  label: string;
  role: 'owner' | 'manager' | 'decider' | 'editor' | 'viewer' | 'view' | 'work' | 'decide' | 'manage' | string;
  right?: ResourceAccessRight | string | null;
  status?: 'active' | 'pending' | 'revoked' | 'expired' | string;
  is_you?: boolean;
  user_id?: string | null;
  online?: boolean;
  surfaces?: string[];
  surface?: string | null;
  last_seen_at?: string | number | null;
}

export interface ProjectMembersResponse {
  ok: boolean;
  status: number;
  unsupported?: boolean;
  project_id: string;
  owner_id?: string | null;
  owner_label?: string | null;
  my_role?: string | null;
  my_right?: ResourceAccessRight | string | null;
  access?: ResourceAccess | null;
  members: ProjectMember[];
  error?: string | null;
}

export interface ConversationControlPayload {
  action: 'steer' | 'cancel' | 'mode';
  text?: string | null;
  mode?: string | null;
  turn_id?: string | null;
  surface?: string;
  owner_id?: string | null;
  client_msg_id?: string | null;
}

export interface ConversationSteerPayload {
  text: string;
  owner_id?: string | null;
  surface?: string;
  client_msg_id?: string | null;
}

export interface ConversationControlResponse {
  ok: boolean;
  status?: number;
  conversation_id?: string;
  action?: string;
  detail?: string | null;
  error?: string | null;
}

export interface RoomInfo {
  id: string;
  name: string;
  kind: string;
  conversation_count: number;
  conversations: ConversationInfo[];
}

export interface RoomsListResponse {
  rooms: RoomInfo[];
  conversations: ConversationInfo[];
  total: number;
  source_endpoint: string;
}

export type ConversationSummary = ConversationInfo;
export type RoomGroup = RoomInfo;
export type RoomsSnapshot = RoomsListResponse;

export interface ConversationNextStep {
  n?: number | null;
  label: string;
  send?: string;
  text?: string;
}

export interface ConversationMessage {
  id: string;
  role: string;
  content: string;
  created_at: string;
  surface?: string | null;
  model?: string | null;
  guide?: string[] | null;
  next_steps?: Array<string | ConversationNextStep> | null;
  suggestions?: Array<string | ConversationNextStep> | null;
  attachments?: ChatAttachmentRef[] | null;
  metadata?: Record<string, unknown> | null;
  /** Realtime Chat Sync v1 / Local-First SQLite fields */
  seq?: number | null;
  client_msg_id?: string | null;
  status?: string | null;
  type?: string | null;
  actor_id?: string | null;
  sender_id?: string | null;
  optimistic_state?: 'pending' | 'sent' | 'failed';
}

export interface ChatSendResponse {
  ok: boolean;
  status?: number;
  message_id?: string | null;
  user_message_id?: string | null;
  assistant_message_id?: string | null;
  conversation_id?: string | null;
  client_msg_id?: string | null;
  user_seq?: number | null;
  assistant_seq?: number | null;
  workflow_id?: string | null;
  surface?: string | null;
  ts?: unknown;
  owner_id?: string | null;
  acting_as?: string | null;
  error?: string | null;
}

// ─── Live Agents Room & Versioned Boards (/v1/agents, /v1/agents/boards) ───

export interface AgentRoomNode {
  id: string;
  kind: 'session' | 'automation' | string;
  surface?: string;
  name?: string;
  title?: string;
  state: 'work' | 'wait' | 'fail' | 'idle' | string;
  task?: string;
  done?: number;
  all?: number;
  need?: string;
  needs?: string[];
  error?: string;
  project?: string;
  moved_at?: number;
  online?: boolean;
  mode?: string;
  label?: string;
  control?: Record<string, unknown>;
}

export interface AgentRoomLink {
  id: string;
  from: string;
  to: string;
  about?: string;
  expects?: 'answer' | 'check' | string;
  at?: number;
}

export interface AgentsRoomSnapshot {
  ok: boolean;
  building: boolean;
  version: number;
  built_at?: number;
  age_s?: number;
  fresh?: boolean;
  first?: boolean;
  nodes: AgentRoomNode[];
  links: AgentRoomLink[];
  counts?: Record<string, number>;
}

export interface AgentBoardPair {
  id: string;
  a: string;
  b: string;
  name?: string;
  goal?: string;
}

export interface AgentBoard {
  id: string;
  name: string;
  goal?: string;
  color: 'blue' | 'violet' | 'green' | 'amber' | 'red' | 'gray' | string;
  agents: Record<string, { x: number; y: number }>;
  pairs: AgentBoardPair[];
}

export interface AgentsBoardsResponse {
  ok: boolean;
  version: number;
  boards: AgentBoard[];
  names: Record<string, string>;
}

export interface AgentsBoardSaveResult {
  ok: boolean;
  conflict: boolean;
  status: number;
  version?: number | null;
  boards?: AgentBoard[] | null;
  names?: Record<string, string> | null;
  error?: string | null;
}

export type AgentNode = AgentRoomNode;
export type AgentLink = AgentRoomLink;
export type AgentsRoomResponse = AgentsRoomSnapshot;
export type SaveAgentsBoardsResponse = AgentsBoardSaveResult;

// ─── Ecosystem Settings, BYOLLM, MCP & Extensions ──────────────────────────

export interface DesktopSettings {
  gateway_url: string;
  panel_url: string;
  theme: ThemeMode;
  effects_mode?: 'auto' | 'on' | 'off';
  language: LanguageMode;
  default_agent_mode: AgentMode;
  default_model_tier: ModelTier;
  marathon_mode: boolean;
  show_thinking: boolean;
  show_kernel_notes: boolean;
  auto_approve_reads: boolean;
  terminal_shell: string;
  terminal_font_size: number;
  terminal_scrollback?: number;
  memory_limit_mb?: number;
  notify_mirror?: 'off' | 'tg' | 'panel' | 'both';
  editor_font_size: number;
  editor_word_wrap: boolean;
  editor_show_hidden: boolean;
  notifications_desktop: boolean;
  notifications_sound: boolean;
  coding_remote_sync: boolean;
  compact_sidebar: boolean;
  onboarding_completed?: boolean;
  enabled_modules?: DesktopEnabledModules;
}

export interface SystemResourcesInfo {
  total_memory_mb: number;
  available_memory_mb: number;
  cpu_cores: number;
  os: string;
  arch: string;
  configured_memory_limit_mb: number;
}

export interface DesktopInfo {
  app_name: string;
  version: string;
  platform: string;
  panel_url: string;
  mode: string;
}

export interface ByollmProfile {
  id: string;
  name: string;
  provider: string;
  model: string;
  api_key?: string;
  base_url?: string;
  is_local: boolean;
}

export interface ByollmConfig {
  enabled?: boolean;
  mode?: 'imperal' | 'byollm';
  fallback?: 'platform' | 'error';
  purpose?: 'all' | 'chat' | 'code';
  provider:
    | 'imperal_cloud'
    | 'anthropic'
    | 'openai'
    | 'gemini'
    | 'openrouter'
    | 'groq'
    | 'local_ollama'
    | 'local_lmstudio'
    | 'local_vllm'
    | 'ollama'
    | 'lm_studio';
  api_key?: string;
  model: string;
  base_url?: string;
  is_local: boolean;
  local_detected_models?: string[];
  status: 'ready' | 'error' | 'untested';
  active_profile?: string;
  profiles?: ByollmProfile[] | Record<string, ByollmProfile>;
  local_proxy_port?: number;
  keychain_backed?: boolean;
}

// ─── Cloud Account-Synced BYOLLM (/v1/me/llm*) ─────────────────────────────

export type CloudByollmProviderId =
  | 'openrouter'
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'groq'
  | 'qwen'
  | 'kimi'
  | 'zhipu'
  | 'openai_compatible';

export type ReasoningEffort = 'auto' | 'off' | 'low' | 'medium' | 'high';
export type FallbackMode = 'platform' | 'error';
export type AnswerCheckerMode = 'platform' | 'custom';
export type ByollmSlotKey = 'main_model' | 'fast_model' | 'reasoning_model' | 'answer_checker';

export interface CloudByollmProviderState {
  has_key: boolean;
  key_hint: string;
  auth_mode: string;
  base_url: string;
  verified_at?: string | null;
  models_count?: number;
}

export interface CloudByollmModelSlot {
  provider: string;
  model: string;
  reasoning_effort: ReasoningEffort;
  /** gateway b866bf6: the saved model was found in the user's catalog for this slot (false = not checked) */
  verified?: boolean;
}

export interface CloudByollmAnswerCheckerSlot {
  mode: AnswerCheckerMode;
  provider: string;
  model: string;
  reasoning_effort: ReasoningEffort;
  verified_structured_output: boolean;
}

export interface CloudByollmModelsConfig {
  main_model: CloudByollmModelSlot;
  fast_model: CloudByollmModelSlot;
  reasoning_model: CloudByollmModelSlot;
  answer_checker: CloudByollmAnswerCheckerSlot;
}

export interface CloudByollmConfig {
  enabled: boolean;
  fallback_mode: FallbackMode;
  providers: Record<string, CloudByollmProviderState>;
  models: CloudByollmModelsConfig;
  updated_at?: string | null;
}

export interface CloudByollmModelCapabilities {
  tools: boolean;
  tool_choice?: boolean;
  structured_output: boolean;
  reasoning: boolean;
  vision?: boolean;
}

export interface CloudByollmModelPricing {
  prompt?: number | null;
  completion?: number | null;
  prompt_per_1m?: number | null;
  completion_per_1m?: number | null;
}

export interface CloudByollmModelItem {
  id: string;
  name: string;
  provider: string;
  context_length: number;
  capabilities: CloudByollmModelCapabilities;
  pricing_per_1m?: CloudByollmModelPricing | null;
  created?: number | null;
  /** gateway b866bf6: the slots this model may hold (main_model | fast_model | reasoning_model | answer_checker) */
  eligible_slots?: string[];
  /** present once the live test ran: true = it passed the kernel's own forced tool call, false = it failed */
  verified?: boolean;
}

export type CloudByollmModel = CloudByollmModelItem;

export interface CloudByollmModelsResponse {
  models: CloudByollmModelItem[];
  count: number;
  slot: string;
  errors: Record<string, string>;
}

export interface CloudByollmTestRequest {
  provider: string;
  api_key?: string;
  base_url?: string;
  model?: string;
  check_structured_output?: boolean;
  /** main | fast | reasoning | checker (or the *_model / answer_checker names); default main */
  slot?: string;
}

export interface CloudByollmTestResponse {
  ok: boolean;
  error_code?: string;
  message?: string;
  hint?: string;
  latency_ms?: number;
  provider?: string;
  model?: string;
  key_hint?: string;
  models_count?: number;
  models?: CloudByollmModelItem[];
  tools_supported?: boolean;
  structured_output_supported?: boolean;
  slot?: string;
}

export interface CloudByollmUpdatePayload {
  enabled?: boolean;
  fallback_mode?: FallbackMode;
  providers?: Record<
    string,
    {
      api_key?: string | null;
      base_url?: string | null;
      auth_mode?: string;
      verified_at?: string | null;
      models_count?: number;
    }
  >;
  models?: {
    main_model?: CloudByollmModelSlot | null;
    fast_model?: CloudByollmModelSlot | null;
    reasoning_model?: CloudByollmModelSlot | null;
    answer_checker?: {
      mode: AnswerCheckerMode;
      provider?: string;
      model?: string;
      reasoning_effort?: ReasoningEffort;
    };
  };
}

export interface OpenRouterOAuthStartResponse {
  authorize_url: string;
  auth_url?: string;
  state: string;
  expires_in: number;
}

export interface OpenRouterOAuthExchangeResponse {
  ok: boolean;
  connected: boolean;
  provider: string;
  auth_mode: string;
  key_hint: string;
  models_count: number;
  models: CloudByollmModelItem[];
  config: CloudByollmConfig;
}

export interface LocalProviderProbe {
  id: 'ollama' | 'lm_studio';
  label: string;
  endpoint: string;
  ok: boolean;
  latency_ms: number;
  models: string[];
  error?: string | null;
}

export interface OAuthLoopbackSession {
  session_id: string;
  callback_url: string;
  port: number;
}

export interface OAuthLoopbackResult {
  ok: boolean;
  code?: string | null;
  state?: string | null;
  error?: string | null;
}

export interface VoiceOption {
  id: string;
  label: string;
  language?: string;
  gender?: string;
}

export interface VoiceReplyPref {
  reply_mode: 'off' | 'on' | 'always' | 'when_spoken' | string;
  voice_reply_mode?: 'off' | 'on' | 'always' | 'when_spoken' | string;
  voice?: string;
}

export interface AutomationItem {
  id: string;
  user_id?: string;
  tenant_id?: string;
  prompt: string;
  trigger_filter?: Record<string, unknown> | string | null;
  actions?: unknown[];
  interpretation?: Record<string, unknown> | string | null;
  cooldown_seconds?: number;
  max_per_hour?: number;
  max_iterations?: number;
  status: 'active' | 'paused' | string;
  notify_mode?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ExtensionPanelSlotConfig {
  panel_id: string;
  title?: string;
  icon?: string;
  default_width?: number;
  min_width?: number;
  max_width?: number;
  center_overlay?: boolean;
}

export interface ExtensionUiManifest {
  panels?: {
    left?: ExtensionPanelSlotConfig;
    center?: ExtensionPanelSlotConfig;
    right?: ExtensionPanelSlotConfig;
    overlay?: ExtensionPanelSlotConfig;
    [slot: string]: ExtensionPanelSlotConfig | undefined;
  };
  refresh?: string;
}

export interface InstalledExtensionItem {
  app_id: string;
  name: string;
  description: string;
  icon?: string;
  category?: string;
  enabled: boolean;
  owner_id?: string;
  is_owner?: boolean;
  is_installed?: boolean;
  installed?: boolean;
  is_system?: boolean;
  hidden?: boolean;
  is_hidden?: boolean;
  visibility?: string;
  is_marketplace?: boolean;
  ui?: ExtensionUiManifest;
  tools?: MarketplaceToolInfo[];
}

export interface ChatAttachment {
  id: string;
  name: string;
  path?: string;
  size: number;
  mime?: string;
  previewText?: string;
}

export interface FileRef {
  file_id: string;
  document_id?: string | null;
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256?: string | null;
  status: string;
  project_id?: string | null;
  conversation_id?: string | null;
  owner_id?: string | null;
  owner_label?: string | null;
  created_at?: string | null;
  access?: ResourceAccess | null;
  /** Legacy compatibility aliases used by existing attachment chips & chat payloads */
  name?: string;
  size?: number;
}

export interface ChatAttachmentRef {
  file_id: string;
  document_id?: string | null;
  name: string;
  filename?: string;
  mime_type?: string;
  size?: number;
  size_bytes?: number;
  sha256?: string | null;
  status?: string;
}

export interface ChatUploadedAttachment {
  file_id: string;
  name: string;
  mime_type?: string;
  size?: number;
}

export interface ChatFileUploadRejected {
  name?: string;
  reason?: string;
  message?: string;
  error?: string;
}

export interface ChatFileUploadResult {
  ok: boolean;
  status: number;
  payment_required: boolean;
  items: ChatUploadedAttachment[];
  rejected: ChatFileUploadRejected[];
  error?: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  type?: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  enabled?: boolean;
  status: 'connected' | 'disconnected' | 'error' | 'configured';
  tool_count?: number;
  tools_count?: number;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface MarketplaceToolInfo {
  name: string;
  description?: string;
  price?: number;
}

export interface MarketplaceApp {
  app_id: string;
  display_name: string;
  short_description: string;
  description?: string;
  long_description?: string;
  category: string;
  category_id?: string;
  category_name?: string;
  category_icon?: string;
  category_group?: string;
  icon?: string;
  screenshots?: string[];
  website_url?: string;
  support_url?: string;
  git_url?: string;
  pricing_model: string;
  pricing_config?: Record<string, unknown>;
  install_count: number;
  total_actions: number;
  avg_rating: number;
  review_count: number;
  featured: boolean;
  tags: string[];
  developer_id: string;
  developer_name: string;
  developer_nickname?: string;
  developer_email?: string;
  developer_tier?: string;
  developer_apps_count?: number;
  developer_joined?: string;
  tools?: MarketplaceToolInfo[];
  version?: string;
  changelog?: string;
  tool_count?: number;
  price_range?: [number, number] | null;
  is_installed?: boolean | null;
  is_system?: boolean;
  system?: boolean;
  hidden?: boolean;
  is_hidden?: boolean;
  internal?: boolean;
  is_internal?: boolean;
  is_public?: boolean;
  listed?: boolean;
  published?: boolean;
  visibility?: string;
  status?: string;
  created_at: string;
  updated_at?: string;
}

export interface MarketplaceListResponse {
  apps: MarketplaceApp[];
  total: number;
  page: number;
  per_page: number;
  pages: number;
}

export interface MarketplaceCategoryCount {
  category: string;
  count: number;
  name?: string;
  description?: string;
  icon?: string;
  group?: string;
  group_name?: string;
}

export interface MarketplaceReview {
  id?: string;
  review_id?: string;
  user_id?: string;
  author_name?: string;
  author_nickname?: string;
  nickname?: string;
  rating: number;
  title?: string;
  comment?: string;
  body?: string;
  verified?: boolean;
  verified_install?: boolean;
  created_at?: string;
}

export interface ExtensionApp extends MarketplaceApp {
  id?: string;
  title?: string;
  name?: string;
  installed?: boolean;
  enabled?: boolean;
  author?: string;
  declarative_ui?: boolean;
  ui?: ExtensionUiManifest;
}

// ─── Orchestra Rooms (team-work-spec-v2 §12.13 / §12.13.1) ──────────────────

export type OrchestraRole = 'master' | 'leads' | 'checks' | 'helps';

export type OrchestraRoomActOp = 'open' | 'join' | 'leave' | 'order';

export interface OrchestraRoomMember {
  session: string;
  role: OrchestraRole | string;
  joined_at?: string;
  reports_to?: string | null;
}

export interface OrchestraRoom {
  id: string;
  name?: string;
  goal?: string;
  board?: string;
  members?: OrchestraRoomMember[];
  order?: string[];
}

export interface OrchestraSessionRoomEntry {
  room: string;
  name?: string;
  role: OrchestraRole | string;
  reports_to?: string | null;
}

export interface OrchestraRoomsHttpResult {
  status: number;
  ok: boolean;
  version: number;
  rooms: OrchestraRoom[];
  conflict?: boolean;
  detail?: unknown;
  error?: string | null;
}

export interface OrchestraSessionRoomsHttpResult {
  status: number;
  ok: boolean;
  version: number;
  in: OrchestraSessionRoomEntry[];
  detail?: unknown;
  error?: string | null;
}

export interface OrchestraRoomActPayload {
  op: OrchestraRoomActOp;
  room: string;
  version: number;
  name?: string;
  goal?: string;
  board?: string;
  session?: string;
  role?: OrchestraRole;
  order?: string[];
}

export interface OrchestraRoomState {
  sessionId: string;
  available: boolean | null; // null = not loaded yet; true = ok; false = gateway unavailable/error
  version: number;
  inRooms: OrchestraSessionRoomEntry[];
  rooms: OrchestraRoom[];
  error: string;
}

// ─── Centralized Sharing v1 (/v1/shares, Imperal Core — separate from sharelock) ───

export type CentralShareResourceType =
  | 'conversation'
  | 'project'
  | 'agent'
  | 'account'
  | 'file'
  | 'room'
  | 'board'
  | string;

export type CentralShareRight = 'view' | 'work' | 'decide' | 'manage';
export type CentralShareRole = CentralShareRight | 'viewer' | 'commenter' | 'editor' | 'admin' | string;
export type CentralShareGranteeKind = 'user' | 'agent';

export interface CentralShareGrant {
  id: string;
  resource_type: CentralShareResourceType;
  resource_id: string;
  resource_label?: string | null;
  resource_title?: string | null;
  right: CentralShareRight;
  role: CentralShareRole;
  grantee_kind: CentralShareGranteeKind;
  grantee_type?: 'user' | 'agent' | 'email' | 'group' | 'link' | string;
  grantee_id?: string | null;
  invite_email?: string | null;
  grantee_email?: string | null;
  grantee_label?: string | null;
  owner_id?: string | null;
  owner_label?: string | null;
  granted_by?: string | null;
  granted_by_label?: string | null;
  direction?: 'outgoing' | 'incoming' | string;
  status?: 'active' | 'pending' | 'revoked' | 'expired' | string;
  surface?: string | null;
  constraints?: Record<string, unknown> | null;
  share_url?: string | null;
  expires_at?: string | number | null;
  created_at?: string | null;
  updated_at?: string | null;
  revoked?: boolean;
  access?: ResourceAccess | null;
}

export interface SharedWithMeItem {
  share_id: string;
  resource_type: CentralShareResourceType;
  resource_id: string;
  resource_title: string;
  owner_id: string;
  owner_label: string;
  right: CentralShareRight;
  role: ResourceAccessRole | string;
  status: 'active' | 'pending' | 'revoked' | 'expired' | string;
  surface?: string | null;
  via?: ResourceAccessVia | string | null;
  created_at?: string | null;
  updated_at?: string | null;
  access: ResourceAccess;
}

export interface SharedWithMeResponse {
  ok: boolean;
  status: number;
  unsupported?: boolean;
  items: SharedWithMeItem[];
  counts?: {
    total?: number;
    pending?: number;
    active?: number;
    by_type?: Record<string, number>;
  };
  error?: string | null;
}

export interface ShareOpenResponse {
  ok: boolean;
  status: number;
  share?: CentralShareGrant | null;
  resource_type?: CentralShareResourceType | null;
  resource_id?: string | null;
  owner_id?: string | null;
  owner_label?: string | null;
  access?: ResourceAccess | null;
  error?: string | null;
}

export interface ShareResendResponse {
  ok: boolean;
  status: number;
  share_id: string;
  share?: CentralShareGrant | null;
  error?: string | null;
}

export interface CentralShareCreatePayload {
  resource_type: CentralShareResourceType;
  resource_id: string;
  resource_label?: string;
  grantee_kind?: CentralShareGranteeKind;
  grantee_id?: string;
  grantee_label?: string;
  right?: CentralShareRight;
  constraints?: Record<string, unknown> | null;
  expires_at?: string;
  /** Legacy compatibility aliases mapped to canonical fields in api.ts */
  role?: CentralShareRole;
  grantee_type?: 'user' | 'agent' | 'email' | 'group' | 'link' | string;
  grantee_email?: string;
  label?: string;
  expires_in_seconds?: number;
}

export interface CentralShareListResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  shares: CentralShareGrant[];
  version?: number;
  error?: string | null;
}

export interface CentralShareMutationResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  share: CentralShareGrant | null;
  error?: string | null;
}

export interface CentralShareRevokeResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  share_id: string;
  error?: string | null;
}

export interface PresenceParticipant {
  user_id?: string;
  session_id?: string;
  label?: string;
  kind?: 'user' | 'agent' | string;
  surface?: string;
  status?: 'active' | 'idle' | 'typing' | 'working' | string;
  device_id?: string;
  last_seen?: string;
}

export interface PresenceHeartbeatPayload {
  resource_type: 'conversation' | 'project' | 'agent' | 'file' | string;
  resource_id: string;
  owner_id?: string | null;
  session_id?: string | null;
  device_id?: string | null;
  surface?: string | null;
  status?: 'active' | 'idle' | 'typing' | string;
}

export interface PresenceSnapshot {
  ok: boolean;
  status: number;
  resource_type: string;
  resource_id: string;
  participants: PresenceParticipant[];
  error?: string | null;
}
