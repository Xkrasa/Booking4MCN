CREATE TABLE "attendance_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"verdict" varchar(20) NOT NULL,
	"checked_at" timestamptz (6) DEFAULT now() NOT NULL,
	"reason" text,
	"waived_at" timestamptz (6),
	"waived_by" varchar(100),
	"waive_reason" text,
	"waive_image_url" text,
	CONSTRAINT "attendance_log_booking_id_unique" UNIQUE("booking_id")
);
--> statement-breakpoint
CREATE TABLE "ban_lift_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"domain" varchar(20) NOT NULL,
	"streamer_key" varchar(160) NOT NULL,
	"sph_id" varchar(100),
	"nickname" varchar(100),
	"scope_key" varchar(100) NOT NULL,
	"lifted_by" varchar(100),
	"reason" text,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "booking_audit_log" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"booking_id" varchar(36) NOT NULL,
	"actor_id" varchar(50) NOT NULL,
	"actor_name" varchar(100),
	"action" varchar(50) NOT NULL,
	"before_state" jsonb,
	"after_state" jsonb,
	"reason" text,
	"trace_id" varchar(100),
	"created_at" timestamptz (6) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "booking_conflict_stat" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"domain" varchar(20) NOT NULL,
	"resource_key" varchar(64) NOT NULL,
	"booking_date" date NOT NULL,
	"slot_key" varchar(32) NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "conflict_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conflict_type" varchar(10) NOT NULL,
	"room_name" varchar(100) NOT NULL,
	"booking_date" date NOT NULL,
	"time_slot" varchar(100) NOT NULL,
	"party_a_name" varchar(100) NOT NULL,
	"party_a_score" numeric,
	"party_b_name" varchar(100) NOT NULL,
	"party_b_score" numeric,
	"winner_name" varchar(100) NOT NULL,
	"loser_name" varchar(100) NOT NULL,
	"related_streamer_a" varchar(100),
	"related_streamer_b" varchar(100),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "debug_booking" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_date" date NOT NULL,
	"technician_id" varchar(64) NOT NULL,
	"technician_name" varchar(100) NOT NULL,
	"slot_index" integer NOT NULL,
	"slot_name" varchar(50) NOT NULL,
	"streamer_nickname" varchar(100) NOT NULL,
	"streamer_sph_id" varchar(50),
	"is_newbie" boolean DEFAULT false NOT NULL,
	"streamer_category" varchar(20) NOT NULL,
	"debug_types" jsonb DEFAULT '[]' NOT NULL,
	"debug_other_note" text,
	"operator_name" varchar(50) NOT NULL,
	"status" varchar(20) DEFAULT 'confirmed' NOT NULL,
	"verdict" varchar(20),
	"attribution" varchar(20),
	"attribution_note" text,
	"late_minutes" integer,
	"onsite_image" text,
	"debugger_confirmed_at" timestamptz (6),
	"debugger_confirmed_by" varchar(100),
	"feedback_image" text,
	"feedback_grade" varchar(20),
	"feedback_comment" text,
	"feedback_at" timestamptz (6),
	"linked_live_booking_id" uuid,
	"cancel_reason" text,
	"booked_by" varchar(64),
	"before_image" text,
	"is_online_streamer" boolean,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "debug_operator_ban" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operator_name" varchar(50) NOT NULL,
	"tier" varchar(20) NOT NULL,
	"threshold" integer NOT NULL,
	"no_show_count" integer NOT NULL,
	"trigger_booking_id" uuid,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"banned_at" timestamptz (6) DEFAULT now() NOT NULL,
	"lifted_at" timestamptz (6),
	"lifted_by" varchar(100),
	"lift_reason" text,
	"appeal_status" varchar(20) DEFAULT 'none' NOT NULL,
	"appeal_reason" text,
	"appealed_at" timestamptz (6),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "debug_slot_opening" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_date" date NOT NULL,
	"technician_id" varchar(64) NOT NULL,
	"slot_index" integer NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "live_booking" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"booking_date" date NOT NULL,
	"start_hour" integer NOT NULL,
	"end_hour" integer NOT NULL,
	"streamer_nickname" varchar(100) NOT NULL,
	"streamer_sph_id" varchar(50) NOT NULL,
	"operator_name" varchar(50) NOT NULL,
	"status" varchar(20) DEFAULT 'confirmed' NOT NULL,
	"booked_by" varchar(64),
	"booking_type" varchar(20) DEFAULT 'streamer' NOT NULL,
	"cancel_reason" text,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "live_room" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"floor" varchar(20),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamptz (6),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "live_slot_status" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"booking_date" date NOT NULL,
	"start_hour" integer NOT NULL,
	"end_hour" integer NOT NULL,
	"status" varchar(20) DEFAULT 'closed' NOT NULL,
	"updated_by" varchar(100),
	"created_at" timestamptz (6) DEFAULT now() NOT NULL,
	"updated_at" timestamptz (6) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "local_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar(64) NOT NULL,
	"username" varchar(64) NOT NULL,
	"email" varchar(120),
	"display_name" varchar(100) NOT NULL,
	"password_hash" varchar(255) NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "local_account_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "local_account_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE "local_streamer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sph_id" varchar(64) NOT NULL,
	"nickname" varchar(100) NOT NULL,
	"operator_name" varchar(100) DEFAULT '' NOT NULL,
	"group_name" varchar(100) DEFAULT '' NOT NULL,
	"composite_score" numeric DEFAULT '60' NOT NULL,
	"grade" varchar(8) DEFAULT 'B' NOT NULL,
	"monthly_revenue" numeric DEFAULT '0' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "local_streamer_sph_id_unique" UNIQUE("sph_id")
);
--> statement-breakpoint
CREATE TABLE "makeup_attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"booking_date" date NOT NULL,
	"slot_index" integer NOT NULL,
	"slot_start_minute" integer NOT NULL,
	"artist_name" varchar(100) NOT NULL,
	"actual_arrive_minute" integer NOT NULL,
	"verdict" varchar(20) NOT NULL,
	"recorded_by" varchar(100),
	"created_at" timestamptz (6) DEFAULT now() NOT NULL,
	"updated_at" timestamptz (6) DEFAULT now() NOT NULL,
	"reason" text,
	"waived_at" timestamptz (6),
	"waived_by" varchar(100),
	"waive_reason" text,
	"waive_image_url" text,
	CONSTRAINT "makeup_attendance_booking_id_unique" UNIQUE("booking_id")
);
--> statement-breakpoint
CREATE TABLE "makeup_booking" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"booking_date" date NOT NULL,
	"slot_index" integer NOT NULL,
	"slot_name" varchar(50) NOT NULL,
	"artist_name" varchar(100) NOT NULL,
	"associated_sph_id" varchar(50) NOT NULL,
	"operator_name" varchar(50) NOT NULL,
	"status" varchar(20) DEFAULT 'confirmed' NOT NULL,
	"booked_by" varchar(64),
	"makeup_effect" text,
	"attendance_status" varchar(20),
	"makeup_effect_image" text,
	"onscreen_image" text,
	"associated_nickname" varchar,
	"cancel_reason" text,
	"booking_type" varchar(20) DEFAULT 'streamer' NOT NULL,
	"linked_live_booking_id" uuid,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "makeup_room" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamptz (6),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "makeup_streamer_ban" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nickname" varchar(100) NOT NULL,
	"sph_id" varchar(100),
	"ban_reason" text,
	"banned_by" varchar(100),
	"created_at" timestamptz (6) DEFAULT now() NOT NULL,
	"updated_at" timestamptz (6) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_outbox" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"topic" varchar(100) NOT NULL,
	"payload" jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"next_attempt_at" timestamptz (6),
	"idempotency_key" varchar(200),
	"related_booking_id" varchar(36),
	"created_at" timestamptz (6) DEFAULT now() NOT NULL,
	"sent_at" timestamptz (6),
	"error_message" text,
	"locked_by" varchar(40),
	"lease_until" timestamptz (6),
	CONSTRAINT "notification_outbox_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "room_group_binding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"group_name" varchar(100) NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "room_maintenance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_type" varchar(20) DEFAULT 'live' NOT NULL,
	"room_id" varchar NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"start_minute" integer DEFAULT 0 NOT NULL,
	"end_minute" integer DEFAULT 1440 NOT NULL,
	"maintenance_type" varchar(30) DEFAULT 'repair' NOT NULL,
	"reason" text NOT NULL,
	"contact_person" varchar(50),
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_by" varchar(100),
	"created_at" timestamptz (6) DEFAULT now() NOT NULL,
	"updated_at" timestamptz (6) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runtime_error_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" varchar(200) NOT NULL,
	"source" varchar(30) NOT NULL,
	"message" varchar(500) NOT NULL,
	"stack" text,
	"path" varchar(200),
	"method" varchar(10),
	"occurrence_count" integer DEFAULT 1 NOT NULL,
	"reported_at" timestamptz (6),
	"first_seen_at" timestamptz (6) DEFAULT now() NOT NULL,
	"last_seen_at" timestamptz (6) DEFAULT now() NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64),
	CONSTRAINT "runtime_error_log_fingerprint_unique" UNIQUE("fingerprint")
);
--> statement-breakpoint
CREATE TABLE "staff" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar(64) NOT NULL,
	"name" varchar(100) NOT NULL,
	"open_id" varchar(64),
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"first_seen_at" timestamptz (6) DEFAULT now() NOT NULL,
	"last_seen_at" timestamptz (6) DEFAULT now() NOT NULL,
	"reviewed_at" timestamptz (6),
	"artist_slots" varchar(100),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64),
	CONSTRAINT "staff_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "staff_role" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" uuid NOT NULL,
	"role" varchar(30) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"domain_code" varchar(64),
	"weekend_rotation" boolean DEFAULT false NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "streamer_score" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nickname" varchar(100) NOT NULL,
	"sph_id" varchar(50) NOT NULL,
	"operator" varchar(50) NOT NULL,
	"deduction_rate" numeric NOT NULL,
	"monthly_revenue" numeric NOT NULL,
	"composite_score" numeric NOT NULL,
	"grade" varchar(1) NOT NULL,
	"late_count" bigint,
	"on_time_count" bigint,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64),
	CONSTRAINT "streamer_score_sph_id_unique" UNIQUE("sph_id")
);
--> statement-breakpoint
CREATE TABLE "streamer_weekly_revenue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sph_id" varchar(50) NOT NULL,
	"nickname" varchar(100) NOT NULL,
	"week_start" date NOT NULL,
	"weekly_revenue" numeric DEFAULT '0' NOT NULL,
	"weekly_duration" numeric DEFAULT '0' NOT NULL,
	"synced_at" timestamptz (6) DEFAULT now() NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "system_setting" (
	"key" varchar(64) PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_by" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "warehouse_sync_state" (
	"id" varchar(20) PRIMARY KEY NOT NULL,
	"last_probe_at" timestamptz (6),
	"last_sync_at" timestamptz (6),
	"last_signature" varchar(200),
	"last_status" varchar(20),
	"last_message" text,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(64),
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(64)
);
--> statement-breakpoint
ALTER TABLE "live_booking" ADD CONSTRAINT "live_booking_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "public"."live_room"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "makeup_booking" ADD CONSTRAINT "makeup_booking_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "public"."makeup_room"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_group_binding" ADD CONSTRAINT "room_group_binding_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "public"."live_room"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_role" ADD CONSTRAINT "staff_role_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_log_booking_id_key" ON "attendance_log" USING btree ("booking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ban_lift_scope" ON "ban_lift_record" USING btree ("domain","streamer_key","scope_key");--> statement-breakpoint
CREATE INDEX "idx_audit_booking_id" ON "booking_audit_log" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "idx_audit_trace_id" ON "booking_audit_log" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "idx_conflict_stat_lookup" ON "booking_conflict_stat" USING btree ("booking_date","resource_key","slot_key");--> statement-breakpoint
CREATE INDEX "idx_debug_booking_sph" ON "debug_booking" USING btree ("streamer_sph_id");--> statement-breakpoint
CREATE INDEX "idx_debug_booking_operator" ON "debug_booking" USING btree ("operator_name");--> statement-breakpoint
CREATE INDEX "idx_debug_booking_slot" ON "debug_booking" USING btree ("booking_date","technician_id","slot_index","status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_debug_booking_technician_slot" ON "debug_booking" USING btree ("technician_id","booking_date","slot_index");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_debug_operator_ban_threshold" ON "debug_operator_ban" USING btree ("operator_name","threshold");--> statement-breakpoint
CREATE INDEX "idx_debug_operator_ban_lookup" ON "debug_operator_ban" USING btree ("operator_name","status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_debug_slot_opening" ON "debug_slot_opening" USING btree ("booking_date","technician_id","slot_index");--> statement-breakpoint
CREATE INDEX "idx_debug_slot_opening_date" ON "debug_slot_opening" USING btree ("booking_date");--> statement-breakpoint
CREATE INDEX "idx_live_booking_date_room_status" ON "live_booking" USING btree ("booking_date","room_id","status");--> statement-breakpoint
CREATE INDEX "idx_live_booking_status_date" ON "live_booking" USING btree ("status","booking_date");--> statement-breakpoint
CREATE INDEX "idx_live_booking_streamer_sph" ON "live_booking" USING btree ("streamer_sph_id");--> statement-breakpoint
CREATE INDEX "idx_live_room_not_deleted" ON "live_room" USING btree ("sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_local_streamer_sph_id" ON "local_streamer" USING btree ("sph_id");--> statement-breakpoint
CREATE INDEX "idx_local_streamer_operator" ON "local_streamer" USING btree ("operator_name");--> statement-breakpoint
CREATE INDEX "idx_local_streamer_group" ON "local_streamer" USING btree ("group_name");--> statement-breakpoint
CREATE UNIQUE INDEX "makeup_attendance_booking_id_key" ON "makeup_attendance" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "idx_makeup_booking_date_room_slot" ON "makeup_booking" USING btree ("booking_date","room_id","slot_index","status");--> statement-breakpoint
CREATE INDEX "idx_makeup_booking_assoc_sph" ON "makeup_booking" USING btree ("associated_sph_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_makeup_booking_room_slot" ON "makeup_booking" USING btree ("room_id","booking_date","slot_index");--> statement-breakpoint
CREATE INDEX "idx_makeup_room_not_deleted" ON "makeup_room" USING btree ("sort_order");--> statement-breakpoint
CREATE INDEX "idx_makeup_streamer_ban_nickname" ON "makeup_streamer_ban" USING btree ("nickname");--> statement-breakpoint
CREATE INDEX "idx_makeup_streamer_ban_sph_id" ON "makeup_streamer_ban" USING btree ("sph_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_outbox_idempotency_key_key" ON "notification_outbox" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_outbox_status_next" ON "notification_outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "idx_outbox_related_booking" ON "notification_outbox" USING btree ("related_booking_id");--> statement-breakpoint
CREATE INDEX "idx_outbox_claimable" ON "notification_outbox" USING btree ("status","next_attempt_at","lease_until");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_room_group_binding" ON "room_group_binding" USING btree ("room_id","group_name");--> statement-breakpoint
CREATE INDEX "idx_room_group_binding_group" ON "room_group_binding" USING btree ("group_name");--> statement-breakpoint
CREATE INDEX "idx_room_maintenance_lookup" ON "room_maintenance" USING btree ("room_id","status","start_date","end_date");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_runtime_error_fingerprint" ON "runtime_error_log" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "idx_runtime_error_reported" ON "runtime_error_log" USING btree ("reported_at","last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_staff_user_id" ON "staff" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_staff_status" ON "staff" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_staff_role" ON "staff_role" USING btree ("staff_id","role");--> statement-breakpoint
CREATE INDEX "idx_staff_role_lookup" ON "staff_role" USING btree ("active");--> statement-breakpoint
CREATE INDEX "idx_staff_role_domain_code" ON "staff_role" USING btree ("domain_code");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_staff_role_domain_code" ON "staff_role" USING btree ("role","domain_code");--> statement-breakpoint
CREATE UNIQUE INDEX "streamer_score_sph_id_key" ON "streamer_score" USING btree ("sph_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_streamer_weekly_rev" ON "streamer_weekly_revenue" USING btree ("sph_id","week_start");