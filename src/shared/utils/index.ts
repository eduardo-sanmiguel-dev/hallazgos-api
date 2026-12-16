import * as path from 'path';
import { safeFilePath } from './safe-file-path.js';

export const expireTime = 60 * 60 * 24 * 30; // 30 days in seconds

export { formatDateTime, durantionToTime } from './date-time.js';

export const formatDateToYYYYMMDD = (dateString: string) => {
  const date = dateString.split('T')[0].split('-');
  return `${date[0]}-${date[1]}-${date[2]}`;
};

export const formatDateToDDMMYYYY = (dateString: string) => {
  const date = dateString.split('T')[0].split('-');
  return `${date[2]}/${date[1]}/${date[0]}`;
};

/**
 * Ruta de una imagen de public/static/images (relativa, p. ej.
 * `evidences/foto.jpg`), o null si no existe o sale de la carpeta.
 */
export function staticImagePath(img: string): string | null {
  const imagesRoot = path.join(process.cwd(), 'public', 'static', 'images');
  if (img.startsWith('evidences/')) {
    return safeFilePath(
      path.join(imagesRoot, 'evidences'),
      img.slice('evidences/'.length),
    );
  }
  return safeFilePath(imagesRoot, img);
}

export function calculateAge(birthDate: string | Date): number {
  const today = new Date();
  const birth = new Date(birthDate);

  let age = today.getFullYear() - birth.getFullYear();
  const month = today.getMonth() - birth.getMonth();

  if (month < 0 || (month === 0 && today.getDate() < birth.getDate())) {
    age--;
  }

  return age;
}

export * from './query-string-array-transformer.util.js';
export * from './timezone.js';
export * from './file-name.js';
export * from './paginate.js';
export * from './sort.js';
export * from './temp-dir.js';
export * from './image-upload.js';
export * from './plant-scope.js';
