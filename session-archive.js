import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const directory = new URL('./.launchpad-cache/bist-sessions-v1/', import.meta.url);

export const sessionArchive = {
  async read(date) {
    return JSON.parse(await readFile(new URL(date + '.json', directory), 'utf8'));
  },
  async write(date, rows) {
    await mkdir(directory, { recursive: true });
    const temporary = new URL(randomUUID() + '.tmp', directory);
    try {
      await writeFile(temporary, JSON.stringify(rows));
      await rename(temporary, new URL(date + '.json', directory));
    } finally {
      await unlink(temporary).catch(() => {});
    }
  },
};
