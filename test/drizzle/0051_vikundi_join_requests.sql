CREATE TABLE "vikundi_join_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"name" text NOT NULL,
	"name_verified" boolean DEFAULT false NOT NULL,
	"note" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_by_member_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"member_id" uuid,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vikundi_join_requests" ADD CONSTRAINT "vikundi_join_requests_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vikundi_join_one_pending" ON "vikundi_join_requests" USING btree ("group_id","phone") WHERE status = 'PENDING';--> statement-breakpoint
CREATE INDEX "vikundi_join_requests_group_id_status_index" ON "vikundi_join_requests" USING btree ("group_id","status");