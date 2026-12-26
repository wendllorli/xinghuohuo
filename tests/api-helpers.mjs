function createDb({ task, work } = {}) {
  const statements = [];
  const user = {
    id: "user-1",
    email: "user@example.com",
    isMember: true,
    is_member: 1,
    daily_quota: 100,
    total_quota: 100,
    used_total: 0,
    video_quota: 10,
    video_used: 0,
    member_expires_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
  };

  return {
    statements,
    prepare(sql) {
      const statement = {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (sql.includes("FROM sessions")) return user;
          if (sql.includes("FROM users WHERE id = ?")) return user;
          if (sql.includes("FROM usage_days")) return null;
          if (sql.includes("SELECT * FROM image_tasks")) return task;
          if (sql.includes("FROM works WHERE id = ? AND user_id = ?") &&
              this.args[0] === work?.id && this.args[1] === work?.userId) return work;
          return null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          statements.push({ sql, args: this.args });
          return { success: true };
        },
      };
      return statement;
    },
    async batch(items) {
      for (const item of items) await item.run();
      return items.map(() => ({ success: true }));
    },
  };
}

export function createEnv(options = {}) {
  return {
    DB: createDb(options),
    DUOMI_API_KEY: "test-key",
  };
}

export function createRequest(path, body = {}, method = "POST") {
  return new Request(`https://example.com/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: "xh_session=session-token",
    },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
}
