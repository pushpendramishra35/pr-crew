import fs from 'node:fs/promises';
import path from 'node:path';

const UPLOAD_DIR = path.resolve('uploads/avatars');

/**
 * Persists a base64-encoded avatar and returns its public URL.
 */
export function saveAvatar(userId: string, filename: string, data: string): string {
  const name = `${userId}-${filename}`;
  const target = path.join(UPLOAD_DIR, name);
  fs.writeFile(target, Buffer.from(data, 'base64'));
  return `/static/avatars/${name}`;
}
