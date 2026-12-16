#!/usr/bin/env node
/**
 * NEXXO PAY — Executor de migrações (idempotente)
 * Uso: npm run db:migrate
 * Requer: DATABASE_URL no ambiente (postgresql://user:pass@host:port/db)
 */

import { readFileSync, readdirSync } from 'node:fs';
import { resolve, extname, basename } from 'node:path';
import { createPool, Pool } from '@neondatabase/serverless';
import { fileURLToPath } from 'node:url';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const MIGRATIONS_DIR = resolve(__dirname, '..', 'db', 'migrations');

interface MigrationRecord {
  version: string;
  name: string;
  applied_at: string;
  checksum: string | null;
}

function computeChecksum(content: string): string {
  // Simple checksum: first 16 chars of SHA-256 would be better but keep it simple
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(16).padStart(8, '0');
}

async function getAppliedMigrations(pool: Pool): Promise<Map<string, MigrationRecord>> {
  // Ensure schema_migrations table exists
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      checksum TEXT
    )
  `);

  const result = await pool.query<MigrationRecord>('SELECT * FROM schema_migrations ORDER BY version');
  const map = new Map<string, MigrationRecord>();
  for (const row of result.rows) {
    map.set(row.version, row);
  }
  return map;
}

async function applyMigration(pool: Pool, version: string, name: string, sql: string): Promise<void> {
  const checksum = computeChecksum(sql);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Execute migration SQL
    await client.query(sql);

    // Record migration
    await client.query(
      `INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)
       ON CONFLICT (version) DO UPDATE SET name = $2, checksum = $3, applied_at = now()`,
      [version, name, checksum]
    );

    await client.query('COMMIT');
    console.log(`  ✅ ${version} - ${name} (checksum: ${checksum})`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('❌ DATABASE_URL não definida. Configure a variável de ambiente.');
    process.exit(1);
  }

  console.log('🔄 NEXXO PAY - Executor de Migrações');
  console.log(`📁 Diretório: ${MIGRATIONS_DIR}`);
  console.log('');

  // Discover migration files
  const files = readdirSync(MIGRATIONS_DIR)
    .filter(f => extname(f) === '.sql')
    .sort();

  if (files.length === 0) {
    console.log('⚠️  Nenhum arquivo de migração encontrado.');
    return;
  }

  console.log(`📋 Migrações disponíveis: ${files.length}`);
  for (const f of files) {
    console.log(`   - ${f}`);
  }
  console.log('');

  const pool = createPool({ connectionString: databaseUrl });

  try {
    const applied = await getAppliedMigrations(pool);
    console.log(`📦 Migrações já aplicadas: ${applied.size}`);
    for (const [version, record] of applied) {
      console.log(`   - ${version} (${record.applied_at})`);
    }
    console.log('');

    let appliedCount = 0;
    let skippedCount = 0;

    for (const file of files) {
      const version = basename(file, '.sql').split('_')[0];
      const name = basename(file, '.sql').slice(version.length + 1);
      const filepath = resolve(MIGRATIONS_DIR, file);
      const sql = readFileSync(filepath, 'utf-8');

      if (applied.has(version)) {
        const existing = applied.get(version)!;
        const currentChecksum = computeChecksum(sql);
        if (existing.checksum && existing.checksum !== currentChecksum) {
          console.warn(`⚠️  ${version} - ${name}: CHECKSUM DIVERGENTE!`);
          console.warn(`   Banco: ${existing.checksum}`);
          console.warn(`   Arquivo: ${currentChecksum}`);
          console.warn(`   ⚠️  Migração NÃO será reaplicada. Verifique manualmente.`);
        } else {
          console.log(`  ⏭️  ${version} - ${name} (já aplicada)`);
        }
        skippedCount++;
        continue;
      }

      console.log(`🚀 Aplicando ${version} - ${name}...`);
      await applyMigration(pool, version, name, sql);
      appliedCount++;
    }

    console.log('');
    console.log('📊 Resumo:');
    console.log(`   Aplicadas: ${appliedCount}`);
    console.log(`   Puladas:   ${skippedCount}`);
    console.log(`   Total:     ${files.length}`);
    console.log('');

    if (appliedCount > 0) {
      console.log('✅ Migrações concluídas com sucesso!');
    } else {
      console.log('✅ Banco já está atualizado.');
    }
  } catch (error) {
    console.error('❌ Erro durante migração:', error);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();