import {
  BadRequestException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { randomUUID } from 'crypto';
import { open, unlink } from 'fs/promises';
import { diskStorage } from 'multer';
import { extname } from 'path';
import sharp from 'sharp';

const EVIDENCE_IMAGES_DIR = './public/static/images/evidences';

const MAX_IMAGE_SIZE = 2 * 1024 * 1024; // 2 MB

/**
 * Píxeles máximos de una imagen (ancho × alto). Los 2 MB limitan el archivo,
 * no la imagen: un PNG de un solo color de <1 MB puede declarar 16 383 ×
 * 16 383 px (268 MP) y obligar a decodificar ~800 MB en memoria al convertir
 * o hacer miniaturas. La UI sube fotos de hasta 1920 px de lado (~3.7 MP);
 * 40 MP deja holgura para fotos antiguas sin comprimir.
 */
export const MAX_IMAGE_PIXELS = 40_000_000;

const TOO_LARGE_IMAGE_MESSAGE =
  'La imagen tiene demasiados píxeles (máximo 40 megapíxeles). Usa una foto de menor resolución.';

/**
 * Texto por campo (descripciones). Sin límite, busboy acepta 1 MB por campo
 * y campos sin fin, y multer los junta en memoria antes de validar el DTO.
 */
const MAX_FIELD_SIZE = 32 * 1024; // 32 KB

/** Campos de texto por subida: los formularios con foto mandan menos de 20. */
const MAX_FIELDS = 20;

// Mismos tipos que ya sube la UI: jpg/jpeg, png y webp.
const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

const INVALID_IMAGE_MESSAGE = 'Solo se permiten imágenes JPG, PNG o WEBP';

/**
 * Opciones de multer para imágenes de evidencias. El nombre lo genera el
 * servidor (uuid + sufijo + extensión): antes se usaba el que mandaba el
 * cliente y un nombre repetido sobrescribía la imagen de otro registro.
 */
export const imageUploadOptions = (
  suffix: string,
  maxFields = MAX_FIELDS,
): MulterOptions => ({
  storage: diskStorage({
    destination: EVIDENCE_IMAGES_DIR,
    filename(_req, file, callback) {
      const extension = extname(file.originalname).toLowerCase();
      callback(null, `${randomUUID()}-${suffix}${extension}`);
    },
  }),
  limits: {
    fileSize: MAX_IMAGE_SIZE,
    files: 1,
    fields: maxFields,
    // Los campos más la foto.
    parts: maxFields + 1,
    fieldSize: MAX_FIELD_SIZE,
  },
  fileFilter(_req, file, callback) {
    const extension = extname(file.originalname).toLowerCase();

    if (!ALLOWED_EXTENSIONS.includes(extension)) {
      return callback(new BadRequestException(INVALID_IMAGE_MESSAGE), false);
    }

    callback(null, true);
  },
});

const startsWith = (bytes: Buffer, signature: number[], offset = 0) =>
  signature.every((byte, idx) => bytes[offset + idx] === byte);

/** Revisa la firma binaria: el contenido debe ser realmente JPG, PNG o WEBP. */
export const isAllowedImageContent = (bytes: Buffer) =>
  startsWith(bytes, [0xff, 0xd8, 0xff]) ||
  startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
  (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && // RIFF
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)); // WEBP

const readHeader = async (path: string) => {
  const handle = await open(path, 'r');

  try {
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buffer, 0, 12, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
};

/** Borra el archivo subido que se rechaza (si ya no está, no importa). */
const discard = (path: string) => unlink(path).catch(() => undefined);

/**
 * Valida el contenido del archivo ya guardado; si no es una imagen permitida
 * lo borra y responde 400. La extensión sola no basta (se puede renombrar un
 * .html a .png). Sin archivo deja pasar: cada endpoint decide si es opcional.
 */
@Injectable()
export class ImageFileValidationPipe implements PipeTransform {
  async transform(file?: Express.Multer.File) {
    if (!file?.path) return file;

    if (!isAllowedImageContent(await readHeader(file.path))) {
      await discard(file.path);
      throw new BadRequestException(INVALID_IMAGE_MESSAGE);
    }

    // Dimensiones desde el encabezado (sin decodificar la imagen). Una que
    // no se puede leer tampoco es una imagen válida.
    const { width, height } = await sharp(file.path)
      .metadata()
      .catch(() => ({ width: undefined, height: undefined }));
    if (!width || !height || width * height > MAX_IMAGE_PIXELS) {
      await discard(file.path);
      throw new BadRequestException(
        width && height ? TOO_LARGE_IMAGE_MESSAGE : INVALID_IMAGE_MESSAGE,
      );
    }

    return file;
  }
}
