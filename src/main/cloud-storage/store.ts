import { transferPageSize, type TransferItem } from '../../shared/cloud-storage'
import { jobSchema, type Job } from './job'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DriveError } from './errors'

export type Profile = {
  alias: string
  rootName: string
  accountKey: string | null
  rootId: string | null
}
export class StorageStore {
  private db: DatabaseSync
  constructor(readonly directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    const path = join(directory, 'storage.sqlite')
    this.db = new DatabaseSync(path)
    try {
      chmodSync(path, 0o600)
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version
      if (
        typeof version !== 'number' ||
        version < 0 ||
        version > 4 ||
        this.db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        (version === 0 && this.db.prepare('SELECT name FROM sqlite_master LIMIT 1').get())
      )
        throw new DriveError('unavailable')
      // Retain the writer lock across short commits. Never hold a transaction over I/O.
      this.db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;')
      if (version === 0)
        this.db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE connections(id TEXT PRIMARY KEY,alias TEXT NOT NULL,rootName TEXT NOT NULL,accountKey TEXT,rootId TEXT) STRICT;
 INSERT INTO connections VALUES ('default','Google Drive','CCLink Studio',NULL,NULL);
 PRAGMA user_version=1; COMMIT;`)
      this.profile()
      if (version < 2)
        this.db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE bindings(workspace TEXT NOT NULL,directory TEXT NOT NULL,connection TEXT NOT NULL,account TEXT NOT NULL,folder TEXT NOT NULL,
 PRIMARY KEY(workspace,directory,connection,account)) STRICT;
 CREATE TABLE bind_requests(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) STRICT;
 PRAGMA user_version=2; COMMIT;`)
      this.db
        .prepare('SELECT workspace,directory,connection,account,folder FROM bindings LIMIT 0')
        .all()
      this.db.prepare('SELECT id,fingerprint FROM bind_requests LIMIT 0').all()
      if (version < 3)
        this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE jobs(id TEXT PRIMARY KEY,request TEXT UNIQUE NOT NULL,attempt INTEGER NOT NULL,data TEXT NOT NULL CHECK(json_valid(data))) STRICT;
      CREATE TABLE traffic(account TEXT NOT NULL, hour INTEGER NOT NULL,total INTEGER NOT NULL,PRIMARY KEY(account,hour)) STRICT;
      PRAGMA user_version=3; COMMIT;`)
      this.db.prepare('SELECT account,hour,total FROM traffic LIMIT 0').all()
      this.jobs()
      if (version < 4)
        this.db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE items(job TEXT NOT NULL,seq INTEGER NOT NULL,entry TEXT NOT NULL CHECK(json_valid(entry)),remote TEXT,child TEXT CHECK(child IS NULL OR json_valid(child)),PRIMARY KEY(job,seq)) STRICT;
 PRAGMA user_version=4; COMMIT;`)
      this.db.prepare('SELECT job,seq,entry,remote,child FROM items LIMIT 0').all()
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  profile(): Profile {
    const row = this.db
      .prepare("SELECT alias,rootName,accountKey,rootId FROM connections WHERE id='default'")
      .get()
    if (!row) throw new DriveError('unavailable')
    return row as Profile
  }
  save({ alias, rootName, accountKey, rootId }: Profile) {
    this.db
      .prepare("UPDATE connections SET alias=?,rootName=?,accountKey=?,rootId=? WHERE id='default'")
      .run(alias, rootName, accountKey, rootId)
  }
  binding(workspace: string, directory: string, account: string) {
    return this.db
      .prepare(
        "SELECT folder FROM bindings WHERE workspace=? AND directory=? AND connection='default' AND account=?",
      )
      .get(workspace, directory, account)?.folder as string | undefined
  }
  replay(id: string, fingerprint: string) {
    const row = this.db.prepare('SELECT fingerprint FROM bind_requests WHERE id=?').get(id)
    if (row && row.fingerprint !== fingerprint) throw new DriveError('stale')
    return !!row
  }
  bind(
    workspace: string,
    directory: string,
    account: string,
    folder: string | undefined,
    rootId: string | null,
    id: string,
    fingerprint: string,
  ) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (folder)
        this.db
          .prepare("INSERT OR REPLACE INTO bindings VALUES(?,?,'default',?,?)")
          .run(workspace, directory, account, folder)
      else
        this.db
          .prepare(
            "DELETE FROM bindings WHERE workspace=? AND directory=? AND connection='default' AND account=?",
          )
          .run(workspace, directory, account)
      this.save({ ...this.profile(), rootId })
      this.db.prepare('INSERT INTO bind_requests VALUES (?,?)').run(id, fingerprint)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  jobs() {
    return this.db
      .prepare('SELECT id,request,attempt,data FROM jobs ORDER BY rowid DESC')
      .all()
      .map((row) => {
        const job = jobSchema.parse(JSON.parse(String(row.data)))
        if (job.taskId !== row.id || job.requestId !== row.request || job.attempt !== row.attempt)
          throw new DriveError('unavailable')
        return job
      })
  }
  write(job: Job, expected?: number, delta = 0) {
    const data = JSON.stringify(jobSchema.parse(job))
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (expected === undefined)
        this.db
          .prepare('INSERT INTO jobs VALUES(?,?,?,?)')
          .run(job.taskId, job.requestId, job.attempt, data)
      else if (
        !this.db
          .prepare('UPDATE jobs SET attempt=?,data=? WHERE id=? AND attempt=?')
          .run(job.attempt, data, job.taskId, expected).changes
      )
        throw new DriveError('stale')
      if (delta > 0) {
        const hour = Math.floor(Date.now() / 3600000)
        this.db.prepare('DELETE FROM traffic WHERE hour<=?').run(hour - 24)
        this.db
          .prepare(
            'INSERT INTO traffic VALUES(?,?,?) ON CONFLICT(account,hour) DO UPDATE SET total=total+excluded.total',
          )
          .run(job.account, hour, delta)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  registerItems(id: string, entries: readonly string[]) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO items(job,seq,entry) VALUES(?,?,?)')
    const page = this.db.prepare(
      'SELECT seq,entry FROM items WHERE job=? AND seq>=? ORDER BY seq LIMIT 128',
    )
    for (let start = 0; start < entries.length; start += 128) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        entries.slice(start, start + 128).forEach((entry, i) => insert.run(id, start + i, entry))
        for (const row of page.all(id, start))
          if (entries[Number(row.seq)] !== row.entry) throw new DriveError('source_changed')
        this.db.exec('COMMIT')
      } catch (e) {
        this.db.exec('ROLLBACK')
        throw e
      }
    }
  }
  item(id: string, index: number) {
    const row = this.db
      .prepare('SELECT remote,child FROM items WHERE job=? AND seq=?')
      .get(id, index)
    if (!row) throw new DriveError('unavailable')
    return {
      remote: row.remote as string | null,
      child: row.child ? jobSchema.parse(JSON.parse(String(row.child))) : undefined,
    }
  }
  saveItem(id: string, index: number, remote?: string, child?: Job) {
    if (
      !this.db
        .prepare('UPDATE items SET remote=?,child=? WHERE job=? AND seq=?')
        .run(remote ?? null, child ? JSON.stringify(jobSchema.parse(child)) : null, id, index)
        .changes
    )
      throw new DriveError('stale')
  }
  details(job: Job, start: number): TransferItem[] {
    return this.db
      .prepare('SELECT entry,remote,child FROM items WHERE job=? AND seq>=? ORDER BY seq LIMIT ?')
      .all(job.taskId, start, transferPageSize)
      .map((row) => {
        const entry = JSON.parse(String(row.entry)) as import('./inventory').Entry
        const child = row.child ? jobSchema.parse(JSON.parse(String(row.child))) : undefined
        const verified =
          job.folderMode === 'archive'
            ? job.verified
            : entry.directory
              ? !!row.remote
              : child?.verified
        return {
          path: entry.path,
          directory: entry.directory,
          size: String(entry.size),
          sha256: entry.sha256,
          fileId:
            job.folderMode === 'archive' ? job.fileId : row.remote ? String(row.remote) : undefined,
          md5: child?.md5,
          state:
            child?.state === 'skipped'
              ? 'skipped'
              : job.items?.failed && job.items.current === entry.path
                ? 'failed'
                : verified
                  ? 'verified'
                  : 'pending',
        }
      })
  }
  changedChild(id: string, files: Map<string, import('../../shared/cloud-storage').CloudFile>) {
    const rows = this.db
      .prepare(
        'SELECT remote,child FROM items WHERE job=? AND remote IN (SELECT value FROM json_each(?))',
      )
      .all(id, JSON.stringify([...files.keys()]))
    return rows.some((row) => {
      const file = files.get(String(row.remote))!
      return (
        file.trashed ||
        (row.child && jobSchema.parse(JSON.parse(String(row.child))).version !== file.version)
      )
    })
  }
  contains(id: string, remote: string) {
    return !!this.db.prepare('SELECT 1 FROM items WHERE job=? AND remote=? LIMIT 1').get(id, remote)
  }
  traffic(account: string) {
    return String(
      this.db
        .prepare('SELECT COALESCE(SUM(total),0) AS total FROM traffic WHERE account=? AND hour>?')
        .get(account, Math.floor(Date.now() / 3600000) - 24)?.total,
    )
  }
  close() {
    if (this.db.isOpen) this.db.close()
  }
}
