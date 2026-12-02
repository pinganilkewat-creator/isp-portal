import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { RequirePermissions } from '../auth/decorators';
import { AuditService } from './audit.service';

class AuditQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  pageSize = 50;

  @IsOptional() @IsString() @MaxLength(80)
  action?: string;

  @IsOptional() @IsString() @MaxLength(30)
  actorId?: string;

  @IsOptional() @IsString() @MaxLength(40)
  entityType?: string;

  @IsOptional() @IsString() @MaxLength(80)
  q?: string;

  @IsOptional() @IsString() @MaxLength(20)
  category?: string;
}

@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit.read')
  list(@Query() q: AuditQueryDto) {
    return this.audit.list(q);
  }
}
