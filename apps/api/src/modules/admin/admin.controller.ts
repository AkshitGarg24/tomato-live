import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { UserResponse } from '../auth/auth.dto';
import { Roles } from '../auth/roles.decorator';
import { NewUserDto } from './admin.dto';
import { AdminService } from './admin.service';
import { AuditResponse } from './audit.dto';
import { AuditService } from './audit.service';
import { DelaysQuery, DelaysResponse, SINCE_ISSUE } from './delays.dto';
import { DelaysService } from './delays.service';
import { RidersQuery, RidersResponse, StatsResponse } from './ops.dto';
import { OpsService } from './ops.service';

@ApiTags('Admin')
@ApiNeedsToken()
@Controller('api/admin')
@Roles('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly delays: DelaysService,
    private readonly audits: AuditService,
    private readonly ops: OpsService,
  ) {}

  @Post('users')
  @ApiOperation({ summary: 'Create a user of any role' })
  @ApiCreatedResponse({ type: UserResponse })
  @ApiInvalidInput('email', 'must be an email')
  @ApiErrorResponse('EMAIL_TAKEN', 'The email is already registered.', {
    message: 'A user with this email already exists.',
  })
  async createUser(@Body() body: NewUserDto): Promise<UserResponse> {
    return { user: await this.admin.createUser(body) };
  }

  @Get('delays')
  @ApiOperation({
    summary: 'List late orders with their reasons',
    description:
      'Every order with a stored reason, newest first, also delivered and cancelled ones. The reasons ' +
      'are checked every 30 seconds.',
  })
  @ApiOkResponse({ type: DelaysResponse })
  @ApiInvalidInput('since', SINCE_ISSUE)
  listDelays(@Query() query: DelaysQuery): Promise<DelaysResponse> {
    return this.delays.list(query);
  }

  @Get('stats')
  @ApiOperation({ summary: 'The most important numbers of the last 24 hours' })
  @ApiOkResponse({ type: StatsResponse })
  stats(): Promise<StatsResponse> {
    return this.ops.stats();
  }

  @Get('riders')
  @ApiOperation({
    summary: 'Riders who are online or carry an order, with their position',
    description: 'At most 1,000.',
  })
  @ApiOkResponse({ type: RidersResponse })
  @ApiInvalidInput('online', 'must be one of the following values: true, false')
  riders(@Query() { online }: RidersQuery): Promise<RidersResponse> {
    return this.ops.riders(online === 'true');
  }

  @Get('audit')
  @ApiOperation({
    summary: 'Check that no rule was ever broken',
    description:
      'Ten checks of all stored data, such as "no order has two riders" and "no rider carries too many ' +
      'orders". The answer is also 200 if a check fails.',
  })
  @ApiOkResponse({ type: AuditResponse })
  audit(): Promise<AuditResponse> {
    return this.audits.run();
  }
}
