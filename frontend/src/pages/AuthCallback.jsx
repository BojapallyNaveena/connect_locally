import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import API_URL from '../utils/api';
import { supabase } from '../utils/supabase';

export default function AuthCallback() {
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    const completeGoogleSignIn = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const urlError = params.get('error_description') || params.get('error');
        if (urlError) {
          throw new Error(urlError);
        }

        if (!supabase) {
          throw new Error('Supabase client is not configured');
        }

        let { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
        if (sessionErr) throw sessionErr;

        if (!sessionData?.session) {
          const code = params.get('code');
          if (code) {
            const { data: exchanged, error: exchangeErr } =
              await supabase.auth.exchangeCodeForSession(code);
            if (exchangeErr) throw exchangeErr;
            sessionData = exchanged;
          }
        }

        const accessToken = sessionData?.session?.access_token;
        if (!accessToken) {
          throw new Error('No Google session found. Please try signing in again.');
        }

        const role = localStorage.getItem('oauth_role') || 'worker';
        const customRedirect = localStorage.getItem('oauth_redirect');

        const res = await axios.post(`${API_URL}/api/auth/google`, {
          accessToken,
          role
        });

        localStorage.setItem('token', res.data.token);
        localStorage.removeItem('oauth_role');
        localStorage.removeItem('oauth_redirect');

        const target =
          customRedirect ||
          (res.data.user?.role === 'employer' ? '/post-job' : '/jobs');
        window.location.href = target;
      } catch (err) {
        if (!active) return;
        const msg =
          err.response?.data?.error ||
          err.response?.data?.message ||
          err.message ||
          'Google sign-in failed';
        setError(msg);
      }
    };

    completeGoogleSignIn();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="max-w-md w-full bg-white p-8 rounded-3xl shadow-xl border border-slate-100 text-center">
        {error ? (
          <>
            <h2 className="text-xl font-bold text-slate-900 mb-2">Google Sign-In Failed</h2>
            <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl p-3 mb-6">
              {error}
            </p>
            <Link
              to="/login"
              className="inline-block px-6 py-3 rounded-xl bg-violet-600 text-white font-semibold hover:bg-violet-700 transition-colors"
            >
              Back to Sign In
            </Link>
          </>
        ) : (
          <>
            <div className="w-10 h-10 border-4 border-violet-600 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
            <h2 className="text-xl font-bold text-slate-900 mb-1">Completing Google Sign-In...</h2>
            <p className="text-sm text-slate-500">Connecting your account to HyperLocal Connect.</p>
          </>
        )}
      </div>
    </div>
  );
}
