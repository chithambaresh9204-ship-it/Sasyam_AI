'use client';

import React, { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import { DICTIONARY, Language } from '@/lib/i18n';

export default function LoginPage() {
  const router = useRouter();
  const [currentLang, setCurrentLang] = useState<Language>('en');
  const [tab, setTab] = useState<'signin' | 'signup'>('signin');
  const [isForgot, setIsForgot] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Prefetch dashboard route while user is on /login so post-login redirect is instant
  useEffect(() => {
    router.prefetch('/');
  }, [router]);

  // Clear any existing active session cookie on login page mount so user ALWAYS signs in manually
  useEffect(() => {
    try {
      document.cookie = 'sasyam_active=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    } catch {}
  }, []);

  // Sync language with localStorage on client mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem('sasyam_lang') as Language;
      if (saved && (saved === 'en' || saved === 'hi' || saved === 'kn')) {
        setCurrentLang(saved);
      }
    } catch {}
  }, []);

  const handleLanguageChange = (lang: Language) => {
    setCurrentLang(lang);
    try {
      localStorage.setItem('sasyam_lang', lang);
      document.cookie = `sasyam_lang=${lang}; path=/; max-age=31536000`;
    } catch {}
  };

  const t = DICTIONARY[currentLang] || DICTIONARY.en;

  // Sign In State
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Create Account State
  const [signupForm, setSignupForm] = useState({
    username: '',
    phone: '',
    email: '',
    name: '',
    password: '',
    confirmPassword: '',
  });

  // Forgot Password State
  const [forgotIdentifier, setForgotIdentifier] = useState('');

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  const executeSignIn = async (userVal: string, passVal: string) => {
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: userVal, password: passVal }),
      });
      const data = await res.json();
      if (data.success) {
        // Set manual session active flag in cookie
        document.cookie = 'sasyam_active=1; path=/; max-age=604800';
        showToast(
          currentLang === 'hi'
            ? `स्वागत है, ${data.farmer.name}! डैशबोर्ड लोड हो रहा है...`
            : currentLang === 'kn'
            ? `ಸುಸ್ವಾಗತ, ${data.farmer.name}! ಡ್ಯಾಶ್‌ಬೋರ್ಡ್ ತೆರೆಯಲಾಗುತ್ತಿದೆ...`
            : `Welcome back, ${data.farmer.name}! Loading live dashboard...`,
          'success'
        );
        router.replace('/');
      } else {
        showToast(data.error || (currentLang === 'hi' ? 'अमान्य क्रेडेंशियल्स' : currentLang === 'kn' ? 'ತಪ್ಪಾದ ವಿವರಗಳು' : 'Invalid credentials'), 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Connection error', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSignIn(identifier, password);
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signupForm.password !== signupForm.confirmPassword) {
      showToast(
        currentLang === 'hi'
          ? 'पासवर्ड मेल नहीं खाते'
          : currentLang === 'kn'
          ? 'ಪಾಸ್‌ವರ್ಡ್‌ಗಳು ಹೊಂದಿಕೆಯಾಗುತ್ತಿಲ್ಲ'
          : 'Passwords do not match',
        'error'
      );
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(signupForm),
      });
      const data = await res.json();
      if (data.success) {
        showToast(
          currentLang === 'hi'
            ? 'खाता सफलतापूर्वक बनाया गया! कृपया साइन इन करें।'
            : currentLang === 'kn'
            ? 'ಖಾತೆಯನ್ನು ಯಶಸ್ವಿಯಾಗಿ ರಚಿಸಲಾಗಿದೆ! ದಯವಿಟ್ಟು ಸೈನ್ ಇನ್ ಮಾಡಿ.'
            : 'Account created successfully! Please sign in.',
          'success'
        );
        setIdentifier(data.prefillUsername || signupForm.username);
        setPassword('');
        setTab('signin');
      } else {
        showToast(data.error || 'Failed to create account', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Connection error', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: forgotIdentifier }),
      });
      const data = await res.json();
      showToast(
        data.message || (currentLang === 'hi' ? 'रीसेट निर्देश भेजे गए' : currentLang === 'kn' ? 'ಮರುಹೊಂದಿಸುವ ಸೂಚನೆ ಕಳುಹಿಸಲಾಗಿದೆ' : 'Reset token dispatched'),
        'info'
      );
      setIsForgot(false);
    } catch (err: any) {
      showToast(err.message || 'Connection error', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-bg text-ink font-body selection:bg-emerald-500/20">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-6 right-6 z-50 px-5 py-3 rounded-pill text-xs font-medium tracking-wide shadow-xl transition-all border ${
            toast.type === 'error'
              ? 'bg-rose-950 text-white border-rose-800'
              : toast.type === 'success'
              ? 'bg-emerald-900 text-white border-emerald-600'
              : 'bg-surface-dark text-white border-emerald-900'
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Floating Language Switcher Pill */}
      <div className="fixed top-5 right-5 z-40 bg-surface-dark/95 backdrop-blur-md border border-emerald-500/20 rounded-pill p-1 shadow-2xl flex items-center gap-1">
        {[
          { id: 'en' as Language, label: '🇬🇧 EN' },
          { id: 'hi' as Language, label: '🇮🇳 हिंदी' },
          { id: 'kn' as Language, label: '🌾 ಕನ್ನಡ' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => handleLanguageChange(item.id)}
            className={`px-3 py-1.5 rounded-pill text-xs font-semibold tracking-wide transition-all ${
              currentLang === item.id
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-emerald-300 hover:text-white hover:bg-emerald-950/60'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Left Hero Pane: Rich Forest Emerald SaaS Aesthetic with Field Photography */}
      <section className="w-full lg:w-1/2 text-white p-8 sm:p-12 lg:p-16 flex flex-col justify-between relative overflow-hidden min-h-[460px] lg:min-h-screen">
        {/* Licensed Field Photography via next/image */}
        <div className="absolute inset-0 z-0">
          <Image
            src="/images/auth-field.webp"
            alt="Field Telemetry Background"
            fill
            priority
            sizes="(max-width: 1024px) 100vw, 50vw"
            className="object-cover object-center pointer-events-none"
          />
          {/* Text-legible dark scrim overlay */}
          <div className="absolute inset-0 bg-gradient-to-br from-[#04140E]/95 via-[#061F15]/90 to-[#093323]/92 pointer-events-none" />
        </div>

        {/* Wordmark top */}
        <div className="relative z-10">
          <Link
            href="/landing"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300 hover:text-white transition-colors mb-4 group"
          >
            <span className="group-hover:-translate-x-0.5 transition-transform">←</span>
            <span>
              {currentLang === 'hi'
                ? 'उत्पाद अवलोकन पर वापस जाएं'
                : currentLang === 'kn'
                ? 'ಉತ್ಪನ್ನ ಅವಲೋಕನಕ್ಕೆ ಹಿಂತಿರುಗಿ'
                : 'Back to Product Overview'}
            </span>
          </Link>
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-white font-display text-lg font-bold shadow-lg shadow-emerald-500/20">
              🌱
            </span>
            <span className="font-display text-3xl font-bold tracking-tight text-white">
              {t.auth_brand}
            </span>
          </div>
          <div className="inline-flex items-center gap-2 mt-2 px-3 py-1 rounded-pill bg-emerald-950/80 border border-emerald-500/30 text-[11px] font-mono uppercase tracking-wider text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            Precision Agritech &amp; Telemetry OS
          </div>
        </div>

        {/* Large display tagline mid */}
        <div className="my-8 lg:my-auto max-w-xl relative z-10">
          <h1 className="font-display text-3xl sm:text-4xl lg:text-[44px] font-bold leading-[1.18] text-white tracking-tight">
            {t.auth_tagline}
          </h1>
          <p className="mt-5 text-emerald-200/90 text-sm sm:text-base leading-relaxed">
            {t.auth_desc}
          </p>

          {/* Simulated Real-Time Sensor Telemetry Card */}
          <div className="mt-8 p-5 rounded-panel bg-black/40 border border-emerald-500/20 backdrop-blur-md shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-emerald-900/60 text-xs font-mono">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span>
                <span className="text-emerald-300 font-semibold uppercase">NODE: SNS-F1-001</span>
                <span className="text-emerald-500">• Plot Alpha</span>
              </div>
              <span className="text-emerald-400 text-[11px]">LIVE 1s ago</span>
            </div>

            <div className="grid grid-cols-3 gap-3 pt-3 text-center">
              <div className="p-2.5 rounded-[10px] bg-emerald-950/60 border border-emerald-800/40">
                <span className="text-[10px] uppercase font-mono text-emerald-400 block">Moisture</span>
                <span className="font-display text-xl font-bold text-white">28.4%</span>
                <span className="text-[10px] text-emerald-300 block">Optimal</span>
              </div>
              <div className="p-2.5 rounded-[10px] bg-emerald-950/60 border border-emerald-800/40">
                <span className="text-[10px] uppercase font-mono text-emerald-400 block">Root Temp</span>
                <span className="font-display text-xl font-bold text-white">25.1°C</span>
                <span className="text-[10px] text-emerald-300 block">Healthy</span>
              </div>
              <div className="p-2.5 rounded-[10px] bg-emerald-950/60 border border-emerald-800/40">
                <span className="text-[10px] uppercase font-mono text-emerald-400 block">Rain-Skip</span>
                <span className="font-display text-xl font-bold text-emerald-400">ACTIVE</span>
                <span className="text-[10px] text-emerald-300 block">14.8mm Rain</span>
              </div>
            </div>
          </div>

          {/* Social Proof Stats */}
          <div className="mt-6 grid grid-cols-3 gap-4 pt-4 border-t border-emerald-900/50 text-xs">
            <div>
              <div className="font-display text-xl font-bold text-white">1,200+</div>
              <div className="text-emerald-300 text-[11px]">Acres Deployed</div>
            </div>
            <div>
              <div className="font-display text-xl font-bold text-emerald-400">318k L</div>
              <div className="text-emerald-300 text-[11px]">Water Saved</div>
            </div>
            <div>
              <div className="font-display text-xl font-bold text-white">99.8%</div>
              <div className="text-emerald-300 text-[11px]">Fleet Uptime</div>
            </div>
          </div>
        </div>

        {/* Version tag bottom */}
        <div className="relative z-10 flex items-center justify-between text-xs font-mono text-emerald-400/80 pt-4">
          <span>{t.auth_version}</span>
          <span>Smart Diurnal Irrigation</span>
        </div>
      </section>

      {/* Right Pane: Elevated SaaS Form Card */}
      <section className="w-full lg:w-1/2 bg-bg flex items-center justify-center p-6 sm:p-12 lg:p-16">
        <div className="w-full max-w-[430px] glass-panel p-8 sm:p-10 rounded-panel border border-stone-200/90 shadow-xl">
          {isForgot ? (
            /* Forgot Password Form */
            <div>
              <div className="mb-6">
                <span className="text-xs uppercase tracking-[0.08em] font-bold text-emerald-700 block mb-1">
                  {t.auth_recovery_eyebrow}
                </span>
                <h2 className="font-display text-2xl font-bold text-ink">
                  {t.auth_recovery_title}
                </h2>
                <p className="text-sm text-muted mt-2 leading-relaxed">
                  {t.auth_recovery_desc}
                </p>
              </div>

              <form onSubmit={handleForgotPassword} className="space-y-4">
                <div>
                  <label className="block text-[13px] font-semibold text-ink uppercase tracking-[0.06em] mb-1.5">
                    {t.auth_user_or_phone}
                  </label>
                  <input
                    type="text"
                    required
                    value={forgotIdentifier}
                    onChange={(e) => setForgotIdentifier(e.target.value)}
                    placeholder="Username or phone number"
                    className="w-full border border-stone-300 rounded-[12px] px-4 py-3 text-[15px] bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-gradient-to-r from-emerald-700 to-teal-800 hover:from-emerald-800 hover:to-teal-900 text-white rounded-pill py-3 px-6 text-sm font-semibold tracking-wide shadow-md hover:shadow-lg transition-all disabled:opacity-50 mt-2"
                >
                  {loading ? t.ingest_submitting : t.auth_recovery_btn}
                </button>

                <div className="text-center pt-2">
                  <button
                    type="button"
                    onClick={() => setIsForgot(false)}
                    className="text-xs font-medium text-emerald-700 hover:underline"
                  >
                    ← {t.auth_recovery_back}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div>
              {/* Segmented Tab Switcher */}
              <div className="bg-stone-200/60 p-1 rounded-pill flex items-center mb-6 border border-stone-300/60">
                <button
                  type="button"
                  onClick={() => setTab('signin')}
                  className={`w-1/2 py-2.5 rounded-pill text-sm font-semibold transition-all ${
                    tab === 'signin'
                      ? 'bg-emerald-800 text-white shadow-sm'
                      : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  {t.auth_signin_tab}
                </button>
                <button
                  type="button"
                  onClick={() => setTab('signup')}
                  className={`w-1/2 py-2.5 rounded-pill text-sm font-semibold transition-all ${
                    tab === 'signup'
                      ? 'bg-emerald-800 text-white shadow-sm'
                      : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  {t.auth_signup_tab}
                </button>
              </div>

              {tab === 'signin' ? (
                /* Sign In Form */
                <form onSubmit={handleSignIn} className="space-y-4">
                  <div>
                    <label className="block text-[13px] font-semibold text-ink uppercase tracking-[0.06em] mb-1.5">
                      {t.auth_user_or_phone}
                    </label>
                    <input
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder={t.auth_user_placeholder}
                      className="w-full border border-stone-300 rounded-[12px] px-4 py-3 text-[15px] bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-[13px] font-semibold text-ink uppercase tracking-[0.06em]">
                        {t.auth_password}
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsForgot(true)}
                        className="text-xs text-emerald-700 hover:underline font-medium"
                      >
                        {t.auth_forgot_link}
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={t.auth_password_placeholder}
                        className="w-full border border-stone-300 rounded-[12px] px-4 py-3 pr-12 text-[15px] bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 text-xs font-medium"
                      >
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-800 hover:from-emerald-900 hover:to-teal-900 text-white rounded-pill py-3.5 px-6 text-sm font-semibold tracking-wide shadow-md hover:shadow-lg transition-all disabled:opacity-50 mt-1 flex items-center justify-center gap-2"
                  >
                    {loading ? (
                      <>
                        <span className="w-3.5 h-3.5 rounded-full border-2 border-white/30 border-t-white animate-spin"></span>
                        {t.auth_signing_in}
                      </>
                    ) : (
                      <>
                        {t.auth_signin_btn}
                        <span>→</span>
                      </>
                    )}
                  </button>
                </form>
              ) : (
                /* Create Account Form */
                <form onSubmit={handleSignUp} className="space-y-3.5">
                  <div>
                    <label className="block text-[13px] font-semibold text-ink uppercase tracking-[0.06em] mb-1">
                      {t.auth_new_user} *
                    </label>
                    <input
                      type="text"
                      required
                      pattern="[a-zA-Z0-9_]{3,20}"
                      placeholder="e.g. ramu_patel"
                      value={signupForm.username}
                      onChange={(e) => setSignupForm({ ...signupForm, username: e.target.value })}
                      className="w-full border border-stone-300 rounded-[12px] px-4 py-2.5 text-sm bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-[13px] font-semibold text-ink uppercase tracking-[0.06em] mb-1">
                      {t.auth_phone} *
                    </label>
                    <div className="flex border border-stone-300 rounded-[12px] overflow-hidden focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-500/20 transition-all shadow-sm bg-white">
                      <span className="bg-stone-100 px-3 py-2.5 text-sm text-stone-600 border-r border-stone-300 select-none font-semibold">
                        🇮🇳 +91
                      </span>
                      <input
                        type="text"
                        required
                        pattern="[0-9]{10}"
                        placeholder="9876543210"
                        value={signupForm.phone}
                        onChange={(e) => setSignupForm({ ...signupForm, phone: e.target.value })}
                        className="flex-1 px-3 py-2.5 text-sm bg-transparent text-ink placeholder-muted/60 outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[13px] font-semibold text-ink uppercase tracking-[0.06em] mb-1">
                      {t.auth_email} *
                    </label>
                    <input
                      type="email"
                      required
                      placeholder="ramu@agrifarm.in"
                      value={signupForm.email}
                      onChange={(e) => setSignupForm({ ...signupForm, email: e.target.value })}
                      className="w-full border border-stone-300 rounded-[12px] px-4 py-2.5 text-sm bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-[13px] font-semibold text-ink uppercase tracking-[0.06em] mb-1">
                      {t.auth_name}
                    </label>
                    <input
                      type="text"
                      placeholder={t.auth_name_placeholder}
                      value={signupForm.name}
                      onChange={(e) => setSignupForm({ ...signupForm, name: e.target.value })}
                      className="w-full border border-stone-300 rounded-[12px] px-4 py-2.5 text-sm bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12px] font-semibold text-ink uppercase tracking-[0.06em] mb-1">
                        {t.auth_new_password} *
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={signupForm.password}
                        onChange={(e) => setSignupForm({ ...signupForm, password: e.target.value })}
                        className="w-full border border-stone-300 rounded-[12px] px-3.5 py-2.5 text-sm bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] font-semibold text-ink uppercase tracking-[0.06em] mb-1">
                        {t.auth_confirm_password} *
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={signupForm.confirmPassword}
                        onChange={(e) => setSignupForm({ ...signupForm, confirmPassword: e.target.value })}
                        className="w-full border border-stone-300 rounded-[12px] px-3.5 py-2.5 text-sm bg-white text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all shadow-sm"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-gradient-to-r from-emerald-800 to-teal-800 hover:from-emerald-900 hover:to-teal-900 text-white rounded-pill py-3 px-6 text-sm font-semibold tracking-wide shadow-md hover:shadow-lg transition-all disabled:opacity-50 mt-2"
                  >
                    {loading ? t.auth_creating : t.auth_signup_btn}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
