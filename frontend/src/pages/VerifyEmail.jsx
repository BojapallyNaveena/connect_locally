import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Mail, ShieldCheck, ArrowRight, RefreshCw, ArrowLeft, CheckCircle2 } from 'lucide-react';
import axios from 'axios';
import API_URL from '../utils/api';
import { extractAuthError } from '../utils/authError';

const RESEND_COOLDOWN_SECONDS = 60;

export default function VerifyEmail() {
  const [searchParams] = useSearchParams();
  const initialEmail = searchParams.get('email') || '';
  const redirectTarget = searchParams.get('redirect') || '/dashboard';
  const wasJustSent = searchParams.get('sent') === '1';

  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(
    wasJustSent && initialEmail
      ? `A 6-digit verification code has been sent to ${initialEmail}.`
      : ''
  );
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(wasJustSent ? RESEND_COOLDOWN_SECONDS : 0);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  // Also complete verification automatically if user clicked Supabase's default confirmation link
  useEffect(() => {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const accessToken = hashParams.get('access_token');
    const tokenHash = searchParams.get('token_hash');
    const urlError =
      hashParams.get('error_description') ||
      hashParams.get('error') ||
      searchParams.get('error_description') ||
      searchParams.get('error');

    if (urlError) {
      setError(urlError.replace(/\+/g, ' '));
      return;
    }

    if (!accessToken && !tokenHash) return;

    const completeLinkVerification = async () => {
      setLoading(true);
      setError('');
      try {
        const res = await axios.post(`${API_URL}/api/auth/verify-email-otp`, {
          accessToken,
          tokenHash
        });
        localStorage.setItem('token', res.data.token);
        setSuccess('Email verified successfully! Redirecting to your account...');
        const roleTarget =
          redirectTarget ||
          (res.data.user?.role === 'employer' ? '/post-job' : '/jobs');
        setTimeout(() => {
          window.location.href = roleTarget;
        }, 900);
      } catch (err) {
        setError(extractAuthError(err, 'Email verification failed. Please request a new confirmation email.'));
      } finally {
        setLoading(false);
      }
    };

    completeLinkVerification();
  }, [redirectTarget, searchParams]);

  const handleOtpChange = (e) => {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
    setOtp(digitsOnly);
  };

  const handleVerify = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError('Please enter your registered email address.');
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      setError('Please enter the 6-digit OTP code from your email.');
      return;
    }

    setLoading(true);
    try {
      const res = await axios.post(`${API_URL}/api/auth/verify-email-otp`, {
        email: cleanEmail,
        otp
      });

      localStorage.setItem('token', res.data.token);
      setSuccess('Email verified successfully! Redirecting to your account...');

      const roleTarget =
        redirectTarget ||
        (res.data.user?.role === 'employer' ? '/post-job' : '/jobs');

      setTimeout(() => {
        window.location.href = roleTarget;
      }, 900);
    } catch (err) {
      setError(extractAuthError(err, 'OTP verification failed. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || resending) return;
    setError('');
    setSuccess('');

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError('Please enter your email address first.');
      return;
    }

    setResending(true);
    try {
      const res = await axios.post(`${API_URL}/api/auth/resend-verification-otp`, {
        email: cleanEmail
      });
      setSuccess(res.data.message || `A new 6-digit OTP has been sent to ${cleanEmail}.`);
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      setError(extractAuthError(err, 'Failed to resend OTP. Please try again.'));
      if (err.response?.status === 429) {
        setCooldown(RESEND_COOLDOWN_SECONDS);
      }
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 py-12 px-4 sm:px-6 lg:px-8 relative overflow-hidden">
      <div className="absolute top-[-10%] right-[-10%] w-96 h-96 bg-fuchsia-500/20 rounded-full blur-3xl mix-blend-multiply"></div>
      <div className="absolute bottom-[-10%] left-[-10%] w-96 h-96 bg-violet-500/20 rounded-full blur-3xl mix-blend-multiply"></div>

      <div className="max-w-md w-full space-y-6 bg-white p-10 rounded-3xl shadow-xl shadow-slate-200/50 relative z-10 border border-slate-100">
        <div>
          <Link
            to="/register"
            className="inline-flex items-center text-sm text-slate-500 hover:text-violet-600 mb-4 transition-colors"
          >
            <ArrowLeft size={16} className="mr-1" />
            Back to Sign Up
          </Link>

          <div className="mx-auto flex justify-center">
            <div className="bg-violet-600 text-white p-3.5 rounded-2xl shadow-lg shadow-violet-200">
              <ShieldCheck size={32} strokeWidth={2.5} />
            </div>
          </div>

          <h2 className="mt-5 text-center text-3xl font-heading font-extrabold text-slate-900">
            Verify Your Email
          </h2>
          <p className="mt-2 text-center text-sm text-slate-500">
            Enter the 6-digit verification code or click the confirmation link sent to your inbox
          </p>
        </div>

        {error && (
          <div className="bg-red-50 text-red-600 p-3.5 rounded-xl text-sm text-center border border-red-100">
            {error}
          </div>
        )}

        {success && (
          <div className="bg-emerald-50 text-emerald-700 p-3.5 rounded-xl text-sm text-center border border-emerald-200 flex items-center justify-center gap-2">
            <CheckCircle2 size={18} className="shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <form className="space-y-5" onSubmit={handleVerify}>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Email address
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <Mail className="h-5 w-5 text-slate-400" />
              </div>
              <input
                name="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="appearance-none block w-full pl-10 pr-3 py-3 border border-slate-200 rounded-xl placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent text-slate-900 bg-slate-50 focus:bg-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              6-Digit OTP Code
            </label>
            <input
              name="otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              maxLength={6}
              value={otp}
              onChange={handleOtpChange}
              placeholder="000000"
              className="appearance-none block w-full px-4 py-3.5 border border-slate-200 rounded-xl placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent text-slate-900 bg-slate-50 focus:bg-white text-center text-2xl font-bold tracking-[0.45em]"
            />
          </div>

          <button
            type="submit"
            disabled={loading || otp.length !== 6}
            className="w-full flex items-center justify-center gap-2 py-3 px-4 border border-transparent text-sm font-bold rounded-xl text-white bg-violet-600 hover:bg-violet-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-violet-500 transition-all shadow-lg hover:shadow-xl disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {loading ? 'Verifying...' : 'Verify Email & Continue'}
            {!loading && <ArrowRight className="h-5 w-5" />}
          </button>
        </form>

        <div className="pt-2 text-center space-y-3 border-t border-slate-100">
          <p className="text-xs text-slate-500">
            Didn&apos;t receive the code? Check your spam folder or request a new one.
          </p>
          <button
            type="button"
            onClick={handleResend}
            disabled={cooldown > 0 || resending}
            className="inline-flex items-center gap-2 text-sm font-bold text-violet-600 hover:text-violet-700 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer"
          >
            <RefreshCw size={15} className={resending ? 'animate-spin' : ''} />
            {resending
              ? 'Sending OTP...'
              : cooldown > 0
                ? `Resend OTP in ${cooldown}s`
                : 'Resend OTP'}
          </button>
        </div>

        <div className="text-center">
          <Link to="/login" className="text-xs font-semibold text-slate-500 hover:text-violet-600">
            Already verified? Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
