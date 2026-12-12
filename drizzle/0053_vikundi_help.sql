CREATE TABLE "vikundi_help_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_no" integer GENERATED ALWAYS AS IDENTITY (sequence name "vikundi_help_requests_request_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1001 CACHE 1),
	"group_id" uuid NOT NULL,
	"created_by_member_id" uuid NOT NULL,
	"category" text NOT NULL,
	"details" text NOT NULL,
	"target_member_id" uuid,
	"new_phone" text,
	"new_phone_name" text,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"handled_by_id" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vikundi_help_requests" ADD CONSTRAINT "vikundi_help_requests_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vikundi_help_requests_request_no_index" ON "vikundi_help_requests" USING btree ("request_no");--> statement-breakpoint
CREATE INDEX "vikundi_help_requests_group_id_status_index" ON "vikundi_help_requests" USING btree ("group_id","status");--> statement-breakpoint
CREATE INDEX "vikundi_help_requests_status_index" ON "vikundi_help_requests" USING btree ("status");