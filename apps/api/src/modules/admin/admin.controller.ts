import { Body, Controller, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { UserResponse } from '../auth/auth.dto';
import { Roles } from '../auth/roles.decorator';
import { NewUserDto } from './admin.dto';
import { AdminService } from './admin.service';

@ApiTags('Admin')
@ApiNeedsToken()
@Controller('api/admin')
@Roles('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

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
}
