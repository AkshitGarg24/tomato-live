import { ValidateBy, ValidationOptions } from 'class-validator';

/** Checks that every number in a list is larger than the one before it. */
export function IsIncreasing(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isIncreasing',
      validator: {
        validate: (value: unknown) =>
          Array.isArray(value) &&
          value.every((item, index) => index === 0 || Number(item) > Number(value[index - 1])),
      },
    },
    options,
  );
}
