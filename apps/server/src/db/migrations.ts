export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * System database: authentication, owner settings, guest space registry, laboratory results.
 * There is exactly one system database per installation.
 */
export const SYSTEM_MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'system-initial',
    sql: `
      CREATE TABLE auth_sessions (
        id_hash TEXT PRIMARY KEY,
        principal TEXT NOT NULL CHECK (principal IN ('owner','guest')),
        guest_space TEXT,
        csrf TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        CHECK ((principal = 'guest') = (guest_space IS NOT NULL))
      );
      CREATE INDEX idx_sessions_expiry ON auth_sessions(expires_at);

      CREATE TABLE claim_codes (
        code_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );

      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE guest_spaces (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL
      );

      CREATE TABLE lab_runs (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        finished_at INTEGER,
        status TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        model_digest TEXT,
        is_fixture INTEGER NOT NULL,
        config TEXT NOT NULL,
        summary TEXT,
        error TEXT
      );

      CREATE TABLE lab_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES lab_runs(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        category TEXT NOT NULL,
        config_id TEXT NOT NULL,
        rep INTEGER NOT NULL,
        success INTEGER NOT NULL,
        score REAL NOT NULL,
        answer TEXT,
        expected TEXT,
        failure TEXT,
        latency_ms INTEGER NOT NULL,
        model_calls INTEGER NOT NULL,
        tool_calls INTEGER NOT NULL,
        tokens_in INTEGER NOT NULL,
        tokens_out INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL,
        retrieval_ms INTEGER NOT NULL,
        overhead_ms INTEGER NOT NULL,
        retrieval_recall REAL,
        details TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX idx_lab_results_run ON lab_results(run_id, config_id);

      CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        principal TEXT,
        action TEXT NOT NULL,
        detail TEXT
      );
    `,
  },
];

/**
 * Workspace database: everything that belongs to one principal's cognitive space.
 * The owner has one workspace; every guest session receives its own isolated workspace file.
 */
export const WORKSPACE_MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'workspace-initial',
    sql: `
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model TEXT,
        provider TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_conv_updated ON conversations(updated_at DESC);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL,
        status TEXT NOT NULL,
        cycle_id TEXT,
        meta TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        UNIQUE (conversation_id, seq)
      );

      CREATE TABLE constraints (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        source_message_id TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_constraints_conv ON constraints(conversation_id, active);

      CREATE TABLE summaries (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        covers_until_seq INTEGER NOT NULL,
        content TEXT NOT NULL,
        method TEXT NOT NULL CHECK (method IN ('model','extractive')),
        source_hash TEXT NOT NULL,
        stale INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE (conversation_id, version)
      );

      CREATE TABLE cycles (
        id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'message',
        user_message_id TEXT,
        assistant_message_id TEXT,
        status TEXT NOT NULL,
        depth TEXT,
        depth_reason TEXT,
        model TEXT,
        provider TEXT,
        subsystems TEXT NOT NULL,
        budget TEXT NOT NULL,
        usage TEXT,
        error TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );
      CREATE INDEX idx_cycles_conv ON cycles(conversation_id, started_at);
      CREATE INDEX idx_cycles_status ON cycles(status);
      CREATE INDEX idx_cycles_started ON cycles(started_at DESC);

      CREATE TABLE cycle_events (
        cycle_id TEXT NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        at INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (cycle_id, seq)
      );

      CREATE TABLE context_records (
        cycle_id TEXT PRIMARY KEY REFERENCES cycles(id) ON DELETE CASCADE,
        record TEXT NOT NULL
      );

      CREATE TABLE memories (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('episodic','semantic')),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        situation TEXT,
        objective TEXT,
        actions TEXT NOT NULL DEFAULT '[]',
        outcome TEXT,
        evidence TEXT NOT NULL DEFAULT '[]',
        entities TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('observed','interpreted')),
        reliability REAL NOT NULL DEFAULT 0.7 CHECK (reliability BETWEEN 0 AND 1),
        sensitivity TEXT NOT NULL DEFAULT 'normal' CHECK (sensitivity IN ('normal','sensitive')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending_review','superseded','rejected')),
        retention TEXT NOT NULL DEFAULT 'durable' CHECK (retention IN ('session','durable','expires')),
        expires_at INTEGER,
        supersedes_id TEXT REFERENCES memories(id) ON DELETE SET NULL,
        conversation_id TEXT,
        cycle_id TEXT,
        content_hash TEXT NOT NULL,
        subject_key TEXT,
        flags TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_mem_status ON memories(status, kind);
      CREATE INDEX idx_mem_hash ON memories(content_hash);
      CREATE INDEX idx_mem_subject ON memories(subject_key);
      CREATE INDEX idx_mem_updated ON memories(updated_at DESC);

      CREATE VIRTUAL TABLE memories_fts USING fts5(
        title, content, entities,
        content='memories', content_rowid='rowid',
        tokenize='porter unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, title, content, entities) VALUES (new.rowid, new.title, new.content, new.entities);
      END;
      CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, title, content, entities) VALUES ('delete', old.rowid, old.title, old.content, old.entities);
      END;
      CREATE TRIGGER memories_au AFTER UPDATE OF title, content, entities ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, title, content, entities) VALUES ('delete', old.rowid, old.title, old.content, old.entities);
        INSERT INTO memories_fts(rowid, title, content, entities) VALUES (new.rowid, new.title, new.content, new.entities);
      END;

      CREATE TABLE memory_embeddings (
        memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        dim INTEGER NOT NULL,
        vector BLOB NOT NULL,
        content_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE memory_conflicts (
        id TEXT PRIMARY KEY,
        memory_a TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        memory_b TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL,
        resolution TEXT,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );

      CREATE TABLE objectives (
        id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
        cycle_id TEXT,
        parent_id TEXT REFERENCES objectives(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        constraints TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_objectives_status ON objectives(status, updated_at DESC);

      CREATE TABLE plan_steps (
        id TEXT PRIMARY KEY,
        objective_id TEXT NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        title TEXT NOT NULL,
        tool TEXT,
        args TEXT NOT NULL DEFAULT '{}',
        depends_on TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        result TEXT,
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER,
        ended_at INTEGER,
        UNIQUE (objective_id, ordinal)
      );

      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        cycle_id TEXT NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
        step_id TEXT,
        tool TEXT NOT NULL,
        args TEXT NOT NULL,
        reason TEXT NOT NULL,
        risk TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        decided_at INTEGER
      );
      CREATE INDEX idx_approvals_status ON approvals(status);

      CREATE TABLE tool_executions (
        id TEXT PRIMARY KEY,
        cycle_id TEXT REFERENCES cycles(id) ON DELETE CASCADE,
        step_id TEXT,
        tool TEXT NOT NULL,
        args TEXT NOT NULL,
        status TEXT NOT NULL,
        approval_id TEXT,
        output TEXT,
        output_truncated INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        idempotency_key TEXT UNIQUE,
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );
      CREATE INDEX idx_tool_exec_cycle ON tool_executions(cycle_id);
      CREATE INDEX idx_tool_exec_started ON tool_executions(started_at DESC);

      CREATE TABLE procedures (
        id TEXT NOT NULL,
        version INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        input_schema TEXT NOT NULL,
        output_description TEXT NOT NULL,
        preconditions TEXT NOT NULL,
        permissions TEXT NOT NULL,
        steps TEXT NOT NULL,
        tests TEXT NOT NULL,
        failure_behaviour TEXT NOT NULL,
        provenance TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active','proposed','retired')),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (id, version)
      );

      CREATE TABLE procedure_runs (
        id TEXT PRIMARY KEY,
        procedure_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        cycle_id TEXT,
        status TEXT NOT NULL,
        input TEXT NOT NULL,
        output TEXT,
        error TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );
      CREATE INDEX idx_proc_runs ON procedure_runs(procedure_id, started_at DESC);
    `,
  },
];
