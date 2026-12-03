ALTER TABLE "membership_audit" DROP CONSTRAINT "membership_audit_action";--> statement-breakpoint
ALTER TABLE "membership_audit" ADD COLUMN "retention_days_from" integer;--> statement-breakpoint
ALTER TABLE "membership_audit" ADD COLUMN "retention_days_to" integer;--> statement-breakpoint
ALTER TABLE "membership_audit" ADD CONSTRAINT "membership_audit_action" CHECK ("membership_audit"."action" IN ('invited', 'invite_revoked', 'redeemed', 'member_removed', 'role_changed', 'creator_transferred', 'guest_blocked', 'guest_unblocked', 'retention_changed'));