// 在线备份：用 Node 22 内置 SQLite backup API 获取一致快照，不打断写入。
// 用法：node scripts/backup-online.mjs <DATA_DIR> <BACKUP_DIR>
import { backup, DatabaseSync } from 'node:sqlite';
import { cp, mkdir, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve, sep } from 'node:path';

const [sourceArg, destinationArg] = process.argv.slice(2);
if (!sourceArg || !destinationArg) {
  console.error('用法：node scripts/backup-online.mjs <DATA_DIR> <BACKUP_DIR>');
  process.exit(2);
}
const source = resolve(sourceArg);
const destination = resolve(destinationArg);
if (source === destination || destination.startsWith(`${source}${sep}`)) {
  throw new Error('BACKUP_DIR 不能位于 DATA_DIR 内，避免把备份递归打进归档');
}
const keepRaw = process.env.KEEP ?? '14';
if (!/^[1-9]\d*$/.test(keepRaw)) throw new Error('KEEP 必须是正整数');
const lock = join(destination, '.backup-lock');
await mkdir(destination, { recursive: true });
let lockHandle;
try {
  const { open } = await import('node:fs/promises');
  lockHandle = await open(lock, 'wx');
} catch {
  throw new Error('已有备份正在执行；请完成后重试');
}
try {
  await runBackup();
} finally {
  await lockHandle.close();
  await rm(lock, { force: true });
}

async function runBackup() {
  const stamp = `${new Date().toISOString().replaceAll(':', '').replaceAll('.', '').replaceAll('-', '').slice(0, 15)}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const staging = join(destination, `.staging-${process.pid}`);
  const root = join(staging, 'data');
  await mkdir(root, { recursive: true });

  const databases = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        if (entry.name.endsWith('.db')) databases.push(path);
        else if (!entry.name.endsWith('.db-wal') && !entry.name.endsWith('.db-shm')) {
          const target = join(root, path.slice(source.length + 1));
          await mkdir(resolve(target, '..'), { recursive: true });
          await cp(path, target);
        }
      }
    }
  }
  if (!(await stat(join(source, 'root.db')).catch(() => null))?.isFile()) {
    throw new Error(`DATA_DIR 不含可读的 root.db：${source}`);
  }
  await walk(source);
  for (const path of databases) {
    const relative = path.slice(source.length + 1);
    const target = join(root, relative);
    await mkdir(resolve(target, '..'), { recursive: true });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      await backup(db, target);
      const verify = new DatabaseSync(target, { readOnly: true });
      const result = verify.prepare('PRAGMA integrity_check').get();
      if (result.integrity_check !== 'ok') throw new Error(`备份库校验失败：${relative}`);
      verify.close();
    } finally {
      db.close();
    }
  }
  const archive = join(destination, `novel-server-${stamp}.tgz`);
  const temporary = `${archive}.partial`;
  try {
    const packed = spawnSync('tar', ['czf', temporary, '-C', staging, '.'], { stdio: 'inherit' });
    if (packed.status !== 0) throw new Error('备份归档失败');
    const verified = spawnSync('tar', ['tzf', temporary], { stdio: 'pipe', encoding: 'utf8' });
    if (verified.status !== 0 || !verified.stdout.includes('./data/root.db')) {
      throw new Error('备份归档缺少根库或无法读取');
    }
    await rename(temporary, archive);
  } finally {
    await rm(temporary, { force: true });
    await rm(staging, { recursive: true, force: true });
  }
  const old = (await readdir(destination)).filter((name) => /^novel-server-.*\.tgz$/.test(name)).sort().reverse();
  for (const name of old.slice(Number(keepRaw))) await unlink(join(destination, name));
  console.log(JSON.stringify({ ok: true, archive, databases: databases.length, bytes: (await stat(archive)).size }));
}
