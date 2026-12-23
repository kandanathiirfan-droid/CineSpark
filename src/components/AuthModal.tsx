import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, Lock, Mail, Phone, User, X } from 'lucide-react';
import { setAuthToken } from '../lib/api';
import { auth, formatFirebaseAuthError, googleProvider } from '../lib/firebase';
import { ensureUserProfile } from '../lib/firestoreDb';
import type { UserProfile } from '../types';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'register';
  contextNote?: string | null;
  onClose: () => void;
  onAuthenticated: (user: UserProfile) => void;
}

type AuthMode = 'login' | 'register' | 'reset';

function cleanEmailInput(raw: string): string {
  return raw.trim().toLowerCase();
}

export function AuthModal({
  open,
  initialMode = 'login',
  contextNote,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [pendingUser, setPendingUser] = useState<UserProfile | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setError(null);
      setInfoMessage(null);
      setPendingUser(null);
      setShowPass(false);
      setMode(initialMode);
    }
  }, [open, initialMode]);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setPassword('');
    setError(null);
    setInfoMessage(null);
    setPendingUser(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);

    const normalizedEmail = cleanEmailInput(email);
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    if (mode === 'reset') {
      setSubmitting(true);
      try {
        await sendPasswordResetEmail(auth, normalizedEmail);
        setInfoMessage(
          `Password reset link sent to ${normalizedEmail}. Check your inbox (and spam folder) to set a new password.`
        );
      } catch (err) {
        setError(formatFirebaseAuthError(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const currentPassword = password;
    if (currentPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setSubmitting(true);
    try {
      setAuthToken(null);

      if (mode === 'register') {
        const cleanName = name.trim();
        const cleanPhone = phone.trim();
        if (cleanName.length < 2) {
          setError('Please enter your full name (at least 2 characters).');
          setSubmitting(false);
          return;
        }

        const cred = await createUserWithEmailAndPassword(auth, normalizedEmail, currentPassword);
        setPassword('');

        // Best-effort Firebase profile displayName + optional email verification
        await updateProfile(cred.user, { displayName: cleanName.slice(0, 80) }).catch(() => {});
        let verificationSent = false;
        try {
          await sendEmailVerification(cred.user);
          verificationSent = true;
        } catch {
          // Non-blocking: account and Firestore profile still work
        }

        const profile = await ensureUserProfile(cred.user, {
          name: cleanName,
          phone: cleanPhone || undefined,
        });
        setPendingUser(profile);
        setInfoMessage(
          verificationSent
            ? `Account created and saved to Cloud Firestore! We also sent a verification email to ${normalizedEmail}.`
            : 'Account created and saved to Cloud Firestore! You can start booking tickets right away.'
        );
      } else {
        const cred = await signInWithEmailAndPassword(auth, normalizedEmail, currentPassword);
        setPassword('');
        const profile = await ensureUserProfile(cred.user);
        onAuthenticated(profile);
        onClose();
      }
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setInfoMessage(null);
    setGoogleLoading(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setAuthToken(null);
      setPassword('');
      const profile = await ensureUserProfile(cred.user);
      onAuthenticated(profile);
      onClose();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError(null);
      } else {
        setError(formatFirebaseAuthError(err));
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleContinueAfterRegister = () => {
    if (pendingUser) {
      onAuthenticated(pendingUser);
    }
    setInfoMessage(null);
    setPendingUser(null);
    setPassword('');
    onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label={
            mode === 'register'
              ? 'Create Movie Magic account'
              : mode === 'reset'
                ? 'Reset Movie Magic password'
                : 'Sign in to Movie Magic'
          }
          onClick={pendingUser ? handleContinueAfterRegister : onClose}
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-[#05030a]/86 backdrop-blur-md no-print"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 12 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#130c24] border border-white/15 p-6 shadow-[0_32px_84px_rgba(0,0,0,0.78)]"
          >
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <p className="text-[11px] font-mono-tech text-[#f4c44e]">FIREBASE CLOUD AUTH</p>
                <h2 className="font-display text-3xl font-bold text-white leading-tight mt-0.5">
                  {pendingUser
                    ? 'Account Created'
                    : mode === 'register'
                      ? 'Create Account'
                      : mode === 'reset'
                        ? 'Reset Password'
                        : 'Welcome Back'}
                </h2>
              </div>
              <button
                type="button"
                onClick={pendingUser ? handleContinueAfterRegister : onClose}
                aria-label="Close sign in dialog"
                className="p-1.5 rounded-full bg-white/8 hover:bg-[#f02aa6] text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {pendingUser ? (
              <div className="space-y-4">
                <div className="rounded-xl p-4 border bg-emerald-500/10 border-emerald-400/35 text-emerald-100 text-sm leading-relaxed flex gap-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">Signed in as {pendingUser.name}</p>
                    <p className="text-xs opacity-90">{infoMessage}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleContinueAfterRegister}
                  className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-sm font-semibold text-white transition-all"
                >
                  Continue to Movie Magic
                </button>
              </div>
            ) : (
              <>
                {contextNote && (
                  <p className="mb-4 text-xs text-[#f4c44e] bg-[#f4c44e]/10 border border-[#f4c44e]/25 rounded-lg px-3 py-2">
                    {contextNote}
                  </p>
                )}

                {mode !== 'reset' && (
                  <>
                    <button
                      type="button"
                      onClick={handleGoogleSignIn}
                      disabled={googleLoading || submitting}
                      className="w-full mb-4 py-2.5 px-4 rounded-xl bg-white hover:bg-[#f2eefc] disabled:opacity-60 text-sm font-semibold text-[#130c24] flex items-center justify-center gap-2.5 shadow-[0_6px_18px_rgba(255,255,255,0.12)] transition-colors"
                    >
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                        />
                      </svg>
                      {googleLoading ? 'Connecting to Google…' : 'Continue with Google'}
                    </button>

                    <div className="flex items-center gap-3 mb-4 text-[11px] text-[#8d7fae]">
                      <span className="h-px flex-1 bg-white/10" />
                      <span>OR EMAIL & PASSWORD</span>
                      <span className="h-px flex-1 bg-white/10" />
                    </div>

                    {/* Segmented toggle */}
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0a0614] border border-white/10 mb-5">
                      <button
                        type="button"
                        onClick={() => switchMode('login')}
                        className={`py-2 text-xs font-semibold rounded-lg transition-colors ${
                          mode === 'login' ? 'bg-[#f02aa6] text-white' : 'text-[#afa4c7] hover:text-white'
                        }`}
                      >
                        Sign In
                      </button>
                      <button
                        type="button"
                        onClick={() => switchMode('register')}
                        className={`py-2 text-xs font-semibold rounded-lg transition-colors ${
                          mode === 'register' ? 'bg-[#f02aa6] text-white' : 'text-[#afa4c7] hover:text-white'
                        }`}
                      >
                        Register
                      </button>
                    </div>
                  </>
                )}

                {mode === 'reset' && (
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#cbbfe5] hover:text-[#f4c44e] transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Back to Sign In
                  </button>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                  {mode === 'register' && (
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-[#cbbfe5]">Full name</span>
                      <div className="relative">
                        <User className="w-4 h-4 text-[#8d7fae] absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          minLength={2}
                          maxLength={80}
                          autoComplete="name"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="Aarav Nair"
                          className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-[#0a0614] border border-white/12 focus:border-[#f02aa6] text-sm text-white placeholder-[#72658d] outline-none transition-colors"
                        />
                      </div>
                    </label>
                  )}

                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[#cbbfe5]">Email address</span>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-[#8d7fae] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        onBlur={() => setEmail((prev) => cleanEmailInput(prev))}
                        placeholder="you@example.com"
                        className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-[#0a0614] border border-white/12 focus:border-[#f02aa6] text-sm text-white placeholder-[#72658d] outline-none transition-colors"
                      />
                    </div>
                  </label>

                  {mode === 'register' && (
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-[#cbbfe5]">
                        Mobile number <span className="text-[#8d7fae]">(optional, saved for alerts)</span>
                      </span>
                      <div className="relative">
                        <Phone className="w-4 h-4 text-[#8d7fae] absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="tel"
                          maxLength={20}
                          autoComplete="tel"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder="+919876543210"
                          className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-[#0a0614] border border-white/12 focus:border-[#f02aa6] text-sm text-white placeholder-[#72658d] outline-none transition-colors"
                        />
                      </div>
                    </label>
                  )}

                  {mode !== 'reset' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="mm-auth-password" className="text-xs font-medium text-[#cbbfe5]">
                          Password
                        </label>
                        {mode === 'login' && (
                          <button
                            type="button"
                            onClick={() => switchMode('reset')}
                            className="text-[11px] font-medium text-[#f4c44e] hover:underline"
                          >
                            Forgot password?
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-[#8d7fae] absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          id="mm-auth-password"
                          type={showPass ? 'text' : 'password'}
                          required
                          minLength={6}
                          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="At least 6 characters"
                          className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-[#0a0614] border border-white/12 focus:border-[#f02aa6] text-sm text-white placeholder-[#72658d] outline-none transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPass((v) => !v)}
                          aria-label={showPass ? 'Hide password' : 'Show password'}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9b8eb7] hover:text-white"
                        >
                          {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  )}

                  {mode === 'reset' && (
                    <p className="text-xs text-[#a99cc4] leading-relaxed">
                      Enter the email address for your account and Firebase will send a secure password reset link.
                    </p>
                  )}

                  {mode === 'register' && (
                    <p className="text-[11px] text-[#9f93ba] leading-relaxed">
                      Passwords are managed securely by Firebase Authentication — never stored in plain text. Your profile and bookings save directly to Cloud Firestore.
                    </p>
                  )}

                  {infoMessage && (
                    <div className="rounded-lg bg-emerald-500/12 border border-emerald-400/35 px-3 py-2 text-xs text-emerald-100 flex items-start gap-2 leading-relaxed">
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-300 mt-0.5" />
                      <span>{infoMessage}</span>
                    </div>
                  )}

                  {error && (
                    <div className="rounded-lg bg-rose-500/12 border border-rose-400/35 px-3 py-2 text-xs text-rose-100 flex items-start gap-2 leading-relaxed">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-300 mt-0.5" />
                      <span>{error}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || googleLoading}
                    className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] disabled:opacity-60 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(240,42,166,0.35)] transition-all"
                  >
                    {submitting
                      ? mode === 'register'
                        ? 'Creating account…'
                        : mode === 'reset'
                          ? 'Sending reset link…'
                          : 'Signing in…'
                      : mode === 'register'
                        ? 'Create Account'
                        : mode === 'reset'
                          ? 'Send Reset Link'
                          : 'Sign In'}
                  </button>
                </form>
              </>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
