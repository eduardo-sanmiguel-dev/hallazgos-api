import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';

import { AdminGuard } from '../shared/guards/admin.guard.js';
import { UserPlantPipe } from '../shared/pipes/index.js';
import { DashboardService } from './dashboard.service.js';
import { CacheService } from '../shared/cache/cache.service.js';

/** Gráficas por filtros que carga la página del dashboard. */
type DashboardChart = Extract<keyof DashboardService, `find${string}ByFilters`>;
type DashboardLoader = (...args: unknown[]) => Promise<unknown>;

@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly cache: CacheService,
  ) {}

  /**
   * Gráfica del dashboard desde el caché (se invalida con cada escritura).
   * Corre después de guards y pipes: UserPlantPipe ya validó la planta.
   */
  private cached<K extends DashboardChart>(
    chart: K,
    ...args: Parameters<DashboardService[K]>
  ): ReturnType<DashboardService[K]> {
    return this.cache.remember(
      'dashboard',
      [chart, args, this.dashboardService.cacheScope()],
      () => (this.dashboardService[chart] as DashboardLoader)(...args),
    ) as ReturnType<DashboardService[K]>;
  }

  private parseAreaIds(areaIds?: string, areaId?: string): number[] {
    const source = areaIds || areaId || '';

    return Array.from(
      new Set(
        source
          .split(',')
          .map((item) => Number(item.trim()))
          .filter((item) => Number.isFinite(item) && item > 0),
      ),
    );
  }

  private parseResponsibleIds(
    responsibleIds?: string,
    responsibleId?: string,
  ): number[] {
    const source = responsibleIds || responsibleId || '';

    return Array.from(
      new Set(
        source
          .split(',')
          .map((item) => Number(item.trim()))
          .filter((item) => Number.isFinite(item) && item > 0),
      ),
    );
  }

  private parseMainTypeIds(
    mainTypeIds?: string,
    mainTypeId?: string,
  ): number[] {
    const source = mainTypeIds || mainTypeId || '';

    return Array.from(
      new Set(
        source
          .split(',')
          .map((item) => Number(item.trim()))
          .filter((item) => Number.isFinite(item) && item > 0),
      ),
    );
  }

  private parseStates(states?: string): string[] {
    const values = [
      ...new Set(
        (states || '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    const allowed = ['Abierto', 'En progreso', 'Cerrado', 'Cancelado'];
    if (values.some((value) => !allowed.includes(value))) {
      throw new BadRequestException('Estatus no reconocido.');
    }
    return values;
  }

  // Análisis de datos de EPP: solo administradores. startDate/endDate
  // (DD/MM/YYYY) son opcionales: sin ellas, el mes en curso a la fecha.
  @Get('business-intelligence/epp')
  @UseGuards(AdminGuard)
  findBusinessIntelligenceEpp(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.dashboardService.findBusinessIntelligenceEpp(
      manufacturingPlantId,
      startDate,
      endDate,
    );
  }

  @Get('business-intelligence/epp/out-of-range')
  @UseGuards(AdminGuard)
  findBusinessIntelligenceEppOutOfRange(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.dashboardService.findBusinessIntelligenceEppOutOfRange(
      manufacturingPlantId,
      startDate,
      endDate,
    );
  }

  @Get('business-intelligence/epp/employees/:employeeId')
  @UseGuards(AdminGuard)
  findBusinessIntelligenceEppEmployee(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.dashboardService.findBusinessIntelligenceEppEmployee(
      manufacturingPlantId,
      employeeId,
      startDate,
      endDate,
    );
  }

  @Get('critical-zones')
  findCriticalZones(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.dashboardService.findCriticalZones(manufacturingPlantId);
  }

  @Get('global-summary')
  findGlobalSummary(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.dashboardService.findGlobalSummary(manufacturingPlantId);
  }

  @Get('ranking-of-responsibles')
  findRankingOfResponsibles(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.dashboardService.findRankingOfResponsibles(
      manufacturingPlantId,
    );
  }

  @Get('average-resolution-time')
  findAverageResolutionTime(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.dashboardService.findAverageResolutionTime(
      manufacturingPlantId,
    );
  }
  @Get('monthly-type-trend')
  findMonthlyTypeTrend(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.dashboardService.findMonthlyTypeTrend(manufacturingPlantId);
  }

  @Get('monthly-subtype-trend')
  findMonthlySubtypeTrend(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.dashboardService.findMonthlySubtypeTrend(manufacturingPlantId);
  }

  @Get('status')
  findAllStatus() {
    return this.dashboardService.findAllStatus();
  }

  @Get('status-by-filters')
  findStatusByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findStatusByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('priority-intervention-by-filters')
  findPriorityInterventionByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findPriorityInterventionByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('risk-level-by-filters')
  findRiskLevelByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findRiskLevelByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('areas-by-filters')
  findAreasByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findAreasByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('main-types-by-filters')
  findMainTypesByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findMainTypesByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('heatmap-by-filters')
  findHeatmapByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findHeatmapByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('assigned-responsibles-by-filters')
  findAssignedResponsiblesByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findAssignedResponsiblesByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('historical-by-month')
  findHistoricalByMonth() {
    return this.dashboardService.findHistoricalByMonth();
  }

  @Get('sankey-by-filters')
  findSankeyByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findSankeyByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('packed-bubble-by-filters')
  findPackedBubbleByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findPackedBubbleByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('solid-gauge-kpi-by-filters')
  findSolidGaugeKpiByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findSolidGaugeKpiByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('area-range-line-by-filters')
  findAreaRangeLineByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('responsibleIds') responsibleIds?: string,
    @Query('responsibleId') responsibleId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findAreaRangeLineByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseResponsibleIds(responsibleIds, responsibleId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('responsibles-by-filters')
  findResponsiblesByFilters(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Query('areaIds') areaIds?: string,
    @Query('areaId') areaId?: string,
    @Query('mainTypeIds') mainTypeIds?: string,
    @Query('mainTypeId') mainTypeId?: string,
    @Query('states') states?: string,
  ) {
    return this.cached(
      'findResponsiblesByFilters',
      manufacturingPlantId,
      startDate,
      endDate,
      this.parseAreaIds(areaIds, areaId),
      this.parseMainTypeIds(mainTypeIds, mainTypeId),
      this.parseStates(states),
    );
  }

  @Get('zones')
  findAllZones() {
    return this.dashboardService.findAllZones();
  }

  @Get('main-types')
  findAllMainTypes() {
    return this.dashboardService.findAllMainTypes();
  }

  @Get('evidences-by-month')
  findAllEvidencesByMonth(
    @Query('year', new ParseIntPipe({ optional: true })) year?: number,
  ) {
    return this.dashboardService.findAllEvidencesByMonth(year);
  }

  @Get('main-types-global-trend')
  findMainTypesGlobalTrend(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
  ) {
    return this.dashboardService.findMainTypesGlobalTrend(manufacturingPlantId);
  }

  @Get('main-types-global-trend-details')
  findMainTypesGlobalTrendDetails(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('mainTypeId', ParseIntPipe) mainTypeId: number,
  ) {
    return this.dashboardService.findMainTypesGlobalTrendDetails(
      manufacturingPlantId,
      mainTypeId,
    );
  }

  @Get('percentage-compliance-by-zone')
  findPercentageComplianceByZone(
    @Query('manufacturingPlantId', UserPlantPipe) manufacturingPlantId: number,
    @Query('mainTypeId', ParseIntPipe) mainTypeId: number,
  ) {
    return this.dashboardService.findPercentageComplianceByZone(
      manufacturingPlantId,
      mainTypeId,
    );
  }

  @Get('accidents-by-month')
  findAllAccidentsByMonth(
    @Query('year', new ParseIntPipe({ optional: true })) year?: number,
  ) {
    return this.dashboardService.findAllAccidentsByMonth(year);
  }

  @Get('top-users-by-plant')
  findTopUsersByPlant() {
    return this.dashboardService.findTopUsersByPlant();
  }

  @Get('open-vs-closed')
  findOpenVsClosed() {
    return this.dashboardService.findOpenVsClosed();
  }
}
