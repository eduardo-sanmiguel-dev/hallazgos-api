import { join } from 'path';

import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseIntPipe,
  Delete,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { EppAccessGuard } from '../shared/guards/epp-access.guard.js';
import { Idempotent } from '../idempotency/idempotency.interceptor.js';

import XlsxPopulate from 'xlsx-populate';
import { traced } from '../shared/tracing/traced.js';
import type { Response } from 'express';

import {
  buildAttachmentContentDisposition,
  formatDateToDDMMYYYY,
} from '../shared/utils/index.js';
import {
  countWrappedLines,
  wrappedTextHeight,
} from '../shared/utils/excel-row-height.js';

import { ExtinguisherInspectionsService } from './extinguisher-inspections.service.js';
import {
  CreateExtinguisherInspectionDto,
  QueryExtinguisherInspectionDto,
  UpdateExtinguisherInspectionDto,
} from './dto/index.js';
import { withDefaultPage } from '../shared/dto/pagination.decorators.js';

@Controller('extinguisher-inspections')
export class ExtinguisherInspectionsController {
  private readonly filePath: string = join(
    process.cwd(),
    'src/files',
    'RGOSGSST49 Revisión y mantenimiento de extintores.xlsx',
  );

  constructor(
    private readonly extinguisherInspectionsService: ExtinguisherInspectionsService,
  ) {}

  @Post()
  @UseGuards(EppAccessGuard)
  @Idempotent()
  create(
    @Body() createExtinguisherInspectionDto: CreateExtinguisherInspectionDto,
  ) {
    return this.extinguisherInspectionsService.create(
      createExtinguisherInspectionDto,
    );
  }

  @Get()
  findAll(
    @Query() queryExtinguisherInspectionDto: QueryExtinguisherInspectionDto,
  ) {
    // Siempre paginado por HTTP (sin page/limit, la primera página).
    return this.extinguisherInspectionsService.findAll(
      withDefaultPage(queryExtinguisherInspectionDto),
    );
  }

  @Get('download/file/:id')
  async downloadFile(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const inspection = await this.extinguisherInspectionsService.findOne(id);
    // Span propio: armar el Excel era tiempo sin explicar en la traza.
    const fileBuffer = await traced(
      'excel.build',
      { 'excel.rows': inspection.evaluations.length },
      () => this.buildExcel(inspection),
    );
    const fileName =
      await this.extinguisherInspectionsService.getDownloadFileName(
        inspection.id,
      );

    res.setHeader(
      'Content-Disposition',
      buildAttachmentContentDisposition(fileName),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    return res.send(fileBuffer);
  }

  /** Formato RGOSGSST49 de una inspección, desde la plantilla. */
  private async buildExcel(
    inspection: Awaited<ReturnType<ExtinguisherInspectionsService['findOne']>>,
  ): Promise<Buffer> {
    // El LEFT JOIN de findOne siempre trae la lista (vacía si no hay).
    const evaluations = inspection.evaluations;

    const workbook = await XlsxPopulate.fromFileAsync(this.filePath);

    const sheets = workbook
      .sheets()
      .filter((currentSheet) =>
        currentSheet.name().startsWith('RESGISTRO EXTINTORES'),
      );

    const inspectionDate = formatDateToDDMMYYYY(
      new Date(inspection.inspectionDate).toISOString(),
    );

    const startRow = 9;
    const templateEndRow = 34;
    const footerTemplateRow = 35;
    const templateCapacity = templateEndRow - startRow + 1;
    // Columna EXTINTOR Nº: en la plantilla mide 7.43 y códigos como "F4E-321"
    // se partían en dos líneas. La hoja imprime "ajustada a 1 página de ancho",
    // así que ensancharla solo reduce un poco la escala de impresión.
    const extinguisherNumberColumnWidth = 10;
    const columnNameToNumber = (columnName: string) => {
      let result = 0;

      for (let i = 0; i < columnName.length; i++) {
        result = result * 26 + (columnName.charCodeAt(i) - 64);
      }

      return result;
    };

    const columnNumberToName = (columnNumber: number) => {
      let result = '';
      let current = columnNumber;

      while (current > 0) {
        const remainder = (current - 1) % 26;
        result = String.fromCharCode(65 + remainder) + result;
        current = Math.floor((current - 1) / 26);
      }

      return result;
    };

    for (const sheet of sheets) {
      sheet
        .cell('B4')
        .value(`RESPONSABLE: ${inspection.responsible?.name || '-'}`);
      sheet.cell('I4').value(inspectionDate);
      sheet.cell('R4').value(inspection.manufacturingPlant?.name || '-');
      sheet.column('C').width(extinguisherNumberColumnWidth);

      // La fila 35 del layout es el footer y debe mantenerse al final.
      const footerRowHeight = sheet.row(footerTemplateRow).height();
      // xlsx-populate siempre inicializa _mergeCells (objeto ref → nodo).
      const footerMergeRefs = Object.keys((sheet as any)._mergeCells)
        .map((ref) => ({
          ref,
          match: ref.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/),
        }))
        .filter(({ match }) => match !== null)
        .map(({ ref, match }) => ({
          ref,
          startCol: columnNameToNumber(match[1]),
          startRowRef: Number(match[2]),
          endCol: columnNameToNumber(match[3]),
          endRowRef: Number(match[4]),
        }))
        .filter(
          ({ startCol, startRowRef, endCol, endRowRef }) =>
            // Combinaciones que tocan la fila del footer, dentro de B:S.
            startRowRef <= footerTemplateRow &&
            endRowRef >= footerTemplateRow &&
            startCol >= 2 &&
            endCol <= 19,
        );

      // Combinaciones horizontales de las filas de datos de la plantilla (ej.
      // observaciones en R:S). Se replican en las filas agregadas y se usan
      // para medir el ancho real de la celda al calcular su altura.
      const dataRowMerges = Object.keys((sheet as any)._mergeCells)
        .map((ref) => ref.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/))
        .filter(
          (match) =>
            match &&
            Number(match[2]) === templateEndRow &&
            Number(match[4]) === templateEndRow,
        )
        .map((match) => ({
          startCol: columnNameToNumber(match[1]),
          endCol: columnNameToNumber(match[3]),
        }));

      const dataCellWidth = (col: number) => {
        const merge = dataRowMerges.find(({ startCol }) => startCol === col);
        const endCol = merge?.endCol ?? col;
        let width = 0;

        for (let current = col; current <= endCol; current++) {
          width += sheet.column(current).width() ?? 8.43;
        }

        return width;
      };

      const footerSnapshot = Array.from({ length: 18 }, (_, idx) => {
        const col = 2 + idx;
        const source = sheet.cell(footerTemplateRow, col);

        return {
          col,
          value: source.value(),
          styles: {
            bold: source.style('bold'),
            italic: source.style('italic'),
            underline: source.style('underline'),
            fontColor: source.style('fontColor'),
            fontFamily: source.style('fontFamily'),
            fontSize: source.style('fontSize'),
            fill: source.style('fill'),
            horizontalAlignment: source.style('horizontalAlignment'),
            verticalAlignment: source.style('verticalAlignment'),
            wrapText: source.style('wrapText'),
            numberFormat: source.style('numberFormat'),
            border: source.style('border'),
          },
        };
      });

      const dataBaseFontColorByColumn = Array.from({ length: 18 }, (_, idx) => {
        const col = 2 + idx;
        return {
          col,
          fontColor: sheet.cell(startRow, col).style('fontColor'),
          bold: sheet.cell(startRow, col).style('bold'),
        };
      });

      const rowsToPrepare = Math.max(templateCapacity, evaluations.length);
      const endDynamicRow = startRow + rowsToPrepare - 1;

      // xlsx-populate en este proyecto no expone insertAndCopyDown,
      // por lo que replicamos la altura de la fila plantilla hacia abajo.
      if (endDynamicRow > templateEndRow) {
        const templateRowHeight = sheet.row(templateEndRow).height();

        for (let row = templateEndRow + 1; row <= endDynamicRow; row++) {
          if (templateRowHeight !== undefined) {
            sheet.row(row).height(templateRowHeight);
          }
        }
      }

      // Estilo de las filas de datos: el de su fila en la plantilla (las
      // agregadas, el de la última), con el color y negritas de la primera
      // (no heredar colores del footer, p. ej. rojo) y, con evaluación, EXTINTOR
      // Nº y observaciones centrados (en las agregadas el formato es una copia).
      // Las celdas con el mismo resultado comparten un estilo: xlsx-populate
      // crea uno nuevo (con su fuente, relleno y borde) por cada celda que se
      // estiliza, y antes eran miles de estilos iguales para una inspección
      // de 122 extintores (lento de armar, de comprimir y de abrir en Excel).
      // Ids de estilo de la plantilla, leídos antes de cambiar ninguno (datos
      // internos de xlsx-populate, como _mergeCells): el estilo ya editado en
      // memoria si lo hay, si no el del archivo.
      const styleIdOf = (cell: unknown) => {
        const { _style, _styleId } = cell as {
          _style?: { id: () => number };
          _styleId?: number;
        };
        return _style ? _style.id() : _styleId;
      };
      const templateStyleIds = Array.from(
        { length: templateCapacity },
        (_, rowIdx) =>
          Array.from({ length: 18 }, (_, colIdx) =>
            styleIdOf(sheet.cell(startRow + rowIdx, 2 + colIdx)),
          ),
      );
      const sharedStyles = new Map<string, unknown>();
      const dataStyle = (
        sourceStyleId: number | undefined,
        col: number,
        centered: boolean,
      ) => {
        const key = `${sourceStyleId}:${col}:${centered}`;
        let style = sharedStyles.get(key);

        if (!style) {
          const base = dataBaseFontColorByColumn[col - 2];
          const created = (workbook as any)
            .styleSheet()
            .createStyle(sourceStyleId);
          created.style('fontColor', base.fontColor ?? '000000');
          // bold siempre es booleano en xlsx-populate.
          created.style('bold', base.bold);
          if (centered) {
            created.style('horizontalAlignment', 'center');
            created.style('verticalAlignment', 'center');
            created.style('wrapText', true);
          }
          style = created;
          sharedStyles.set(key, style);
        }

        return style;
      };

      for (let row = startRow; row <= endDynamicRow; row++) {
        const sourceRow = Math.min(row, templateEndRow) - startRow;
        const hasEvaluation = row - startRow < evaluations.length;

        for (let col = 2; col <= 19; col++) {
          const cell = sheet.cell(row, col);
          const centered = hasEvaluation && (col === 3 || col === 18);

          cell.value(null);
          (cell as any).style(
            dataStyle(templateStyleIds[sourceRow][col - 2], col, centered),
          );
        }
      }

      evaluations.forEach((evaluation, idx) => {
        const currentRow = startRow + idx;

        sheet.cell(`B${currentRow}`).value(evaluation.location || '-');
        sheet
          .cell(`C${currentRow}`)
          .value(evaluation.extinguisherNumber || '-');
        sheet
          .cell(`D${currentRow}`)
          .value(evaluation.typeOfExtinguisher || '-');
        sheet.cell(`E${currentRow}`).value(evaluation.capacity || '-');

        sheet.cell(`F${currentRow}`).value(evaluation.pressureManometer || 'C');
        sheet.cell(`G${currentRow}`).value(evaluation.valve || 'C');
        sheet.cell(`H${currentRow}`).value(evaluation.hose || 'C');
        sheet.cell(`I${currentRow}`).value(evaluation.cylinder || 'C');
        sheet.cell(`J${currentRow}`).value(evaluation.barrette || 'C');
        sheet.cell(`K${currentRow}`).value(evaluation.seal || 'C');
        sheet.cell(`L${currentRow}`).value(evaluation.cornet || 'C');
        sheet.cell(`M${currentRow}`).value(evaluation.access || 'C');
        sheet.cell(`N${currentRow}`).value(evaluation.support || 'C');
        sheet.cell(`O${currentRow}`).value(evaluation.signaling || 'C');

        sheet
          .cell(`P${currentRow}`)
          .value(
            formatDateToDDMMYYYY(
              new Date(evaluation.nextRechargeDate).toISOString(),
            ),
          );
        sheet
          .cell(`Q${currentRow}`)
          .value(
            formatDateToDDMMYYYY(
              new Date(evaluation.maintenanceDate).toISOString(),
            ),
          );
        sheet.cell(`R${currentRow}`).value(evaluation.observations || '');

        // La plantilla tiene filas de altura fija (una línea) y Excel no las
        // reajusta al abrir: textos largos con "ajustar texto" (ej. tipo
        // "Extintor de Solkaflan" u observaciones) quedaban cortados.
        // Solo se aumenta la altura cuando el contenido lo necesita.
        const neededHeight = Math.max(
          0,
          ...Array.from({ length: 18 }, (_, idx) => {
            const cell = sheet.cell(currentRow, 2 + idx);
            const value = cell.value();

            if (!cell.style('wrapText') || value == null || value === '') {
              return 0;
            }

            const text = String(value);
            const width = dataCellWidth(2 + idx);
            const fontSize = cell.style('fontSize') ?? 10;

            // Una sola línea ya cabe en la altura de la plantilla.
            return countWrappedLines(text, width, fontSize) > 1
              ? wrappedTextHeight(text, width, fontSize)
              : 0;
          }),
        );
        const currentHeight = sheet.row(currentRow).height() ?? 15;

        if (neededHeight > currentHeight) {
          sheet.row(currentRow).height(neededHeight);
        }
      });

      const footerTargetRow = Math.max(footerTemplateRow, endDynamicRow + 1);

      if (footerTargetRow !== footerTemplateRow) {
        for (const mergeInfo of footerMergeRefs) {
          sheet.range(mergeInfo.ref).merged(false);

          const rowOffset = mergeInfo.startRowRef - footerTemplateRow;
          const endRowOffset = mergeInfo.endRowRef - footerTemplateRow;
          const targetStartRow = footerTargetRow + rowOffset;
          const targetEndRow = footerTargetRow + endRowOffset;
          const targetRef = `${columnNumberToName(mergeInfo.startCol)}${targetStartRow}:${columnNumberToName(mergeInfo.endCol)}${targetEndRow}`;

          sheet.range(targetRef).merged(true);
        }
      }

      // Las filas agregadas deben tener las mismas combinaciones que las de la
      // plantilla; sin ellas las observaciones se centraban solo en R y se veían
      // corridas a la izquierda. Va después de mover el footer para no encimar
      // sus combinaciones originales de la fila 35.
      for (let row = templateEndRow + 1; row <= endDynamicRow; row++) {
        for (const { startCol, endCol } of dataRowMerges) {
          sheet.range(row, startCol, row, endCol).merged(true);
        }
      }

      if (footerRowHeight !== undefined) {
        sheet.row(footerTargetRow).height(footerRowHeight);
      }

      for (const cellData of footerSnapshot) {
        const target = sheet.cell(footerTargetRow, cellData.col);

        target.value(cellData.value);
        target.style('bold', cellData.styles.bold);
        target.style('italic', cellData.styles.italic);
        target.style('underline', cellData.styles.underline);
        target.style('fontColor', cellData.styles.fontColor);
        target.style('fontFamily', cellData.styles.fontFamily);
        target.style('fontSize', cellData.styles.fontSize);
        target.style('fill', cellData.styles.fill);
        target.style(
          'horizontalAlignment',
          cellData.styles.horizontalAlignment,
        );
        target.style('verticalAlignment', cellData.styles.verticalAlignment);
        target.style('wrapText', cellData.styles.wrapText);
        target.style('numberFormat', cellData.styles.numberFormat);
        target.style('border', cellData.styles.border);
      }

      sheet.definedName(
        '_xlnm.Print_Area',
        sheet.range(`A1:S${footerTargetRow}`),
      );
    }

    return workbook.outputAsync() as Promise<Buffer>;
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.extinguisherInspectionsService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(EppAccessGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateExtinguisherInspectionDto: UpdateExtinguisherInspectionDto,
  ) {
    return this.extinguisherInspectionsService.update(
      id,
      updateExtinguisherInspectionDto,
    );
  }

  @Delete(':id')
  @UseGuards(EppAccessGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.extinguisherInspectionsService.remove(id);
  }
}
