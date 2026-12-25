import { CustomDecorator, SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';

/** Opens an endpoint, or all endpoints of a controller, to requests without a token. */
export const Public = (): CustomDecorator => SetMetadata(IS_PUBLIC, true);
