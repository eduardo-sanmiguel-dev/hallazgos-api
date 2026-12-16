import {
  HttpException,
  HttpStatus,
  Injectable,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { TDocumentDefinitions } from 'pdfmake/interfaces.js';

import { ERROR_CODES, apiError } from '../../shared/errors/error-codes.js';
import {
  WorkerPool,
  WorkerPoolBusyError,
} from '../../shared/utils/worker-pool.js';
import { traced } from '../../shared/tracing/traced.js';

/**
 * Hilo de pdfmake por proceso. Producción corre dos procesos (PM2): dos PDF a
 * la vez como máximo, y cada uno deja libres los demás núcleos.
 */
const PDF_WORKERS = 1;
/** PDF en espera por proceso; más allá, 429 y se intenta en un momento. */
const PDF_MAX_QUEUE = 4;
/** Un PDF de 500 filas con miniaturas usa ~150 MB; holgura sin arriesgar la API. */
const PDF_WORKER_MEMORY_MB = 768;

/**
 * PDF en curso por proceso, contando desde que se piden (consulta y
 * miniaturas incluidas): los que caben en el hilo más los que esperan.
 */
export const PDF_MAX_IN_FLIGHT = PDF_WORKERS + PDF_MAX_QUEUE;

export const PDF_BUSY_MESSAGE =
  'Se están generando muchos PDF en este momento. Intenta de nuevo en un minuto.';

/**
 * Arma PDF de pdfmake en un worker_threads (render-pdf.worker.mjs): el CPU
 * que ocupa no bloquea las demás peticiones de la API.
 */
@Injectable()
export class PdfRendererService implements OnModuleDestroy {
  private readonly pool = new WorkerPool<TDocumentDefinitions, ArrayBuffer>(
    new URL('./render-pdf.worker.mjs', import.meta.url),
    {
      size: PDF_WORKERS,
      maxQueue: PDF_MAX_QUEUE,
      resourceLimits: { maxOldGenerationSizeMb: PDF_WORKER_MEMORY_MB },
      taskTimeoutMs: 60_000,
    },
  );

  private inFlight = 0;

  /**
   * Reserva un lugar antes de consultar la base y hacer miniaturas: antes el
   * límite se revisaba hasta el armado, y muchas descargas a la vez ya
   * habían hecho todo ese trabajo. Sin lugar, 429 de inmediato. Devuelve la
   * función que lo libera (llamarla al terminar, con éxito o error).
   */
  admit(): () => void {
    if (this.inFlight >= PDF_MAX_IN_FLIGHT) throw this.busy();
    this.inFlight++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight--;
    };
  }

  private busy() {
    return new HttpException(
      apiError(PDF_BUSY_MESSAGE, ERROR_CODES.tooManyRequests),
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  // pdf.queued: PDF que ya esperaban; con el hilo ocupado, parte del tiempo
  // del span es espera y no armado.
  render(docDefinition: TDocumentDefinitions): Promise<Buffer> {
    return traced(
      'pdf.render',
      { 'pdf.queued': this.pool.queued },
      async (span) => {
        try {
          const pdf = Buffer.from(await this.pool.run(docDefinition));
          span.setAttribute('pdf.bytes', pdf.length);
          return pdf;
        } catch (error) {
          if (error instanceof WorkerPoolBusyError) throw this.busy();
          throw error;
        }
      },
    );
  }

  onModuleDestroy() {
    return this.pool.close();
  }
}
