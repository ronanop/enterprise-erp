from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u=url.replace('postgresql+psycopg://','postgresql://')
with psycopg.connect(u) as conn:
  with conn.cursor() as cur:
    cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema='foundation' AND table_name='fnd_outbox_message' ORDER BY 1")
    print('COLS', [r[0] for r in cur.fetchall()])
    cur.execute('SELECT COUNT(*) FROM foundation.fnd_outbox_message')
    print('COUNT', cur.fetchone()[0])
    cur.execute('SELECT * FROM foundation.fnd_outbox_message ORDER BY created_at DESC NULLS LAST LIMIT 5')
    desc=[d[0] for d in cur.description]
    for row in cur.fetchall():
      print('---')
      for c,v in zip(desc,row):
        s=str(v)
        if len(s)>220: s=s[:220]+'...'
        print(f'{c}: {s}')
