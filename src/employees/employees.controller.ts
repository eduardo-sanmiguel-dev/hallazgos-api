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
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../shared/guards/admin.guard.js';
import { EppAccessGuard } from '../shared/guards/epp-access.guard.js';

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

  @Get()
  @UseGuards(EppAccessGuard)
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
  @UseGuards(EppAccessGuard)
  findCatalogs() {
    return this.employeesService.findCatalogs();
  }

  @Get('positions')
  @UseGuards(EppAccessGuard)
  findPositions() {
    return this.employeesService.findPositions();
  }

  @Get(':id')
  @UseGuards(EppAccessGuard)
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.employeesService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateEmployeeDto: UpdateEmployeeDto,
  ) {
    return this.employeesService.update(id, updateEmployeeDto);
  }

  @Delete(':id')
  @UseGuards(AdminGuard)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.employeesService.remove(id);
  }
}
