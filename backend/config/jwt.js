/**
 * Returns the configured JWT secret and fails fast if missing or insecure.
 */
export const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not set');
  }
  if (
    (process.env.NODE_ENV === 'production' || process.env.VERCEL) &&
    (secret === 'secret123' || secret.startsWith('change_this'))
  ) {
    throw new Error('JWT_SECRET must be set to a strong secret in production');
  }
  return secret;
};
