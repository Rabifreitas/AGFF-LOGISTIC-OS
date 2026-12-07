-- Fase F: sessões da app móvel do motorista (token Bearer guardado só como hash).
ALTER TABLE "sessions" ADD COLUMN "token_hash" TEXT;
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");
