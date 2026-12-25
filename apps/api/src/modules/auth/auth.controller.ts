import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user';
import { Public } from '../../common/auth/public.decorator';
import { ApiErrorResponse } from '../../common/errors/api-error-response.decorator';
import { LoginDto, LoginResponse, RegisterDto, RegisterResponse, UserResponse } from './auth.dto';
import { AuthService } from './auth.service';
import { CurrentUser } from './current-user.decorator';

@ApiTags('Auth')
@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @Public()
  @ApiOperation({ summary: 'Create a customer account' })
  @ApiCreatedResponse({ type: RegisterResponse })
  @ApiErrorResponse('EMAIL_TAKEN', 'The email is already registered.', {
    message: 'A user with this email already exists.',
  })
  register(@Body() body: RegisterDto): Promise<RegisterResponse> {
    return this.auth.register(body);
  }

  @Post('login')
  @HttpCode(200)
  @Public()
  @ApiOperation({ summary: 'Get a token for an existing account of any role' })
  @ApiOkResponse({ type: LoginResponse })
  @ApiErrorResponse('UNAUTHENTICATED', 'Wrong password or unknown email, with the same answer.', {
    message: 'Wrong email or password.',
  })
  login(@Body() body: LoginDto): Promise<LoginResponse> {
    return this.auth.login(body);
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The logged-in user' })
  @ApiOkResponse({ type: UserResponse })
  @ApiErrorResponse('UNAUTHENTICATED', 'The token is missing, invalid or expired.', {
    message: 'A valid access token is required.',
  })
  async me(@CurrentUser() { id }: AuthUser): Promise<UserResponse> {
    return { user: await this.auth.getUser(id) };
  }
}
