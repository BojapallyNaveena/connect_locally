import { useState } from 'react';
import { supabase } from '../utils/supabase';

export default function GoogleAuthButton({
  role = 'worker',
  redirectTo = '',
  onError,
  label = 'Continue with Google'
}) {
  const [oauthLoading, setOauthLoading] = useState(false);

  const handleGoogleSignIn = async () => {
    if (!supabase) {
      onError?.('Google Sign-In is not configured. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
      return;
    }

    setOauthLoading(true);
    onError?.('');

    try {
      localStorage.setItem('oauth_role', role);
      if (redirectTo) {
        localStorage.setItem('oauth_redirect', redirectTo);
      } else {
        localStorage.removeItem('oauth_redirect');
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/auth/callback`
        }
      });

      if (error) {
        onError?.(error.message || 'Unable to start Google Sign-In');
        setOauthLoading(false);
      }
    } catch (err) {
      onError?.(err.message || 'Unable to start Google Sign-In');
      setOauthLoading(false);
    }
  };

  return (
    <div className="mt-5">
      <div className="relative flex items-center justify-center my-4">
        <div className="border-t border-slate-200 w-full"></div>
        <span className="bg-white px-3 text-xs font-medium uppercase tracking-wider text-slate-400 whitespace-nowrap">
          Or continue with
        </span>
        <div className="border-t border-slate-200 w-full"></div>
      </div>

      <button
        type="button"
        onClick={handleGoogleSignIn}
        disabled={oauthLoading}
        className="w-full flex items-center justify-center gap-3 py-3 px-4 border border-slate-200 rounded-xl bg-white hover:bg-slate-50 text-slate-700 font-semibold text-sm transition-all shadow-sm hover:shadow disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="#4285F4"
            d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
          />
          <path
            fill="#FBBC05"
            d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
          />
          <path
            fill="#EA4335"
            d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
          />
        </svg>
        <span>{oauthLoading ? 'Redirecting to Google...' : label}</span>
      </button>
    </div>
  );
}
