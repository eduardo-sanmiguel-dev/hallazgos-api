import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../shared/guards/admin.guard.js';

import { EmployeesService } from './employees.service.js';
import {
  CreateEmployeeDto,
  FiltersEmployeeDto,
  UpdateEmployeeDto,
} from './dto/index.js';
import { withDefaultPage } from '../shared/dto/pagination.decorators.js';

@Controller('employees')
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() createEmployeeDto: CreateEmployeeDto) {
    return this.employeesService.create(createEmployeeDto);
  }

  @Post('seed')
  @UseGuards(AdminGuard)
  seed() {
    return this.employeesService.seed();
  }

  @Get()
  findAll(@Query() filtersEmployeeDto: FiltersEmployeeDto) {
    // Selectores (view=options): la lista ligera completa. La tabla, siempre
    // paginada (sin page/limit, la primera página).
    return this.employeesService.findAll(
      filtersEmployeeDto.view === 'options'
        ? filtersEmployeeDto
        : withDefaultPage(filtersEmployeeDto),
    );
  }

  @Get('catalogs')
  findCatalogs() {
    return this.employeesService.findCatalogs();
  }

  @Get('positions')
  findPositions() {
    return this.employeesService.findPositions();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.employeesService.findOne(+id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id') id: string,
    @Body() updateEmployeeDto: UpdateEmployeeDto,
  ) {
    return this.employeesService.update(+id, updateEmployeeDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id') id: string) {
    return this.employeesService.remove(+id);
  }
}
