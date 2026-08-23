// Graph schema — the db.sql of this project.
//
// Neo4j enforces nothing except what this file declares: uniqueness constraints
// on the keys from SCHEMA-DRAFT.md. Labels and relationships come into being
// the first time data uses them; keys are the part worth defending.
//
// Every statement is idempotent (IF NOT EXISTS), so applying is always safe:
//
//     docker exec -i factchecker-neo4j cypher-shell -u neo4j -p '<password>' \
//         < neo4j/schema.cypher
//
// Verify with:  SHOW CONSTRAINTS;
// Each uniqueness constraint auto-creates an index on its key — no separate
// CREATE INDEX needed for lookups by key.

// ── Durable facts ────────────────────────────────────────────────────────────

CREATE CONSTRAINT outlet_domain IF NOT EXISTS
FOR (o:Outlet) REQUIRE o.domain IS UNIQUE;

CREATE CONSTRAINT claim_key IF NOT EXISTS
FOR (c:Claim) REQUIRE c.key IS UNIQUE;

CREATE CONSTRAINT article_url IF NOT EXISTS
FOR (a:Article) REQUIRE a.url IS UNIQUE;

CREATE CONSTRAINT quote_key IF NOT EXISTS
FOR (q:Quote) REQUIRE q.key IS UNIQUE;

CREATE CONSTRAINT owner_name IF NOT EXISTS
FOR (o:Owner) REQUIRE o.name IS UNIQUE;

CREATE CONSTRAINT speaker_key IF NOT EXISTS
FOR (s:Speaker) REQUIRE s.key IS UNIQUE;

// Alias uniqueness is an open question in SCHEMA-DRAFT — unique for now.
CREATE CONSTRAINT alias_name IF NOT EXISTS
FOR (l:Alias) REQUIRE l.name IS UNIQUE;

CREATE CONSTRAINT entity_key IF NOT EXISTS
FOR (e:Entity) REQUIRE e.key IS UNIQUE;

CREATE CONSTRAINT topic_key IF NOT EXISTS
FOR (t:Topic) REQUIRE t.key IS UNIQUE;

CREATE CONSTRAINT rater_key IF NOT EXISTS
FOR (r:Rater) REQUIRE r.key IS UNIQUE;

// ── Judgements ───────────────────────────────────────────────────────────────

CREATE CONSTRAINT check_id IF NOT EXISTS
FOR (c:Check) REQUIRE c.id IS UNIQUE;

CREATE CONSTRAINT ruling_url IF NOT EXISTS
FOR (u:Ruling) REQUIRE u.url IS UNIQUE;

CREATE CONSTRAINT stance_id IF NOT EXISTS
FOR (s:Stance) REQUIRE s.id IS UNIQUE;

CREATE CONSTRAINT rating_id IF NOT EXISTS
FOR (t:Rating) REQUIRE t.id IS UNIQUE;

CREATE CONSTRAINT rewind_id IF NOT EXISTS
FOR (w:Rewind) REQUIRE w.id IS UNIQUE;

// ── Later (not yet) ──────────────────────────────────────────────────────────
// Full-text index on Claim text for the Ruling↔Claim matcher, once the mirror
// sync exists. Deliberately absent until there is data to search.
