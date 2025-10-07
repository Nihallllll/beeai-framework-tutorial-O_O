import 'dotenv/config';
import { DynamicTool, StringToolOutput } from 'bee-agent-framework/tools/base';
import { GroqChatModel } from 'bee-agent-framework/adapters/groq/backend/chat';
import { Message, Role } from 'bee-agent-framework/backend/message';
import { z } from 'zod';
import { Pool } from 'pg';

const CONNECTION_STRING = process.env.DATABASE_URL;
if (!CONNECTION_STRING || CONNECTION_STRING.includes('...your demo string')) {
  console.warn('[sqlSmartQuery] PG_CONNECTION_STRING is not set or still placeholder. Tool will return an error until you configure it.');
}

let pool = null;
function getPool() {
  if (!CONNECTION_STRING || CONNECTION_STRING.includes('...your demo string')) {
    return null;
  }
  if (!pool) {
    pool = new Pool({
      connectionString: CONNECTION_STRING,
      ssl: { rejectUnauthorized: false }
    });
  }
  return pool;
}

const llm = new GroqChatModel('llama-3.1-8b-instant');

const schemaInput = z.object({
  request: z.string().min(3, 'Provide a meaningful request'),
  maxRows: z.number().int().positive().max(500).default(50).optional()
});

const schemaCache = {
  loadedAt: 0,
  tables: {},     // filled later
  enums: {},
  foreignKeys: []
};

async function loadSchema(force = false) {
  if (!force && schemaCache.loadedAt && Date.now() - schemaCache.loadedAt < 5 * 60 * 1000) {
    return schemaCache;
  }

  const tablesRes = await pool.query(`
    SELECT table_schema, table_name, column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY table_schema, table_name;
  `);

  const enumsRes = await pool.query(`
    SELECT t.typname AS enum_name, e.enumlabel AS enum_value
    FROM pg_type t
    JOIN pg_enum e ON t.oid = e.enumtypid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    ORDER BY t.typname, e.enumsortorder;
  `);

  const fksRes = await pool.query(`
    SELECT
      tc.table_name AS table,
      kcu.column_name AS column,
      ccu.table_name AS foreign_table,
      ccu.column_name AS foreign_column
    FROM information_schema.table_constraints AS tc
    JOIN information_schema.key_column_usage AS kcu
      ON tc.constraint_name = kcu.constraint_name
    JOIN information_schema.constraint_column_usage AS ccu
      ON ccu.constraint_name = tc.constraint_name
    WHERE constraint_type = 'FOREIGN KEY';
  `);

  const tables = {};
  for (const row of tablesRes.rows) {
    const key = row.table_name;
    if (!tables[key]) {
      tables[key] = {
        original: key,
        columns: [],
        columnSet: new Set()
      };
    }
    tables[key].columns.push(row.column_name);
    tables[key].columnSet.add(row.column_name.toLowerCase());
  }

  const enums = {};
  for (const row of enumsRes.rows) {
    enums[row.enum_name] ||= [];
    enums[row.enum_name].push(row.enum_value);
  }

  schemaCache.tables = tables;
  schemaCache.enums = enums;
  schemaCache.foreignKeys = fksRes.rows;
  schemaCache.loadedAt = Date.now();
  return schemaCache;
}

function buildSchemaSummary(cache) {
  const tableLines = Object.entries(cache.tables)
    .map(([name, t]) => `${name}(${t.columns.slice(0, 10).join(', ')})`)
    .join('\n');
  const enumLines = Object.entries(cache.enums)
    .map(([en, vals]) => `${en}: ${vals.join('|')}`)
    .join('\n');
  const fkLines = cache.foreignKeys.slice(0, 15)
    .map(f => `${f.table}.${f.column} -> ${f.foreign_table}.${f.foreign_column}`)
    .join('\n');

  return {
    tables: tableLines || '(none)',
    enums: enumLines || '(none)',
    fks: fkLines || '(none)'
  };
}

async function generateSql({ request, maxRows = 50 }, cache, previousError, previousSql) {
  const summary = buildSchemaSummary(cache);
  const system = [
    'You convert a natural language request into ONE PostgreSQL SELECT.',
    'Rules:',
    '- Output ONLY raw PostgreSQL SQL (no backticks, no commentary).',
    `- Always include LIMIT (default ${maxRows}) unless user gave an explicit LIMIT.`,
    '- Use only listed tables/columns.',
    '- Preserve exact identifier case from schema. If an identifier is mixed or upper case (e.g. UserAccount), you MUST double-quote it: "UserAccount".',
    '- If identifier is all lowercase with no spaces or capitals, you MAY leave it unquoted (users, orders).',
    '- Always quote reserved words (e.g. "user").',
    '- Never guess columns that are not in the schema list.',
    '- No data changes (no INSERT/UPDATE/DELETE).',
    '- Return only a single SELECT statement.',
    '',
    'Tables:',
    summary.tables,
    '',
    'Enums:',
    summary.enums,
    '',
    'Foreign Keys (for joins):',
    summary.fks
  ].join('\n');

  const baseUser = `Request: ${request}`;
  const retryUser = previousError
    ? `Previous SQL failed.\nError: ${previousError}\nPrevious SQL: ${previousSql}\nRequest: ${request}\nGenerate a corrected SQL now.`
    : baseUser;

  const response = await llm.create({
    messages: [
      Message.of({ role: Role.SYSTEM, text: system }),
      Message.of({ role: Role.USER, text: retryUser })
    ]
  });

  let sql = response.getTextContent().trim();
  sql = sql.replace(/^```sql\\n?/i, '').replace(/```$/i, '').trim();
  return sql;
}

function buildVariants(sql, cache) {
  const variants = [];
  for (const tableName of Object.keys(cache.tables)) {
    if (sql.includes(tableName)) continue;
    const lower = tableName.toLowerCase();
    if (sql.toLowerCase().includes(lower)) {
      const pattern = new RegExp(`\\b${lower}\\b`, 'gi');
      const candidate = sql.replace(pattern, `"${tableName}"`);
      variants.push(candidate);
    }
  }
  return variants;
}

// Normalize identifiers: quote those that need quoting based on schema exact case.
function normalizeIdentifiers(sql, cache) {
  // Collect schema table names and decide which need quoting
  const tableNames = Object.keys(cache.tables);
  for (const t of tableNames) {
    const needsQuoting = /[A-Z]/.test(t) || t !== t.toLowerCase() || t === 'user';
    // Match unquoted occurrences case-insensitively that are not already within quotes
    const pattern = new RegExp(`(?<!["])\\b${t.toLowerCase()}\\b(?!["])`, 'gi');
    if (needsQuoting) {
      sql = sql.replace(pattern, `"${t}"`);
    }
  }
  return sql;
}

export const sqlSmartQuery = new DynamicTool({
  name: 'sqlSmartQuery',
  description: 'Natural language to SQL (self-correcting). Input: { request, maxRows? }',
  inputSchema: schemaInput,
  async handler(input) {
    const activePool = getPool();
    if (!activePool) {
      return new StringToolOutput(JSON.stringify({ error: 'NO_DB', message: 'Database connection string not configured (PG_CONNECTION_STRING).' }));
    }
    const cache = await loadSchema();
    let attemptSql = await generateSql(input, cache);
    attemptSql = normalizeIdentifiers(attemptSql, cache);
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
  const res = await activePool.query(attemptSql);
        return new StringToolOutput(JSON.stringify({
          sql: attemptSql,
            rows: res.rows
        }));
      } catch (err) {
        const errMsg = err.message || String(err);
        // Try quick local variants first
        const variantList = buildVariants(attemptSql, cache);
        for (const variant of variantList) {
          try {
            const testRes = await activePool.query(variant);
            return new StringToolOutput(JSON.stringify({
              sql: variant,
              rows: testRes.rows,
              note: 'Corrected by local variant'
            }));
          } catch { /* ignore */ }
        }
        // Re-prompt with error context (last attempt if at limit)
        if (attempt < maxAttempts - 1) {
          attemptSql = await generateSql(input, cache, errMsg, attemptSql);
          attemptSql = normalizeIdentifiers(attemptSql, cache);
          continue;
        }
        return new StringToolOutput(JSON.stringify({
          error: 'FAILED',
          lastError: errMsg,
          lastSqlTried: attemptSql
        }));
      }
    }
  }
});

// Provide simpler alias matching earlier examples if used elsewhere
export const sqlQuery = sqlSmartQuery;