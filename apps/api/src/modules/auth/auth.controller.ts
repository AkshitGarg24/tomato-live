import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import { Public } from '../../common/auth/public.decorator';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { LoginDto, LoginResponse, RegisterDto, RegisterResponse, UserResponse } from './auth.dto';
import { AuthService } from './auth.service';
import { CurrentUser } from './current-user.decorator';

@ApiTags('Auth')
@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @RateLimit(5)
  @Public()
  @ApiOperation({ summary: 'Create a customer account' })
  @ApiCreatedResponse({ type: RegisterResponse })
  @ApiInvalidInput('email', 'must be an email')
  @ApiErrorResponse('EMAIL_TAKEN', 'The email is already registered.', {
    message: 'A user with this email already exists.',
  })
  register(@Body() body: RegisterDto): Promise<RegisterResponse> {
    return this.auth.register(body);
  }

  @Post('login')
  @RateLimit(10, { byEmail: true })
  @HttpCode(200)
  @Public()
  @ApiOperation({ summary: 'Get a token for an existing account of any role' })
  @ApiOkResponse({ type: LoginResponse })
  @ApiInvalidInput('email', 'must be an email')
  @ApiErrorResponse('UNAUTHENTICATED', 'Wrong password or unknown email, with the same answer.', {
    message: 'Wrong email or password.',
  })
  login(@Body() body: LoginDto): Promise<LoginResponse> {
    return this.auth.login(body);
  }

  @Get('me')
  @ApiNeedsToken('The token is missing, invalid or expired, or its user no longer exists.')
  @ApiOperation({ summary: 'The logged-in user' })
  @ApiOkResponse({ type: UserResponse })
  async me(@CurrentUser() { id }: AuthUser): Promise<UserResponse> {
    return { user: await this.auth.getUser(id) };
  }
}
