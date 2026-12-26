DROP INDEX "order_items_order";--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "position" integer NOT NULL;--> statement-breakpoint
CREATE INDEX "orders_restaurant_newest" ON "orders" USING btree ("restaurant_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "orders_rider_newest" ON "orders" USING btree ("rider_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "orders_newest" ON "orders" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_position" UNIQUE("order_id","position");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_position_positive" CHECK ("order_items"."position" > 0);