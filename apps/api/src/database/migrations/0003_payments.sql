CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"provider_event_id" text NOT NULL,
	"amount_paise" integer NOT NULL,
	"amount_mismatch" boolean NOT NULL,
	"status" text NOT NULL,
	"raw" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_provider_event_id_unique" UNIQUE("provider_event_id"),
	CONSTRAINT "payments_status" CHECK ("payments"."status" IN ('SUCCEEDED', 'DUPLICATE_PAYMENT'))
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"signature_timestamp" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"result" text,
	CONSTRAINT "webhook_events_result" CHECK ("webhook_events"."result" IN ('processed', 'ignored'))
);
--> statement-breakpoint
CREATE TABLE "support_interactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"order_id" uuid,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"mode" text NOT NULL,
	"fallback_reason" text,
	"tools_called" jsonb NOT NULL,
	"delay_reason" text,
	"latency_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_interactions_mode" CHECK ("support_interactions"."mode" IN ('llm', 'fallback')),
	CONSTRAINT "support_interactions_fallback_reason" CHECK ("support_interactions"."fallback_reason" IN ('NO_API_KEY', 'LLM_ERROR', 'GUARD_REJECTED')),
	CONSTRAINT "support_interactions_reason_only_for_fallback" CHECK (("support_interactions"."mode" = 'fallback') = ("support_interactions"."fallback_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_event_id_webhook_events_id_fk" FOREIGN KEY ("provider_event_id") REFERENCES "public"."webhook_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_interactions" ADD CONSTRAINT "support_interactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_interactions" ADD CONSTRAINT "support_interactions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_order" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_succeeded_per_order" ON "payments" USING btree ("order_id") WHERE "payments"."status" = 'SUCCEEDED';