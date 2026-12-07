"""Small durable store for Cospeak jobs, media, and voices."""
import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get('COSPEAK_DATA_DIR', ROOT / 'data')).resolve()


def now():
    return datetime.now(timezone.utc).isoformat()


def new_id():
    return uuid.uuid4().hex


@contextmanager
def db():
    conn = sqlite3.connect(DATA / 'speech.sqlite3', timeout=20)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    try:
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def initialize():
    for folder in ('artifacts', 'voices', 'jobs', 'live', 'tmp'):
        (DATA / folder).mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.execute('PRAGMA journal_mode=WAL')
        conn.executescript('''
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS artifacts (
                id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
                parent_id TEXT REFERENCES artifacts(id), kind TEXT NOT NULL, label TEXT NOT NULL,
                text TEXT, file TEXT, duration REAL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS voices (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                duration REAL NOT NULL, attribution TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id),
                source_id TEXT NOT NULL REFERENCES artifacts(id), result_id TEXT REFERENCES artifacts(id),
                status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, processed_seconds REAL NOT NULL DEFAULT 0,
                duration REAL NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS artifacts_session ON artifacts(session_id, created_at);
            CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, created_at);
            CREATE TABLE IF NOT EXISTS recording_uploads (
                id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE);
            CREATE TABLE IF NOT EXISTS recording_notes (
                job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, text TEXT NOT NULL);
        ''')
        columns = {row['name'] for row in conn.execute('PRAGMA table_info(jobs)')}
        for name, default in (('kind', 'transcription'), ('origin', 'unknown'), ('model', 'fluid-speech-mini'),
                              ('custom_title', '')):
            if name not in columns:
                conn.execute(f"ALTER TABLE jobs ADD COLUMN {name} TEXT NOT NULL DEFAULT '{default}'")
        if 'archived' not in columns:
            conn.execute('ALTER TABLE jobs ADD COLUMN archived INTEGER NOT NULL DEFAULT 0')
        conn.execute("UPDATE jobs SET status='queued' WHERE status='running' AND kind='transcription'")
        conn.execute("""UPDATE jobs SET status='failed', error='Cospeak restarted during speech generation.'
                        WHERE status='running' AND kind='speech'""")
        conn.execute('CREATE INDEX IF NOT EXISTS jobs_history ON jobs(created_at, id)')


def one(sql, params=()):
    with db() as conn:
        row = conn.execute(sql, params).fetchone()
        return dict(row) if row else None


def many(sql, params=()):
    with db() as conn:
        return [dict(row) for row in conn.execute(sql, params)]


def execute(sql, params=()):
    with db() as conn:
        conn.execute(sql, params)


def session(title='Untitled session'):
    identity, timestamp = new_id(), now()
    execute('INSERT INTO sessions VALUES (?,?,?,?)', (identity, title[:120], timestamp, timestamp))
    return one('SELECT * FROM sessions WHERE id=?', (identity,))


def artifact(session_id, kind, label, *, parent_id=None, text=None, file=None, duration=None, metadata=None,
             identity=None, complete_job=None):
    identity = identity or new_id()
    timestamp = now()
    with db() as conn:
        conn.execute('INSERT INTO artifacts VALUES (?,?,?,?,?,?,?,?,?,?)',
                     (identity, session_id, parent_id, kind, label[:180], text, file, duration,
                      json.dumps(metadata or {}), timestamp))
        conn.execute('UPDATE sessions SET updated_at=? WHERE id=?', (timestamp, session_id))
        if complete_job:
            conn.execute('''UPDATE jobs SET status='completed', progress=1, result_id=?, updated_at=?,
                            duration=coalesce(?, duration), processed_seconds=coalesce(?, duration)
                            WHERE id=?''', (identity, timestamp, duration, duration, complete_job))
    return get_artifact(identity)


def get_artifact(identity):
    item = one('SELECT * FROM artifacts WHERE id=?', (identity,))
    if item:
        item['metadata'] = json.loads(item['metadata'])
        item['audio_url'] = f'/api/artifacts/{identity}/audio' if item['file'] else None
    return item


def session_detail(identity):
    result = one('SELECT * FROM sessions WHERE id=?', (identity,))
    if result:
        result['artifacts'] = [get_artifact(row['id']) for row in many(
            'SELECT id FROM artifacts WHERE session_id=? ORDER BY created_at', (identity,))]
        result['jobs'] = many('SELECT * FROM jobs WHERE session_id=? ORDER BY created_at', (identity,))
    return result


def session_list():
    with db() as conn:
        conn.create_function('word_count', 1, lambda text: len((text or '').split()), deterministic=True)
        return [dict(row) for row in conn.execute('''
            SELECT s.*, coalesce(t.audio_duration_seconds, 0) AS audio_duration_seconds,
                   coalesce(t.text_word_count, 0) AS text_word_count,
                   coalesce(t.text_character_count, 0) AS text_character_count
            FROM sessions s LEFT JOIN (
                SELECT session_id,
                       sum(CASE WHEN kind='audio' THEN duration ELSE 0 END) AS audio_duration_seconds,
                       sum(CASE WHEN kind='text' THEN word_count(text) ELSE 0 END) AS text_word_count,
                       sum(CASE WHEN kind='text' THEN length(text) ELSE 0 END) AS text_character_count
                FROM artifacts GROUP BY session_id
            ) t ON t.session_id=s.id ORDER BY s.updated_at DESC LIMIT 200
        ''')]


def delete_session(identity):
    with db() as conn:
        artifacts = [row['id'] for row in conn.execute('SELECT id FROM artifacts WHERE session_id=?', (identity,))]
        jobs = [row['id'] for row in conn.execute('SELECT id FROM jobs WHERE session_id=?', (identity,))]
        conn.execute('DELETE FROM jobs WHERE session_id=?', (identity,))
        conn.execute('UPDATE artifacts SET parent_id=NULL WHERE session_id=?', (identity,))
        conn.execute('DELETE FROM sessions WHERE id=?', (identity,))
    return artifacts, jobs


def delete_artifact(identity):
    with db() as conn:
        jobs = [row['id'] for row in conn.execute(
            'SELECT id FROM jobs WHERE source_id=? OR result_id=?', (identity, identity))]
        conn.execute('DELETE FROM jobs WHERE source_id=? OR result_id=?', (identity, identity))
        conn.execute('UPDATE sessions SET updated_at=? WHERE id=(SELECT session_id FROM artifacts WHERE id=?)',
                     (now(), identity))
        conn.execute('DELETE FROM artifacts WHERE id=?', (identity,))
    return jobs


def update_job(identity, **values):
    allowed = {'status', 'progress', 'processed_seconds', 'duration', 'error', 'result_id', 'archived'}
    if not values.keys() <= allowed:
        raise ValueError('Unknown job field')
    values['updated_at'] = now()
    execute('UPDATE jobs SET ' + ','.join(f'{key}=?' for key in values) + ' WHERE id=?',
            (*values.values(), identity))


def create_job(source, *, kind, origin, model, status='queued'):
    identity, timestamp = new_id(), now()
    execute("""INSERT INTO jobs (id, session_id, source_id, status, duration, created_at, updated_at, kind, origin, model)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (identity, source['session_id'], source['id'], status, source['duration'] or 0,
             timestamp, timestamp, kind, origin, model))
    return one('SELECT * FROM jobs WHERE id=?', (identity,))


def write_notes(conn, job_id, notes):
    conn.execute('INSERT OR REPLACE INTO recording_notes VALUES (?, ?)', (job_id, notes))


def save_recording(upload_id, job_id, source, metadata, duration, model, notes, previous, notes_changed, *, title=None):
    timestamp = now()
    with db() as conn:
        conn.execute("UPDATE artifacts SET label='Live dictation', metadata=?, duration=?, parent_id=? WHERE id=?",
                     (json.dumps(metadata), duration, previous, source['id']))
        if previous:
            conn.execute("""UPDATE jobs SET source_id=?, result_id=NULL, status='queued', progress=0,
                            processed_seconds=0, duration=?, error=NULL, updated_at=?, model=? WHERE id=?""",
                         (source['id'], duration, timestamp, model, job_id))
        else:
            conn.execute("""INSERT INTO jobs (id, session_id, source_id, status, duration, created_at, updated_at, kind, origin, model)
                            VALUES (?, ?, ?, 'queued', ?, ?, ?, 'transcription', 'web', ?)""",
                         (job_id, source['session_id'], source['id'], duration, timestamp, timestamp, model))
        conn.execute('INSERT INTO recording_uploads VALUES (?, ?)', (upload_id, job_id))
        if not previous or notes_changed:
            write_notes(conn, job_id, notes)
        if title is not None:
            conn.execute('UPDATE jobs SET custom_title=? WHERE id=?', (title, job_id))


def delete_job(job):
    removed = []
    with db() as conn:
        conn.execute('DELETE FROM jobs WHERE id=?', (job['id'],))
        if job['kind'] == 'transcription' and not conn.execute(
                'SELECT 1 FROM jobs WHERE session_id=? LIMIT 1', (job['session_id'],)).fetchone():
            items = {row['id']: row for row in conn.execute(
                'SELECT id, parent_id, kind, label, metadata FROM artifacts WHERE session_id=?', (job['session_id'],))}
            versions = set()
            current = job['source_id']
            while current in items and json.loads(items[current]['metadata']).get('live') and current not in versions:
                versions.add(current)
                current = items[current]['parent_id']
            if versions and all(item['id'] in versions or
                                (item['parent_id'] in versions and item['kind'] == 'text' and item['label'] == 'Transcript')
                                for item in items.values()):
                conn.execute('UPDATE artifacts SET parent_id=NULL WHERE session_id=?', (job['session_id'],))
                conn.execute('DELETE FROM sessions WHERE id=?', (job['session_id'],))
                return list(items)
        for identity in (job['result_id'], job['source_id']):
            if not identity:
                continue
            row = conn.execute("""DELETE FROM artifacts WHERE id=?
                                  AND NOT EXISTS (SELECT 1 FROM jobs WHERE source_id=? OR result_id=?)
                                  AND NOT EXISTS (SELECT 1 FROM artifacts WHERE parent_id=?)
                                  RETURNING id""", (identity, identity, identity, identity)).fetchone()
            if row:
                removed.append(row['id'])
        conn.execute("""DELETE FROM sessions WHERE id=?
                        AND NOT EXISTS (SELECT 1 FROM jobs WHERE session_id=?)
                        AND NOT EXISTS (SELECT 1 FROM artifacts WHERE session_id=?)""",
                     (job['session_id'], job['session_id'], job['session_id']))
    return removed
