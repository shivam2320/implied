CREATE TABLE "ResearchFinding" (
  "id" TEXT NOT NULL,
  "ownerKeyId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT clock_timestamp(),
  "payload" JSONB NOT NULL,
  CONSTRAINT "ResearchFinding_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "research_finding_version" CHECK (
    "payload"->>'schema_version' IS NOT DISTINCT FROM '1'
    AND "payload"->>'evaluator_version' IS NOT DISTINCT FROM 'btc-research-v1'
  )
);
CREATE INDEX "ResearchFinding_ownerKeyId_createdAt_id_idx"
  ON "ResearchFinding"("ownerKeyId", "createdAt", "id");
CREATE FUNCTION protect_research_finding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Research findings cannot be updated; create a new finding' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER research_finding_immutable BEFORE UPDATE ON "ResearchFinding"
  FOR EACH ROW EXECUTE FUNCTION protect_research_finding();
