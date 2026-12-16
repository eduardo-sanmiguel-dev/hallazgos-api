import { IsOptional, IsString, MaxLength } from 'class-validator';

export class SaveSolutionDto {
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  descriptionSolution?: string;
}
