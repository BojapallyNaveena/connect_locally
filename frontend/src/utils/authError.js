export const extractAuthError = (err, fallback) => {
  if (!err?.response) {
    return 'Network error: unable to reach the server. Please check your connection and try again.';
  }
  return err.response?.data?.message || err.response?.data?.error || fallback;
};
