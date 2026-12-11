ALTER TABLE "vikundi_payments" ADD COLUMN "fines_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "vikundi_payments" ADD COLUMN "fine_ids" jsonb;