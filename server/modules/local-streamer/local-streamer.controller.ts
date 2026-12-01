import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { NeedLogin } from '@server/platform';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { LocalStreamerService } from './local-streamer.service';

export class UpsertLocalStreamerDto {
  @IsString()
  @IsNotEmpty({ message: '视频号ID / 主播ID 不能为空' })
  sphId!: string;

  @IsString()
  @IsNotEmpty({ message: '主播昵称不能为空' })
  nickname!: string;

  @IsOptional()
  @IsString()
  operatorName?: string;

  @IsOptional()
  @IsString()
  groupName?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  compositeScore?: number;

  @IsOptional()
  @IsString()
  grade?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  monthlyRevenue?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ImportLocalStreamerCsvDto {
  @IsString()
  @IsNotEmpty({ message: '请提供 CSV 内容' })
  csv!: string;
}

@Controller('api/admin/local-streamers')
@NeedLogin()
@UseGuards(AdminGuard)
export class LocalStreamerController {
  constructor(private readonly service: LocalStreamerService) {}

  @Get()
  async list(@Query('keyword') keyword?: string) {
    const items = await this.service.list(keyword);
    return { items };
  }

  @Post()
  async upsert(@Body() dto: UpsertLocalStreamerDto) {
    return this.service.upsert(dto);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  @Post('import')
  async importCsv(@Body() dto: ImportLocalStreamerCsvDto) {
    return this.service.importCsv(dto.csv);
  }
}
