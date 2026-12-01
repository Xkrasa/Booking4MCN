DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM local_account WHERE email IS NOT NULL
    GROUP BY lower(email) HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'local_account 存在重复邮箱；请先由管理员核对并修正后再执行唯一索引迁移';
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_local_account_email_lower" ON "local_account" (lower("email"));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "local_file" (
  "name" varchar(80) PRIMARY KEY NOT NULL,
  "owner_user_id" varchar(64) NOT NULL,
  "bytes" integer NOT NULL,
  "created_at" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
