import { join } from 'path';

import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseIntPipe,
  Delete,
  Res,
  Query,
  Logger,
  NotFoundException,
  UseGuards,
} from '@nestjs/common';
import { EppAccessGuard } from '../shared/guards/epp-access.guard.js';

import XlsxPopulate from 'xlsx-populate';
import ExcelJS from 'exceljs';
import type { Response } from 'express';

import { traced } from '../shared/tracing/traced.js';

import {
  buildAttachmentContentDisposition,
  createTempDir,
  formatDateToYYYYMMDD,
  removeTempDir,
} from '../shared/utils/index.js';
import { UserPlantPipe } from '../shared/pipes/index.js';
import { signatureImagePosition } from './epp-signature-image.js';
import { Idempotent } from '../idempotency/idempotency.interceptor.js';
import { CreateEppDto, QueryEppDto } from './dto/index.js';
import { EppsService } from './epps.service.js';
//import { writeFileSync } from 'fs';
import { writeFile } from 'fs/promises';
import { withDefaultPage } from '../shared/dto/pagination.decorators.js';

@Controller('epps')
@UseGuards(EppAccessGuard)
export class EppsController {
  private readonly logger = new Logger(EppsController.name);

  private readonly filePath: string = join(
    process.cwd(),
    'src/files',
    'formatoEPP.xlsx',
  );

  // Nombre del archivo generado; se escribe en una carpeta temporal propia
  // de cada descarga (ver createTempDir).
  private readonly newFileName = 'archivo_actualizado.xlsx';

  private readonly imageBannerPath = join(
    process.cwd(),
    'src/files',
    'banner.png',
  );

  constructor(private readonly eppsService: EppsService) {}

  @Post()
  @Idempotent()
  create(@Body() createEppDto: CreateEppDto) {
    return this.eppsService.create(createEppDto);
  }

  @Get()
  findAll(
    @Query() query: QueryEppDto,
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    // Siempre paginado ({ data, count, page, limit }): la lista completa,
    // con el historial y las firmas, pesaba decenas de MB.
    return this.eppsService.findPaginated({
      ...withDefaultPage(query),
      manufacturingPlantId,
    });
  }

  // Historial de un colaborador: el UI lo pide al expandir su fila.
  @Get('employees/:employeeId/history')
  findEmployeeHistory(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.eppsService.findEmployeeHistory(
      employeeId,
      manufacturingPlantId,
    );
  }

  @Get('validate-delivery-frequency')
  async validateDeliveryFrequency(
    @Query('equipmentId', ParseIntPipe) equipmentId: number,
    @Query('employeeId', ParseIntPipe) employeeId: number,
  ) {
    await this.eppsService.assertEmployeeInUserPlants(employeeId);

    return this.eppsService.validateDeliveryFrequency(equipmentId, employeeId);
  }

  @Get('download/file/:employeeId')
  async downloadFile(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query('timeZone') timeZone: string,
    @Res() res: Response,
  ) {
    await this.eppsService.assertEmployeeInUserPlants(employeeId);

    const fileName = await this.eppsService.getDownloadFileName(
      employeeId,
      timeZone,
    );
    const epps = await this.eppsService.findEppsByEmployeeId(employeeId);
    const epp = epps[0];

    // Antes, sin EPP registrados el archivo fallaba al armarse y respondía 500.
    if (!epp) {
      throw new NotFoundException(
        `El empleado #${employeeId} no tiene EPP registrados`,
      );
    }

    const equipments = epps.flatMap((epp) =>
      epp.equipments.map((item) => ({ ...item, signature: epp.signature })),
    );

    // Cada descarga trabaja en su propia carpeta: con una ruta compartida, dos
    // descargas simultáneas se pisaban y se podía entregar el archivo de otro.
    const tempDir = await createTempDir('epp');
    const filePathNewFile = join(tempDir, this.newFileName);

    const FIRST_ROW = 9;
    const TEMPLATE_LEGAL_ROW = 34;
    const MAX_TEMPLATE_ROWS = TEMPLATE_LEGAL_ROW - FIRST_ROW;
    const extraRows = Math.max(0, equipments.length - MAX_TEMPLATE_ROWS);
    const legalRow = TEMPLATE_LEGAL_ROW + extraRows;

    try {
      await traced(
        'excel.build',
        { 'excel.rows': equipments.length },
        async () => {
          const populateWorkbook = await XlsxPopulate.fromFileAsync(
            this.filePath,
          );
          const sheet = populateWorkbook.sheet('EPP Personas');

          const name = epp.employee.name;
          const code = epp.employee.code;

          sheet.cell('B4').value('NOMBRE DEL EMPLEADO: ' + name);
          sheet.cell('E4').value('CÉDULA: ' + code);

          const templateLegalCell = sheet.cell(`B${TEMPLATE_LEGAL_ROW}`);
          const legalTextTemplate = templateLegalCell.value();
          if (extraRows > 0) {
            sheet
              .range(`B${TEMPLATE_LEGAL_ROW}:F${TEMPLATE_LEGAL_ROW + 2}`)
              .merged(false);
            templateLegalCell.value(undefined);
            sheet.range(`B${legalRow}:F${legalRow + 2}`).merged(true);
          }

          sheet.cell('B5').value('CARGO: ' + epp.employee.position.name);
          sheet.cell('E5').value('ÁREA: ' + epp.employee.area.name);

          for (const [idx, equipment] of equipments.entries()) {
            const currentIdx = FIRST_ROW + idx;

            sheet.cell(`B${currentIdx}`).value(equipment.equipment.name);
            sheet
              .cell(`C${currentIdx}`)
              .value(
                formatDateToYYYYMMDD(equipment.deliveryDate.toISOString()),
              );
            sheet.cell(`E${currentIdx}`).value(equipment.observations);
          }

          if (typeof legalTextTemplate === 'string') {
            const legalTextWithEmployeeData = legalTextTemplate
              .replace(/El Sr\. \(a\)\s*_+/i, `El Sr. (a) ${name}`)
              .replace(/No:\s*_+/i, `No: ${code}`);

            sheet.cell(`B${legalRow}`).value(legalTextWithEmployeeData);
          }

          await populateWorkbook.toFileAsync(filePathNewFile);

          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.readFile(filePathNewFile);
          const worksheet = workbook.worksheets[0];

          worksheet.pageSetup.printArea = `A1:G${legalRow + 2}`;
          worksheet.getColumn('F').width = 20;

          for (const [idx, equipment] of equipments.entries()) {
            const encoded = equipment.signature?.split(',')[1];
            if (!encoded) {
              throw new Error('La entrega no tiene una firma válida');
            }
            const base64 = Buffer.from(encoded, 'base64');

            const currentIdx = FIRST_ROW - 1 + idx;
            const imagePath = join(tempDir, `${currentIdx}temp-image.png`);

            await writeFile(imagePath, base64);

            const imageId = workbook.addImage({
              filename: imagePath,
              extension: 'png',
            });

            // Firmas nuevas con su proporción y centradas; las anteriores,
            // estiradas como siempre (ver epp-signature-image).
            worksheet.addImage(
              imageId,
              // Los tipos de ExcelJS no incluyen el ancla con desplazamientos
              // (nativeColOff), que la librería sí acepta.
              signatureImagePosition(
                base64,
                currentIdx,
              ) as unknown as ExcelJS.ImagePosition,
            );
          }

          const imageIdBanner = workbook.addImage({
            filename: this.imageBannerPath,
            extension: 'png',
          });

          worksheet.addImage(imageIdBanner, {
            tl: { col: 1, row: 0 },
            ext: { width: 720, height: 160 },
          });

          await workbook.xlsx.writeFile(filePathNewFile);
        },
      );

      // sendFile en lugar de download: download reemplazaría Content-Disposition
      // y no incluiría filename*.
      res.setHeader(
        'Content-Disposition',
        buildAttachmentContentDisposition(fileName),
      );
      await new Promise<void>((resolve) => {
        res.sendFile(filePathNewFile, (err) => {
          void removeTempDir(tempDir);
          if (err && !res.headersSent) {
            res.status(500).send('Error al descargar el archivo');
          }
          resolve();
        });
      });
    } catch (err) {
      void removeTempDir(tempDir);
      this.logger.error(
        'Error al procesar el archivo',
        (err as Error)?.stack ?? err,
      );
      res.status(500).send('Error al procesar el archivo');
    }
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.eppsService.findOne(id);
  }

  @Delete('history/:equipmentHistoryId')
  removeHistory(
    @Param('equipmentHistoryId', ParseIntPipe) equipmentHistoryId: number,
  ) {
    return this.eppsService.removeHistory(equipmentHistoryId);
  }
}
