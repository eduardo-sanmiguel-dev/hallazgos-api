import {
  buildFileNameTimestamp,
  sanitizeFileNamePart,
} from '../shared/utils/file-name.js';
import { resolveTimeZone } from '../shared/utils/timezone.js';

/** Código del formato: siempre al inicio del nombre. */
const INSPECTION_FORMAT_CODE = 'RGOSGSST49';

interface InspectionFileNameParts {
  id: number;
  plantName?: string | null;
  /** Zona IANA de la planta (manufacturing_plant."timeZone"). */
  timeZone?: string | null;
  createdAt?: Date | null;
}

/**
 * RGOSGSST49_{ID}_{Planta}_{AAAA-MM-DD}_{HHmm}_UTC±HH.xlsx
 *
 * Fecha y hora de CREACIÓN en la zona horaria de la planta, con el desfase de
 * esa fecha: la misma inspección siempre tiene el mismo nombre, sin importar
 * desde dónde se descargue.
 */
export const buildInspectionFileName = ({
  id,
  plantName,
  timeZone,
  createdAt,
}: InspectionFileNameParts) => {
  const timestamp = createdAt
    ? buildFileNameTimestamp(resolveTimeZone(timeZone), createdAt)
    : '';

  return `${[
    INSPECTION_FORMAT_CODE,
    String(id),
    sanitizeFileNamePart(plantName ?? '', ''),
    timestamp,
  ]
    .filter(Boolean)
    .join('_')}.xlsx`;
};
