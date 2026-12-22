import * as argon2 from 'argon2';

// argon2 contains compiled code, so this proves that it loads on this Node version and platform.
describe('argon2', () => {
  it('hashes with argon2id and verifies only the right password', async () => {
    const hash = await argon2.hash('correct-password');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(argon2.verify(hash, 'correct-password')).resolves.toBe(true);
    await expect(argon2.verify(hash, 'wrong-password')).resolves.toBe(false);
  });
});
