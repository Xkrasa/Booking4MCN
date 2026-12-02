/* eslint-disable */
/** auto generated, do not edit */
import { sql } from 'drizzle-orm';
import { bigint, boolean, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, uniqueIndex, uuid, varchar, customType } from "drizzle-orm/pg-core"

export const customTimestamptz = customType<{
  data: Date;
  driverData: string;
  config: { precision?: number };
}>({
  dataType(config) {
    const precision = typeof config?.precision !== 'undefined'
      ? ` (${config.precision})`
      : '';
    return `timestamptz${precision}`;
  },
  toDriver(value: Date | string | number) {
    if (value == null) return value as any;
    if (typeof value === 'number') return new Date(value).toISOString();
    if (typeof value === 'string') return value;
    if (value instanceof Date) return value.toISOString();
    throw new Error('Invalid timestamp value');
  },
  fromDriver(value: string | Date): Date {
    if (value instanceof Date) return value;
    return new Date(value);
  },
});

export const debugSlotOpening = pgTable("debug_slot_opening", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingDate: date("booking_date").notNull(),
  technicianId: varchar("technician_id", { length: 64 }).notNull(),
  slotIndex: integer("slot_index").notNull(),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_debug_slot_opening").on(table.bookingDate, table.technicianId, table.slotIndex),
  index("idx_debug_slot_opening_date").on(table.bookingDate),
]);

export const roomGroupBinding = pgTable("room_group_binding", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull(),
  groupName: varchar("group_name", { length: 100 }).notNull(),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_room_group_binding").on(table.roomId, table.groupName),
  index("idx_room_group_binding_group").on(table.groupName),
  foreignKey({
    columns: [table.roomId],
    foreignColumns: [liveRoom.id],
    name: "room_group_binding_room_id_fkey",
  }),
]);

export const bookingConflictStat = pgTable("booking_conflict_stat", {
  id: uuid("id").primaryKey().defaultRandom(),
  domain: varchar("domain", { length: 20 }).notNull(),
  resourceKey: varchar("resource_key", { length: 64 }).notNull(),
  bookingDate: date("booking_date").notNull(),
  slotKey: varchar("slot_key", { length: 32 }).notNull(),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  index("idx_conflict_stat_lookup").on(table.bookingDate, table.resourceKey, table.slotKey),
]);

export const staffRole = pgTable("staff_role", {
  id: uuid("id").primaryKey().defaultRandom(),
  staffId: uuid("staff_id").notNull(),
  role: varchar("role", { length: 30 }).notNull(),
  active: boolean("active").notNull().default(true),
  domainCode: varchar("domain_code", { length: 64 }),
  weekendRotation: boolean("weekend_rotation").notNull().default(false),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_staff_role").on(table.staffId, table.role),
  index("idx_staff_role_lookup").on(table.active),
  index("idx_staff_role_domain_code").on(table.domainCode),
  uniqueIndex("uq_staff_role_domain_code").on(table.role, table.domainCode),
  foreignKey({
    columns: [table.staffId],
    foreignColumns: [staff.id],
    name: "staff_role_staff_id_fkey",
  }),
]);

export const staff = pgTable("staff", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: varchar("user_id", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 100 }).notNull(),
  openId: varchar("open_id", { length: 64 }),
  status: varchar("status", { length: 20 }).notNull().default('active'),
  firstSeenAt: customTimestamptz("first_seen_at", { precision: 6 }).notNull().default(sql`now()`),
  lastSeenAt: customTimestamptz("last_seen_at", { precision: 6 }).notNull().default(sql`now()`),
  reviewedAt: customTimestamptz("reviewed_at", { precision: 6 }),
  artistSlots: varchar("artist_slots", { length: 100 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_staff_user_id").on(table.userId),
  index("idx_staff_status").on(table.status),
]);

export const debugOperatorBan = pgTable("debug_operator_ban", {
  id: uuid("id").primaryKey().defaultRandom(),
  operatorName: varchar("operator_name", { length: 50 }).notNull(),
  tier: varchar("tier", { length: 20 }).notNull(),
  threshold: integer("threshold").notNull(),
  noShowCount: integer("no_show_count").notNull(),
  triggerBookingId: uuid("trigger_booking_id"),
  status: varchar("status", { length: 20 }).notNull().default('active'),
  bannedAt: customTimestamptz("banned_at", { precision: 6 }).notNull().default(sql`now()`),
  liftedAt: customTimestamptz("lifted_at", { precision: 6 }),
  liftedBy: varchar("lifted_by", { length: 100 }),
  liftReason: text("lift_reason"),
  appealStatus: varchar("appeal_status", { length: 20 }).notNull().default('none'),
  appealReason: text("appeal_reason"),
  appealedAt: customTimestamptz("appealed_at", { precision: 6 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_debug_operator_ban_threshold").on(table.operatorName, table.threshold),
  index("idx_debug_operator_ban_lookup").on(table.operatorName, table.status),
]);

export const debugBooking = pgTable("debug_booking", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingDate: date("booking_date").notNull(),
  technicianId: varchar("technician_id", { length: 64 }).notNull(),
  technicianName: varchar("technician_name", { length: 100 }).notNull(),
  slotIndex: integer("slot_index").notNull(),
  slotName: varchar("slot_name", { length: 50 }).notNull(),
  streamerNickname: varchar("streamer_nickname", { length: 100 }).notNull(),
  streamerSphId: varchar("streamer_sph_id", { length: 50 }),
  isNewbie: boolean("is_newbie").notNull().default(false),
  streamerCategory: varchar("streamer_category", { length: 20 }).notNull(),
  /**
   * @type string[]
   */
  debugTypes: jsonb("debug_types").notNull().default('[]'),
  debugOtherNote: text("debug_other_note"),
  operatorName: varchar("operator_name", { length: 50 }).notNull(),
  status: varchar("status", { length: 20 }).notNull().default('confirmed'),
  verdict: varchar("verdict", { length: 20 }),
  attribution: varchar("attribution", { length: 20 }),
  attributionNote: text("attribution_note"),
  lateMinutes: integer("late_minutes"),
  onsiteImage: text("onsite_image"),
  debuggerConfirmedAt: customTimestamptz("debugger_confirmed_at", { precision: 6 }),
  debuggerConfirmedBy: varchar("debugger_confirmed_by", { length: 100 }),
  feedbackImage: text("feedback_image"),
  feedbackGrade: varchar("feedback_grade", { length: 20 }),
  feedbackComment: text("feedback_comment"),
  feedbackAt: customTimestamptz("feedback_at", { precision: 6 }),
  linkedLiveBookingId: uuid("linked_live_booking_id"),
  cancelReason: text("cancel_reason"),
  bookedBy: varchar("booked_by", { length: 64 }),
  beforeImage: text("before_image"),
  isOnlineStreamer: boolean("is_online_streamer"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  index("idx_debug_booking_sph").on(table.streamerSphId),
  index("idx_debug_booking_operator").on(table.operatorName),
  index("idx_debug_booking_slot").on(table.bookingDate, table.technicianId, table.slotIndex, table.status),
  uniqueIndex("uq_debug_booking_technician_slot").on(table.technicianId, table.bookingDate, table.slotIndex),
]);

export const runtimeErrorLog = pgTable("runtime_error_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  fingerprint: varchar("fingerprint", { length: 200 }).notNull().unique(),
  source: varchar("source", { length: 30 }).notNull(),
  message: varchar("message", { length: 500 }).notNull(),
  stack: text("stack"),
  path: varchar("path", { length: 200 }),
  method: varchar("method", { length: 10 }),
  occurrenceCount: integer("occurrence_count").notNull().default(1),
  reportedAt: customTimestamptz("reported_at", { precision: 6 }),
  firstSeenAt: customTimestamptz("first_seen_at", { precision: 6 }).notNull().default(sql`now()`),
  lastSeenAt: customTimestamptz("last_seen_at", { precision: 6 }).notNull().default(sql`now()`),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_runtime_error_fingerprint").on(table.fingerprint),
  index("idx_runtime_error_reported").on(table.reportedAt, table.lastSeenAt),
]);

export const banLiftRecord = pgTable("ban_lift_record", {
  id: uuid("id").primaryKey().defaultRandom(),
  domain: varchar("domain", { length: 20 }).notNull(),
  streamerKey: varchar("streamer_key", { length: 160 }).notNull(),
  sphId: varchar("sph_id", { length: 100 }),
  nickname: varchar("nickname", { length: 100 }),
  scopeKey: varchar("scope_key", { length: 100 }).notNull(),
  liftedBy: varchar("lifted_by", { length: 100 }),
  reason: text("reason"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_ban_lift_scope").on(table.domain, table.streamerKey, table.scopeKey),
]);

export const warehouseSyncState = pgTable("warehouse_sync_state", {
  id: varchar("id", { length: 20 }).primaryKey(),
  lastProbeAt: customTimestamptz("last_probe_at", { precision: 6 }),
  lastSyncAt: customTimestamptz("last_sync_at", { precision: 6 }),
  lastSignature: varchar("last_signature", { length: 200 }),
  lastStatus: varchar("last_status", { length: 20 }),
  lastMessage: text("last_message"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
});

export const streamerWeeklyRevenue = pgTable("streamer_weekly_revenue", {
  id: uuid("id").primaryKey().defaultRandom(),
  sphId: varchar("sph_id", { length: 50 }).notNull(),
  nickname: varchar("nickname", { length: 100 }).notNull(),
  weekStart: date("week_start").notNull(),
  weeklyRevenue: numeric("weekly_revenue").notNull().default('0'),
  weeklyDuration: numeric("weekly_duration").notNull().default('0'),
  syncedAt: customTimestamptz("synced_at", { precision: 6 }).notNull().default(sql`now()`),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("uq_streamer_weekly_rev").on(table.sphId, table.weekStart),
]);

export const bookingAuditLog = pgTable("booking_audit_log", {
  id: varchar("id", { length: 36 }).primaryKey(),
  bookingId: varchar("booking_id", { length: 36 }).notNull(),
  actorId: varchar("actor_id", { length: 50 }).notNull(),
  actorName: varchar("actor_name", { length: 100 }),
  action: varchar("action", { length: 50 }).notNull(),
  beforeState: jsonb("before_state"),
  afterState: jsonb("after_state"),
  reason: text("reason"),
  traceId: varchar("trace_id", { length: 100 }),
  createdAt: customTimestamptz("created_at", { precision: 6 }).notNull().default(sql`now()`),
}, (table) => [
  index("idx_audit_booking_id").on(table.bookingId),
  index("idx_audit_trace_id").on(table.traceId),
]);

export const notificationOutbox = pgTable("notification_outbox", {
  id: varchar("id", { length: 36 }).primaryKey(),
  topic: varchar("topic", { length: 100 }).notNull(),
  payload: jsonb("payload").notNull(),
  status: varchar("status", { length: 20 }).notNull().default('pending'),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  nextAttemptAt: customTimestamptz("next_attempt_at", { precision: 6 }),
  idempotencyKey: varchar("idempotency_key", { length: 200 }).unique(),
  relatedBookingId: varchar("related_booking_id", { length: 36 }),
  createdAt: customTimestamptz("created_at", { precision: 6 }).notNull().default(sql`now()`),
  sentAt: customTimestamptz("sent_at", { precision: 6 }),
  errorMessage: text("error_message"),
  lockedBy: varchar("locked_by", { length: 40 }),
  leaseUntil: customTimestamptz("lease_until", { precision: 6 }),
}, (table) => [
  uniqueIndex("notification_outbox_idempotency_key_key").on(table.idempotencyKey),
  index("idx_outbox_status_next").on(table.status, table.nextAttemptAt),
  index("idx_outbox_related_booking").on(table.relatedBookingId),
  index("idx_outbox_claimable").on(table.status, table.nextAttemptAt, table.leaseUntil),
]);

export const roomMaintenance = pgTable("room_maintenance", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomType: varchar("room_type", { length: 20 }).notNull().default('live'),
  roomId: varchar("room_id").notNull(),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  startMinute: integer("start_minute").notNull().default(0),
  endMinute: integer("end_minute").notNull().default(1440),
  maintenanceType: varchar("maintenance_type", { length: 30 }).notNull().default('repair'),
  reason: text("reason").notNull(),
  contactPerson: varchar("contact_person", { length: 50 }),
  status: varchar("status", { length: 20 }).notNull().default('active'),
  createdBy: varchar("created_by", { length: 100 }),
  createdAt: customTimestamptz("created_at", { precision: 6 }).notNull().default(sql`now()`),
  updatedAt: customTimestamptz("updated_at", { precision: 6 }).notNull().default(sql`now()`),
}, (table) => [
  index("idx_room_maintenance_lookup").on(table.roomId, table.status, table.startDate, table.endDate),
]);

export const makeupStreamerBan = pgTable("makeup_streamer_ban", {
  id: uuid("id").primaryKey().defaultRandom(),
  nickname: varchar("nickname", { length: 100 }).notNull(),
  sphId: varchar("sph_id", { length: 100 }),
  banReason: text("ban_reason"),
  bannedBy: varchar("banned_by", { length: 100 }),
  createdAt: customTimestamptz("created_at", { precision: 6 }).notNull().default(sql`now()`),
  updatedAt: customTimestamptz("updated_at", { precision: 6 }).notNull().default(sql`now()`),
}, (table) => [
  index("idx_makeup_streamer_ban_nickname").on(table.nickname),
  index("idx_makeup_streamer_ban_sph_id").on(table.sphId),
  // Complex index: CREATE UNIQUE INDEX uq_makeup_streamer_ban_system_streamer ON makeup_streamer_ban USING btree (COALESCE(sph_id, ''::character varying), nickname) WHERE ((banned_by)::text = '系统自动'::text),
]);

export const attendanceLog = pgTable("attendance_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingId: uuid("booking_id").notNull().unique(),
  verdict: varchar("verdict", { length: 20 }).notNull(),
  checkedAt: customTimestamptz("checked_at", { precision: 6 }).notNull().default(sql`now()`),
  reason: text("reason"),
  waivedAt: customTimestamptz("waived_at", { precision: 6 }),
  waivedBy: varchar("waived_by", { length: 100 }),
  waiveReason: text("waive_reason"),
  waiveImageUrl: text("waive_image_url"),
}, (table) => [
  uniqueIndex("attendance_log_booking_id_key").on(table.bookingId),
]);

export const makeupAttendance = pgTable("makeup_attendance", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookingId: uuid("booking_id").notNull().unique(),
  bookingDate: date("booking_date").notNull(),
  slotIndex: integer("slot_index").notNull(),
  slotStartMinute: integer("slot_start_minute").notNull(),
  artistName: varchar("artist_name", { length: 100 }).notNull(),
  actualArriveMinute: integer("actual_arrive_minute").notNull(),
  verdict: varchar("verdict", { length: 20 }).notNull(),
  recordedBy: varchar("recorded_by", { length: 100 }),
  createdAt: customTimestamptz("created_at", { precision: 6 }).notNull().default(sql`now()`),
  updatedAt: customTimestamptz("updated_at", { precision: 6 }).notNull().default(sql`now()`),
  reason: text("reason"),
  waivedAt: customTimestamptz("waived_at", { precision: 6 }),
  waivedBy: varchar("waived_by", { length: 100 }),
  waiveReason: text("waive_reason"),
  waiveImageUrl: text("waive_image_url"),
}, (table) => [
  uniqueIndex("makeup_attendance_booking_id_key").on(table.bookingId),
]);

export const liveSlotStatus = pgTable("live_slot_status", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull(),
  bookingDate: date("booking_date").notNull(),
  startHour: integer("start_hour").notNull(),
  endHour: integer("end_hour").notNull(),
  status: varchar("status", { length: 20 }).notNull().default('closed'),
  updatedBy: varchar("updated_by", { length: 100 }),
  createdAt: customTimestamptz("created_at", { precision: 6 }).notNull().default(sql`now()`),
  updatedAt: customTimestamptz("updated_at", { precision: 6 }).notNull().default(sql`now()`),
});

export const conflictLog = pgTable("conflict_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  conflictType: varchar("conflict_type", { length: 10 }).notNull(),
  roomName: varchar("room_name", { length: 100 }).notNull(),
  bookingDate: date("booking_date").notNull(),
  timeSlot: varchar("time_slot", { length: 100 }).notNull(),
  partyAName: varchar("party_a_name", { length: 100 }).notNull(),
  partyAScore: numeric("party_a_score"),
  partyBName: varchar("party_b_name", { length: 100 }).notNull(),
  partyBScore: numeric("party_b_score"),
  winnerName: varchar("winner_name", { length: 100 }).notNull(),
  loserName: varchar("loser_name", { length: 100 }).notNull(),
  relatedStreamerA: varchar("related_streamer_a", { length: 100 }),
  relatedStreamerB: varchar("related_streamer_b", { length: 100 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
});

export const makeupBooking = pgTable("makeup_booking", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull(),
  bookingDate: date("booking_date").notNull(),
  slotIndex: integer("slot_index").notNull(),
  slotName: varchar("slot_name", { length: 50 }).notNull(),
  artistName: varchar("artist_name", { length: 100 }).notNull(),
  associatedSphId: varchar("associated_sph_id", { length: 50 }).notNull(),
  operatorName: varchar("operator_name", { length: 50 }).notNull(),
  status: varchar("status", { length: 20 }).notNull().default('confirmed'),
  bookedBy: varchar("booked_by", { length: 64 }),
  makeupEffect: text("makeup_effect"),
  attendanceStatus: varchar("attendance_status", { length: 20 }),
  makeupEffectImage: text("makeup_effect_image"),
  onscreenImage: text("onscreen_image"),
  associatedNickname: varchar("associated_nickname"),
  cancelReason: text("cancel_reason"),
  bookingType: varchar("booking_type", { length: 20 }).notNull().default('streamer'),
  linkedLiveBookingId: uuid("linked_live_booking_id"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  index("idx_makeup_booking_date_room_slot").on(table.bookingDate, table.roomId, table.slotIndex, table.status),
  index("idx_makeup_booking_assoc_sph").on(table.associatedSphId),
  uniqueIndex("uq_makeup_booking_room_slot").on(table.roomId, table.bookingDate, table.slotIndex),
  foreignKey({
    columns: [table.roomId],
    foreignColumns: [makeupRoom.id],
    name: "makeup_booking_room_id_fkey",
  }),
]);

export const liveBooking = pgTable("live_booking", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull(),
  bookingDate: date("booking_date").notNull(),
  startHour: integer("start_hour").notNull(),
  endHour: integer("end_hour").notNull(),
  streamerNickname: varchar("streamer_nickname", { length: 100 }).notNull(),
  streamerSphId: varchar("streamer_sph_id", { length: 50 }).notNull(),
  operatorName: varchar("operator_name", { length: 50 }).notNull(),
  status: varchar("status", { length: 20 }).notNull().default('confirmed'),
  bookedBy: varchar("booked_by", { length: 64 }),
  bookingType: varchar("booking_type", { length: 20 }).notNull().default('streamer'),
  cancelReason: text("cancel_reason"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  index("idx_live_booking_date_room_status").on(table.bookingDate, table.roomId, table.status),
  index("idx_live_booking_status_date").on(table.status, table.bookingDate),
  index("idx_live_booking_streamer_sph").on(table.streamerSphId),
  foreignKey({
    columns: [table.roomId],
    foreignColumns: [liveRoom.id],
    name: "live_booking_room_id_fkey",
  }),
]);

export const makeupRoom = pgTable("makeup_room", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 100 }).notNull(),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  deletedAt: customTimestamptz("deleted_at", { precision: 6 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  index("idx_makeup_room_not_deleted").on(table.sortOrder),
]);

export const liveRoom = pgTable("live_room", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 100 }).notNull(),
  floor: varchar("floor", { length: 20 }),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  deletedAt: customTimestamptz("deleted_at", { precision: 6 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  index("idx_live_room_not_deleted").on(table.sortOrder),
]);

export const streamerScore = pgTable("streamer_score", {
  id: uuid("id").primaryKey().defaultRandom(),
  nickname: varchar("nickname", { length: 100 }).notNull(),
  sphId: varchar("sph_id", { length: 50 }).notNull().unique(),
  operator: varchar("operator", { length: 50 }).notNull(),
  deductionRate: numeric("deduction_rate").notNull(),
  monthlyRevenue: numeric("monthly_revenue").notNull(),
  compositeScore: numeric("composite_score").notNull(),
  grade: varchar("grade", { length: 1 }).notNull(),
  lateCount: bigint("late_count", { mode: 'number' }),
  onTimeCount: bigint("on_time_count", { mode: 'number' }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: varchar("_created_by", { length: 64 }),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: varchar("_updated_by", { length: 64 }),
}, (table) => [
  uniqueIndex("streamer_score_sph_id_key").on(table.sphId),
]);


export const localAccount = pgTable("local_account", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: varchar("user_id", { length: 64 }).notNull().unique(),
  username: varchar("username", { length: 64 }).notNull().unique(),
  email: varchar("email", { length: 120 }),
  displayName: varchar("display_name", { length: 100 }).notNull(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  status: varchar("status", { length: 20 }).notNull().default('active'),
  sessionVersion: integer("session_version").notNull().default(0),
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("uq_local_account_email_lower").on(sql`lower(${table.email})`),
]);

export const localFile = pgTable("local_file", {
  name: varchar("name", { length: 80 }).primaryKey(),
  ownerUserId: varchar("owner_user_id", { length: 64 }).notNull(),
  bytes: integer("bytes").notNull(),
  createdAt: customTimestamptz("created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const systemSetting = pgTable("system_setting", {
  key: varchar("key", { length: 64 }).primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: customTimestamptz("updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedBy: varchar("updated_by", { length: 64 }),
});

export const localStreamer = pgTable("local_streamer", {
  id: uuid("id").primaryKey().defaultRandom(),
  sphId: varchar("sph_id", { length: 64 }).notNull().unique(),
  nickname: varchar("nickname", { length: 100 }).notNull(),
  operatorName: varchar("operator_name", { length: 100 }).notNull().default(''),
  groupName: varchar("group_name", { length: 100 }).notNull().default(''),
  compositeScore: numeric("composite_score").notNull().default('60'),
  grade: varchar("grade", { length: 8 }).notNull().default('B'),
  monthlyRevenue: numeric("monthly_revenue").notNull().default('0'),
  active: boolean("active").notNull().default(true),
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("uq_local_streamer_sph_id").on(table.sphId),
  index("idx_local_streamer_operator").on(table.operatorName),
  index("idx_local_streamer_group").on(table.groupName),
]);

export const inAppNotification = pgTable("in_app_notification", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: varchar("user_id", { length: 100 }).notNull(),
  kind: varchar("kind", { length: 40 }).notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  body: text("body").notNull().default(''),
  link: varchar("link", { length: 300 }),
  relatedBookingId: varchar("related_booking_id", { length: 64 }),
  readAt: customTimestamptz("read_at", { precision: 3 }),
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  index("in_app_notification_user_read_created_idx").on(table.userId, table.readAt, table.createdAt),
]);

// table aliases
export const attendanceLogTable = attendanceLog;
export const banLiftRecordTable = banLiftRecord;
export const bookingAuditLogTable = bookingAuditLog;
export const bookingConflictStatTable = bookingConflictStat;
export const conflictLogTable = conflictLog;
export const debugBookingTable = debugBooking;
export const debugOperatorBanTable = debugOperatorBan;
export const debugSlotOpeningTable = debugSlotOpening;
export const liveBookingTable = liveBooking;
export const liveRoomTable = liveRoom;
export const liveSlotStatusTable = liveSlotStatus;
export const makeupAttendanceTable = makeupAttendance;
export const makeupBookingTable = makeupBooking;
export const makeupRoomTable = makeupRoom;
export const makeupStreamerBanTable = makeupStreamerBan;
export const notificationOutboxTable = notificationOutbox;
export const roomGroupBindingTable = roomGroupBinding;
export const roomMaintenanceTable = roomMaintenance;
export const runtimeErrorLogTable = runtimeErrorLog;
export const staffTable = staff;
export const staffRoleTable = staffRole;
export const streamerScoreTable = streamerScore;
export const streamerWeeklyRevenueTable = streamerWeeklyRevenue;
export const warehouseSyncStateTable = warehouseSyncState;
export const localAccountTable = localAccount;
export const systemSettingTable = systemSetting;
export const localStreamerTable = localStreamer;
export const inAppNotificationTable = inAppNotification;
