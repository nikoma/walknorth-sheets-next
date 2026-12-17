import { ObjMetadata, ObjSnapshot, ObjSnapshotWithMetadata } from "app/common/DocSnapshot";
import { ExternalStorage } from "app/server/lib/ExternalStorage";
import { makeId } from "app/server/lib/idUtils";
import log from "app/server/lib/log";

import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { Pool } from "pg";

const CHUNK_SIZE = 1024 * 1024;

interface SnapshotRow {
  id: string;
  snapshot_id: string;
  last_modified: Date;
  metadata: string | null;
}

/** Stores Grist's versioned snapshots in BicDB over the PostgreSQL wire protocol. */
export class BicdbExternalStorage implements ExternalStorage {
  private _pool: Pool;

  constructor(connectionString: string) {
    this._pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
    this._pool.on("error", err => log.warn("BicdbExternalStorage: idle connection failed: %s", err.message));
  }

  public async initialize(): Promise<void> {
    await this._pool.query(`
      CREATE TABLE IF NOT EXISTS grist_snapshot_versions (
        id BIGSERIAL PRIMARY KEY,
        object_key TEXT NOT NULL,
        snapshot_id TEXT NOT NULL,
        last_modified TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        metadata TEXT
      )
    `);
    await this._pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS grist_snapshot_key_version
      ON grist_snapshot_versions (object_key, snapshot_id)
    `);
    await this._pool.query(`
      CREATE INDEX IF NOT EXISTS grist_snapshot_key_order
      ON grist_snapshot_versions (object_key, id)
    `);
    await this._pool.query(`
      CREATE TABLE IF NOT EXISTS grist_snapshot_chunks (
        version_id BIGINT NOT NULL REFERENCES grist_snapshot_versions(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        content BYTEA NOT NULL,
        PRIMARY KEY (version_id, chunk_index)
      )
    `);
  }

  public async exists(key: string, snapshotId?: string): Promise<boolean> {
    return Boolean(await this._findVersion(key, snapshotId));
  }

  public async head(key: string, snapshotId?: string): Promise<ObjSnapshotWithMetadata | null> {
    const version = await this._findVersion(key, snapshotId);
    if (!version) { return null; }
    const snapshot = this._snapshot(version);
    return version.metadata ? { ...snapshot, metadata: JSON.parse(version.metadata) } : snapshot;
  }

  public async upload(key: string, fname: string, metadata?: ObjMetadata): Promise<string> {
    const snapshotId = makeId();
    const client = await this._pool.connect();
    let discardConnection = false;
    try {
      await client.query("BEGIN");
      const { rows: [version] } = await client.query<Pick<SnapshotRow, "id">>(
        "INSERT INTO grist_snapshot_versions (object_key, snapshot_id, metadata) VALUES ($1, $2, $3) RETURNING id",
        [key, snapshotId, metadata ? JSON.stringify(metadata) : null],
      );
      let index = 0;
      for await (const chunk of createReadStream(fname, { highWaterMark: CHUNK_SIZE })) {
        await client.query(
          "INSERT INTO grist_snapshot_chunks (version_id, chunk_index, content) VALUES ($1, $2, $3)",
          [version.id, index++, chunk],
        );
      }
      await client.query("COMMIT");
      return snapshotId;
    } catch (err) {
      // A disconnected client cannot roll back, and must be removed from the pool.
      try {
        await client.query("ROLLBACK");
      } catch {
        discardConnection = true;
      }
      throw err;
    } finally {
      client.release(discardConnection);
    }
  }

  public async download(key: string, fname: string, snapshotId?: string): Promise<string> {
    const version = await this._findVersion(key, snapshotId);
    if (!version) { throw new Error(`BicdbExternalStorage: version not found for ${key}`); }
    const { rows } = await this._pool.query<{ content: Buffer | null }>(`
      SELECT chunks.content
      FROM grist_snapshot_versions AS versions
      LEFT JOIN grist_snapshot_chunks AS chunks ON chunks.version_id = versions.id
      WHERE versions.id = $1
      ORDER BY chunks.chunk_index
    `, [version.id]);
    if (!rows.length) { throw new Error(`BicdbExternalStorage: version was removed for ${key}`); }

    const staging = `${fname}.${makeId()}.tmp`;
    try {
      const chunks = rows.flatMap(({ content }) => content === null ? [] : [content]);
      await pipeline(Readable.from(chunks), createWriteStream(staging, { flags: "wx" }));
      await rename(staging, fname);
    } finally {
      await rm(staging, { force: true });
    }
    return version.snapshot_id;
  }

  public async remove(key: string, snapshotIds?: string[]): Promise<void> {
    if (snapshotIds?.length === 0) { return; }
    if (snapshotIds) {
      await this._pool.query(
        "DELETE FROM grist_snapshot_versions WHERE object_key = $1 AND snapshot_id = ANY($2::text[])",
        [key, snapshotIds],
      );
    } else {
      await this._pool.query("DELETE FROM grist_snapshot_versions WHERE object_key = $1", [key]);
    }
  }

  public async versions(key: string): Promise<ObjSnapshot[]> {
    const { rows } = await this._pool.query<SnapshotRow>(
      "SELECT id, snapshot_id, last_modified FROM grist_snapshot_versions WHERE object_key = $1 ORDER BY id DESC",
      [key],
    );
    return rows.map(row => this._snapshot(row));
  }

  public url(key: string): string {
    return `bicdb://snapshots/${key}`;
  }

  public isFatalError(): boolean {
    return true;  // BicDB is immediately consistent. Grist separately retries failed uploads.
  }

  public async close(): Promise<void> {
    await this._pool.end();
  }

  private async _findVersion(key: string, snapshotId?: string): Promise<SnapshotRow | undefined> {
    const filter = snapshotId === undefined ? "" : " AND snapshot_id = $2";
    const { rows } = await this._pool.query<SnapshotRow>(
      "SELECT id, snapshot_id, last_modified, metadata FROM grist_snapshot_versions " +
      `WHERE object_key = $1${filter} ORDER BY id DESC LIMIT 1`,
      snapshotId === undefined ? [key] : [key, snapshotId],
    );
    return rows[0];
  }

  private _snapshot(row: SnapshotRow): ObjSnapshot {
    return { snapshotId: row.snapshot_id, lastModified: row.last_modified.toISOString() };
  }
}
