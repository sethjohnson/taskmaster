export type SourceKind = 'local' | 'github';

export type TaskStatus =
  | 'triage'
  | 'ready'
  | 'deferred'
  | 'claimed'
  | 'waiting_on_human'
  | 'waiting_on_agent'
  | 'in_review'
  | 'done'
  | 'wont_do';

export type OwnerType = 'human' | 'agent' | 'shared';
export type DaySlot = 'day' | 'evening';
export type RecurrenceMode = 'after_completion' | 'on_schedule';
export type TaskSize = 's' | 'm' | 'l';
export type AreaKind = 'life' | 'work';

export interface AreaRecord {
  key: string;
  label: string;
  kind: AreaKind;
  color: string | null;
  sort: number;
  archived: boolean;
}

export interface TaskLink {
  label: string;
  url: string;
  kind?: 'url' | 'file' | 'discord' | 'gmail' | 'github' | 'commit' | 'mailto' | 'calendar';
}

export interface CalendarEventDiscrepancy {
  kind: 'time_mismatch' | 'date_mismatch' | 'cancelled' | 'location_note';
  summary: string;
  email_url?: string | null;
  email_subject?: string | null;
  detected_at: string;
}

export interface CalendarEventRecord {
  id: string;
  calendar_id: string;
  gcal_event_id: string;
  summary: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  status: 'confirmed' | 'tentative' | 'cancelled';
  html_link: string | null;
  attachments: TaskLink[];
  notes: string[];
  discrepancy: CalendarEventDiscrepancy | null;
  synced_at: string;
}

export interface UpsertCalendarEventInput {
  calendar_id: string;
  gcal_event_id: string;
  summary: string;
  description?: string;
  location?: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  status?: 'confirmed' | 'tentative' | 'cancelled';
  html_link?: string | null;
}

export type ChecklistItemKind = 'step' | 'decision';
export type UnpackDetailLevel = 'light' | 'standard' | 'detailed';

export interface DecisionOption {
  key: string;
  label: string;
  title?: string | null;
  done_when?: string | null;
  note?: string | null;
}

export interface ChecklistAutoCheckProof {
  gmail_msg_id?: string;
  subject?: string;
  from?: string | null;
  gmail_url?: string;
}

export interface ChecklistAutoCheck {
  kind: 'gmail';
  query: string;
  subject_regex?: string;
  body_regex?: string;
  timeout_hours?: number;
  followup_label?: string;
  followup_links?: TaskLink[];
  on_match?: 'close' | 'review';
  armed_at?: string | null;
  expires_at?: string | null;
  matched_at?: string | null;
  matched_proof?: ChecklistAutoCheckProof | null;
  timed_out_at?: string | null;
}

export interface ChecklistItem {
  id: string;
  task_id: string;
  label: string;
  checked: boolean;
  position: number;
  kind?: ChecklistItemKind;
  options?: DecisionOption[] | null;
  selected_option?: string | null;
  when_decision_id?: string | null;
  when_option?: string | null;
  links?: TaskLink[];
  auto_check?: ChecklistAutoCheck | null;
  child_task_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChecklistItemInput {
  id?: string;
  key?: string;
  label: string;
  checked?: boolean;
  position?: number;
  kind?: ChecklistItemKind;
  options?: DecisionOption[] | null;
  selected_option?: string | null;
  when_decision_id?: string | null;
  when_decision_key?: string | null;
  when_option?: string | null;
  links?: TaskLink[];
  auto_check?: ChecklistAutoCheck | null;
  child_task_id?: string | null;
}

export interface UnpackPlanDraft {
  guidance: string;
  done_when: string | null;
  links: TaskLink[];
  checklist: ChecklistItemInput[];
  detail_level: UnpackDetailLevel;
  model?: string | null;
  used_gmail_context?: boolean;
  used_monarch_context?: boolean;
}

export interface UnpackStepInput {
  mode?: 'empty' | 'ollama';
  detail_level?: UnpackDetailLevel;
  plan_today?: boolean;
  include_gmail_context?: boolean;
  include_monarch_context?: boolean;
  actor?: string;
  client_mutation_id?: string;
}

export interface ReplanTaskInput {
  detail_level?: UnpackDetailLevel;
  replace_checklist?: boolean;
  include_gmail_context?: boolean;
  include_monarch_context?: boolean;
  actor?: string;
}

export interface FoldBackInput {
  preserve_notes?: boolean;
  actor?: string;
  client_mutation_id?: string;
}

export interface AgentLease {
  task_id: string;
  agent_id: string;
  session_id: string | null;
  workspace: string | null;
  branch: string | null;
  acquired_at: string;
  heartbeat_at: string;
  expires_at: string;
}

export interface TaskEvent {
  id: number;
  task_id: string;
  actor: string;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface TaskRecord {
  id: string;
  num: number;
  source_kind: SourceKind;
  external_ref: string | null;
  ext_updated_at: string | null;
  ext_snapshot_json: string | null;
  parent_id: string | null;
  title: string;
  notes: string;
  area: string | null;
  component: string | null;
  tags: string[];
  is_list: boolean;
  status: TaskStatus;
  owner_type: OwnerType;
  assignee: string | null;
  size: TaskSize | null;
  priority: number;
  defer_at: string | null;
  planned_for: string | null;
  day_slot: DaySlot | null;
  deadline_at: string | null;
  rrule: string | null;
  recurrence_mode: RecurrenceMode | null;
  done_when: string | null;
  links: TaskLink[];
  rev: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface TaskView extends TaskRecord {
  checklist: ChecklistItem[];
  blocked_by: string[];
  blocking: string[];
  lease: AgentLease | null;
  is_overdue: boolean;
  is_available: boolean;
  review_note?: string | null;
  review_previous_status?: TaskStatus | null;
}

export interface CreateTaskInput {
  id?: string;
  client_mutation_id?: string;
  source_kind?: SourceKind;
  external_ref?: string | null;
  ext_updated_at?: string | null;
  ext_snapshot_json?: string | null;
  parent_id?: string | null;
  title: string;
  notes?: string;
  area?: string | null;
  component?: string | null;
  tags?: string[];
  is_list?: boolean;
  status?: TaskStatus;
  owner_type?: OwnerType;
  assignee?: string | null;
  size?: TaskSize | null;
  priority?: number;
  defer_at?: string | null;
  planned_for?: string | null;
  day_slot?: DaySlot | null;
  deadline_at?: string | null;
  rrule?: string | null;
  recurrence_mode?: RecurrenceMode | null;
  done_when?: string | null;
  links?: TaskLink[];
  checklist?: Array<string | ChecklistItemInput>;
  blocked_by?: string[];
  actor?: string;
}

export interface UpdateTaskInput {
  client_mutation_id?: string;
  title?: string;
  notes?: string;
  area?: string | null;
  component?: string | null;
  tags?: string[];
  is_list?: boolean;
  status?: TaskStatus;
  owner_type?: OwnerType;
  assignee?: string | null;
  size?: TaskSize | null;
  priority?: number;
  parent_id?: string | null;
  defer_at?: string | null;
  planned_for?: string | null;
  day_slot?: DaySlot | null;
  deadline_at?: string | null;
  rrule?: string | null;
  recurrence_mode?: RecurrenceMode | null;
  done_when?: string | null;
  links?: TaskLink[];
  checklist?: Array<string | ChecklistItemInput>;
  ext_updated_at?: string | null;
  ext_snapshot_json?: string | null;
  actor?: string;
  reason?: string;
}

export interface ClaimTaskInput {
  client_mutation_id?: string;
  agent_id: string;
  session_id?: string | null;
  workspace?: string | null;
  branch?: string | null;
  ttl_seconds?: number;
}

export interface HandoffInput {
  client_mutation_id?: string;
  to: 'human' | 'agent';
  assignee?: string | null;
  reason: string;
  actor?: string;
  release_lease?: boolean;
}

export interface CompleteTaskInput {
  client_mutation_id?: string;
  status?: 'done' | 'wont_do';
  close_reason?: 'completed' | 'not_planned' | 'duplicate';
  cascade_children?: 'close' | 'detach';
  actor?: string;
  proof?: Record<string, unknown> | null;
  note?: string;
}

export interface SyncDelta {
  seq: number;
  entity_type: 'task' | 'checklist' | 'dependency' | 'lease';
  entity_id: string;
  op: 'upsert' | 'delete';
  payload: Record<string, unknown>;
  created_at: string;
}

export interface SyncResponse {
  latest_seq: number;
  deltas: SyncDelta[];
}

export interface ListFilter {
  view?: 'inbox' | 'today' | 'ready' | 'waiting' | 'review' | 'errands' | 'all' | 'closed';
  area?: string;
  component?: string;
  status?: TaskStatus;
  owner_type?: OwnerType;
  source_kind?: SourceKind;
  assignee?: string;
  now?: string;
}

export interface TemplateItemSpec {
  title: string;
  checklist?: string[];
  defer_offset_days?: number | null;
  planned_offset_days?: number | null;
  deadline_offset_days?: number | null;
  owner_type?: OwnerType;
}

export interface TaskTemplate {
  id: string;
  name: string;
  area: string;
  owner_type: OwnerType;
  notes: string;
  items: TemplateItemSpec[];
  created_at: string;
}

export interface VerificationRule {
  id: string;
  task_id: string;
  kind: 'webhook' | 'gmail' | 'github';
  matcher: Record<string, unknown>;
  action: 'close' | 'review' | 'unblock';
  has_secret: boolean;
  enabled: boolean;
  created_at: string;
}

export interface ExtPushQueueItem {
  id: number;
  task_id: string;
  op: 'close' | 'reopen' | 'sync_labels';
  payload: Record<string, unknown>;
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  created_at: string;
}

export const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set(['done', 'wont_do']);
export const ACTIVE_OPEN_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'triage',
  'ready',
  'deferred',
  'claimed',
  'waiting_on_human',
  'waiting_on_agent',
  'in_review',
]);

export type FlightRouteType = 'domestic' | 'international' | 'transborder';
export type FlightPace = 'tight' | 'balanced' | 'relaxed';
export type FlightCongestionLevel = 'low' | 'moderate' | 'heavy' | 'peak';
export type FlightDepartureOrigin = 'current' | 'home' | 'work' | 'other';
export type FlightTransportMode = 'transit' | 'dropoff' | 'rideshare' | 'park_and_ride';
export type AirportMealWindow = 'breakfast' | 'lunch' | 'dinner' | 'coffee' | 'drinks' | 'any';
export type AirportSpotPace = 'fast' | 'medium' | 'sitdown';

export interface AirportSpotRecord {
  id: string;
  airport_iata: string;
  name: string;
  concourse: string | null;
  gate_hint: string | null;
  meals: AirportMealWindow[];
  min_minutes: number;
  max_minutes: number | null;
  pace: AirportSpotPace;
  priority: number;
  notes: string;
  maps_query: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateAirportSpotInput {
  id?: string;
  airport_iata: string;
  name: string;
  concourse?: string | null;
  gate_hint?: string | null;
  meals?: AirportMealWindow[];
  min_minutes?: number;
  max_minutes?: number | null;
  pace?: AirportSpotPace;
  priority?: number;
  notes?: string;
  maps_query?: string | null;
}

export interface UpdateAirportSpotInput {
  airport_iata?: string;
  name?: string;
  concourse?: string | null;
  gate_hint?: string | null;
  meals?: AirportMealWindow[];
  min_minutes?: number;
  max_minutes?: number | null;
  pace?: AirportSpotPace;
  priority?: number;
  notes?: string;
  maps_query?: string | null;
}

export interface RecommendedAirportSpot {
  spot: AirportSpotRecord;
  reason: string;
  maps_url: string;
  fits_time: boolean;
}

export interface FlightFastTrackProfile {
  precheck?: boolean;
  global_entry?: boolean;
  clear?: boolean;
  priority?: boolean;
}

export interface FlightRecord {
  id: string;
  flight_number: string;
  carrier_code: string;
  carrier_name: string;
  origin_iata: string;
  origin_city: string;
  dest_iata: string;
  dest_city: string;
  route_type: FlightRouteType;
  departure_at: string;
  arrival_at: string | null;
  terminal: string | null;
  gate: string | null;
  bag_drop_area: string | null;
  boarding_zone: string | null;
  seat: string | null;
  cabin: string | null;
  confirmation_code: string | null;
  e_ticket: string | null;
  has_checked_bag: boolean;
  fast_track: FlightFastTrackProfile;
  pace: FlightPace;
  lounge_minutes: number;
  transit_minutes: number;
  departure_from: FlightDepartureOrigin;
  departure_from_label: string | null;
  transport_mode: FlightTransportMode;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface CreateFlightInput {
  id?: string;
  flight_number: string;
  carrier_code?: string;
  carrier_name?: string;
  origin_iata: string;
  origin_city?: string;
  dest_iata: string;
  dest_city?: string;
  route_type?: FlightRouteType;
  departure_at: string;
  arrival_at?: string | null;
  terminal?: string | null;
  gate?: string | null;
  bag_drop_area?: string | null;
  boarding_zone?: string | null;
  seat?: string | null;
  cabin?: string | null;
  confirmation_code?: string | null;
  e_ticket?: string | null;
  has_checked_bag?: boolean;
  fast_track?: FlightFastTrackProfile;
  pace?: FlightPace;
  lounge_minutes?: number;
  transit_minutes?: number;
  departure_from?: FlightDepartureOrigin;
  departure_from_label?: string | null;
  transport_mode?: FlightTransportMode;
  notes?: string;
}

export interface UpdateFlightInput {
  flight_number?: string;
  carrier_code?: string;
  carrier_name?: string;
  origin_iata?: string;
  origin_city?: string;
  dest_iata?: string;
  dest_city?: string;
  route_type?: FlightRouteType;
  departure_at?: string;
  arrival_at?: string | null;
  terminal?: string | null;
  gate?: string | null;
  bag_drop_area?: string | null;
  boarding_zone?: string | null;
  seat?: string | null;
  cabin?: string | null;
  confirmation_code?: string | null;
  e_ticket?: string | null;
  has_checked_bag?: boolean;
  fast_track?: FlightFastTrackProfile;
  pace?: FlightPace;
  lounge_minutes?: number;
  transit_minutes?: number;
  departure_from?: FlightDepartureOrigin;
  departure_from_label?: string | null;
  transport_mode?: FlightTransportMode;
  notes?: string;
}

export interface AirportCheckpointWait {
  checkpoint: string;
  is_open: boolean;
  wait_minutes: number | null;
  general: boolean;
  precheck: boolean;
  clear: boolean;
  spot_saver: boolean;
  premium: boolean;
  updated_at: string | null;
}

export interface FlightWaveSummary {
  airport_iata: string;
  window_start: string;
  window_end: string;
  provider: 'aerodatabox' | 'airlabs' | 'heuristic';
  departing_flights: number;
  estimated_seats: number;
  widebody_flights: number;
  international_flights: number;
  congestion_level: FlightCongestionLevel;
  congestion_score: number;
  bag_drop_extra_min: number;
  security_extra_min: number;
  reason: string;
  fetched_at: string;
  cached: boolean;
}

export interface FlightTimelineMilestone {
  key:
    | 'leave_home'
    | 'airport_arrival'
    | 'bag_drop_limit'
    | 'security'
    | 'boarding'
    | 'gate_closed'
    | 'departure'
    | 'arrival';
  label: string;
  time: string;
  iso: string | null;
  detail: string;
  highlight?: 'primary' | 'danger' | 'muted';
  is_next?: boolean;
  status?: 'done' | 'next' | 'upcoming';
  minutes_until?: number | null;
}

export interface FlightNextAction {
  key: FlightTimelineMilestone['key'];
  label: string;
  time: string;
  detail: string;
  minutes_until: number | null;
}

export interface FlightLiveArrival {
  terminal: string | null;
  gate: string | null;
  baggage_belt: string | null;
  revised_arrival_at: string | null;
  runway_arrival_at: string | null;
  status: string | null;
  concourse_hint: string | null;
  fetched_at: string;
}

export interface FlightTimelineComputed {
  milestones: FlightTimelineMilestone[];
  next_action: FlightNextAction | null;
  at_airport?: boolean;
  past_security?: boolean;
  boarding_in_minutes: number | null;
  group_boarding_offset_min: number;
  group_boarding_in_minutes: number | null;
  gate_close_in_minutes: number | null;
  live_arrival?: FlightLiveArrival | null;
  recommended_arrival_iso: string;
  leave_home_iso: string;
  bag_drop_limit_iso: string | null;
  boarding_iso: string;
  gate_closed_iso: string;
  lead_time_minutes: number;
  breakdown: {
    bag_drop_min: number;
    security_min: number;
    passport_min: number;
    walk_min: number;
    buffer_min: number;
    lounge_min: number;
    transit_min: number;
    transport_overhead_min: number;
    live_tsa_used: boolean;
    recommended_checkpoint: string | null;
    recommended_dropoff: string | null;
  };
  wave: FlightWaveSummary;
  live_waits: AirportCheckpointWait[];
}

export interface FlightView extends FlightRecord {
  timeline: FlightTimelineComputed;
}
