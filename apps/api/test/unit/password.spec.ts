import { PasswordService } from '../../src/modules/auth/password.service';

describe('PasswordService', () => {
  const passwords = new PasswordService();
  beforeAll(() => passwords.onModuleInit());

  it('uses argon2id with 19 MiB, 2 passes and 1 thread, and a new salt each time', async () => {
    const first = await passwords.hash('correct-password');
    const second = await passwords.hash('correct-password');

    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(first).not.toBe(second);
  });

  it('accepts only the right password', async () => {
    const hash = await passwords.hash('correct-password');

    await expect(passwords.verify(hash, 'correct-password')).resolves.toBe(true);
    await expect(passwords.verify(hash, 'wrong-password')).resolves.toBe(false);
    await expect(passwords.verify(hash, '')).resolves.toBe(false);
  });

  it('checks a hash even if the user has none, and refuses', async () => {
    const verify = jest.spyOn(jest.requireActual<typeof import('argon2')>('argon2'), 'verify');

    await expect(passwords.verify(null, 'any-password')).resolves.toBe(false);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith(
      expect.stringMatching(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/),
      'any-password',
    );
  });
});
