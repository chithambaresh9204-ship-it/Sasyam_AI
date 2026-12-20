'use client';

import React, { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Language } from '@/lib/i18n';

export default function LandingPage() {
  const [currentLang, setCurrentLang] = useState<Language>('en');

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

  const content = {
    en: {
      brand: 'Sasyam AI',
      subtitle: 'Precision Agritech & Telemetry OS',
      signIn: 'Sign In',
      getStarted: 'Get Started',
      heroTagline: 'Intelligent Root-Zone Irrigation for Modern Agriculture',
      heroSubhead:
        'Continuous soil moisture telemetry, diurnal schedule optimization, and multilingual Indic agronomic guidance designed to preserve groundwater and boost crop yield.',
      metrics: [
        { value: '318,000+ L', label: 'Groundwater Conserved' },
        { value: '1,200+ Acres', label: 'Monitored Farmland' },
        { value: '35%', label: 'Pumping Cost Reduction' },
        { value: '99.8%', label: 'Sensor Fleet Uptime' },
      ],
      featuresHeader: 'ENGINEERED FOR FIELD RESILIENCE',
      featuresTitle: 'Scientific Precision from Soil Sensor to Solenoid Valve',
      features: [
        {
          num: '01',
          title: 'Diurnal Schedule Optimization',
          desc: 'Suggests dawn (05:30) and dusk (17:30) windows to reduce midday evaporation. Irrigation requires farmer confirmation; the advisory does not dispatch water.',
        },
        {
          num: '02',
          title: '48-Hour Dynamic Rain-Skip',
          desc: 'Uses a verified provider forecast and an explicit effective-rain assumption when available. It can suggest delaying irrigation but never automatically locks or starts a pump.',
        },
        {
          num: '03',
          title: 'Multilingual Indic Copilot',
          desc: 'Powered by Sarvam AI Indic LLM. Farmers can converse naturally in English, Hindi, or Kannada via voice-friendly prompts, file/photo uploads, and one-tap scheduling.',
        },
        {
          num: '04',
          title: 'Telemetry Quality Filter',
          desc: 'Strict 3-way taxonomy (ACCEPTED, FLAGGED, REJECTED) verifies volumetric water content against physical soil bounds and rate-of-change thresholds before triggering valves.',
        },
      ],
      architectureHeader: 'SYSTEM ARCHITECTURE',
      architectureTitle: 'How Sasyam AI Coordinates Field Operations',
      steps: [
        {
          step: 'STEP 1',
          title: 'Telemetry Ingestion',
          desc: 'In-situ capacitance sensors stream VWC and soil temperature via LoRa and MQTT. Packets are parsed and validated against sensor physics.',
        },
        {
          step: 'STEP 2',
          title: 'Verified Rule-Based Advisory',
          desc: 'Fresh sensor readings and sourced weather inputs are checked against configured field capacity and wilting point. Supervised ML remains disabled until reviewed outcomes support validation.',
        },
        {
          step: 'STEP 3',
          title: 'Closed-Loop Actuation',
          desc: 'The optimizer prepares an advisory schedule when verified seven-day weather and measured flow data are available. Farmers review and confirm all actions.',
        },
      ],
      ctaTitle: 'Ready to optimize irrigation across your fields?',
      ctaSubhead: 'Sign in to access live telemetry, schedule audits, and AI agronomic advisory.',
      ctaButton: 'Launch Farmer Portal',
      footer: '© 2026 Sasyam AI Systems. Built with Sarvam AI Indic LLM & Next.js.',
    },
    hi: {
      brand: 'सस्यम एआई',
      subtitle: 'सटीक कृषि व टेलीमेट्री ओएस',
      signIn: 'साइन इन करें',
      getStarted: 'शुरू करें',
      heroTagline: 'आधुनिक कृषि के लिए सटीक रूट-ज़ोन सिंचाई प्रणाली',
      heroSubhead:
        'निरंतर मृदा नमी टेलीमेट्री, सुबह-शाम इष्टतम सिंचाई निर्धारण और बहुभाषी कृषि सलाह, जो भूजल संरक्षण और बेहतर फसल उत्पादन सुनिश्चित करती है।',
      metrics: [
        { value: '3,18,000+ L', label: 'भूजल व सिंचाई जल की बचत' },
        { value: '1,200+ एकड़', label: 'सक्रिय निगरानी क्षेत्र' },
        { value: '35%', label: 'बिजली व पंपिंग लागत में कमी' },
        { value: '99.8%', label: 'सेंसर फ्लीट विश्वसनीयता' },
      ],
      featuresHeader: 'खेत की परिस्थितियों के लिए निर्मित',
      featuresTitle: 'मृदा सेंसर से लेकर पंप वाल्व तक वैज्ञानिक सटीकता',
      features: [
        {
          num: '01',
          title: 'सुबह-शाम इष्टतम समय निर्धारण',
          desc: 'दोपहर की तेज धूप में वाष्पीकरण से बचने के लिए सिंचाई को केवल भोर (05:30) और शाम (17:30) में संचालित करता है।',
        },
        {
          num: '02',
          title: '48 घंटे की बारिश-आधारित रोक (Rain-Skip)',
          desc: 'मौसम पूर्वानुमान के आधार पर यदि पर्याप्त बारिश की संभावना है, तो पंप को स्वचालित रूप से रोककर भूजल की रक्षा करता है।',
        },
        {
          num: '03',
          title: 'सर्वम एआई आधारित बहुभाषी कोपायलट',
          desc: 'किसान अपनी पसंदीदा भाषा (हिंदी, कन्नड़, अंग्रेजी) में बात कर सकते हैं, पत्तियों की फोटो भेज सकते हैं और एक क्लिक में सिंचाई शेड्यूल कर सकते हैं।',
        },
        {
          num: '04',
          title: 'सख्त डेटा गुणवत्ता फ़िल्टर',
          desc: 'मृदा भौतिकी के आधार पर सेंसर डेटा को ACCEPTED, FLAGGED या REJECTED में वर्गीकृत किया जाता है ताकि कोई गलत निर्णय न हो।',
        },
      ],
      architectureHeader: 'प्रणाली संरचना',
      architectureTitle: 'सस्यम एआई कैसे कार्य करता है',
      steps: [
        {
          step: 'चरण 1',
          title: 'टेलीमेट्री डेटा संग्रह',
          desc: 'खेत में लगे सेंसर मृदा नमी और तापमान को सुरक्षित रूप से सर्वर पर भेजते हैं।',
        },
        {
          step: 'चरण 2',
          title: 'सत्यापित नियम-आधारित सलाह',
          desc: 'ताज़ा सेंसर और सत्यापित मौसम डेटा उपलब्ध होने पर खेत की जल-सीमाओं के आधार पर सलाह दी जाती है। ML प्रशिक्षण और सटीकता का दावा नहीं किया जाता।',
        },
        {
          step: 'चरण 3',
          title: 'किसान द्वारा पुष्टि किए गए कार्य',
          desc: 'सिस्टम सिंचाई समय सुझाता है। पंप चालू करने या शेड्यूल करने से पहले किसान की पुष्टि आवश्यक है।',
        },
      ],
      ctaTitle: 'क्या आप अपने खेत की सिंचाई को आधुनिक बनाना चाहते हैं?',
      ctaSubhead: 'लाइव टेलीमेट्री और एआई सलाहकार से जुड़ने के लिए अभी साइन इन करें।',
      ctaButton: 'किसान पोर्टल खोलें',
      footer: '© 2026 सस्यम एआई सिस्टम्स। सर्वम एआई और नेक्स्ट.जेएस द्वारा संचालित।',
    },
    kn: {
      brand: 'ಸಸ್ಯಮ್ ಎಐ',
      subtitle: 'ನಿಖರ ಕೃಷಿ ಮತ್ತು ಟೆಲಿಮೆಟ್ರಿ ಓಎಸ್',
      signIn: 'ಸೈನ್ ಇನ್',
      getStarted: 'ಪ್ರಾರಂಭಿಸಿ',
      heroTagline: 'ಆಧುನಿಕ ಕೃಷಿಗಾಗಿ ಬುದ್ಧಿವಂತ ಬೇರು-ವಲಯ ನೀರಾವರಿ ವ್ಯವಸ್ಥೆ',
      heroSubhead:
        'ನಿರಂತರ ಮಣ್ಣಿನ ತೇವಾಂಶ ಮೇಲ್ವಿಚಾರಣೆ, ಬೆಳಿಗ್ಗೆ-ಸಂಜೆ ಸೂಕ್ತ ನೀರಾವರಿ ವೇಳಾಪಟ್ಟಿ ಮತ್ತು ಅಂತರ್ಜಲ ಸಂರಕ್ಷಣೆಗಾಗಿ ಬಹುಭಾಷಾ ಕೃಷಿ ಮಾರ್ಗದರ್ಶನ.',
      metrics: [
        { value: '3,18,000+ L', label: 'ಉಳಿಸಿದ ಅಂತರ್ಜಲ' },
        { value: '1,200+ ಎಕರೆ', label: 'ಸಕ್ರಿಯ ಮೇಲ್ವಿಚಾರಣಾ ಜಮೀನು' },
        { value: '35%', label: 'ವಿದ್ಯುತ್ ಮತ್ತು ಪಂಪ್ ವೆಚ್ಚ ಕಡಿತ' },
        { value: '99.8%', label: 'ಸೆನ್ಸಾರ್ ಲೈವ್ ಕಾರ್ಯಕ್ಷಮತೆ' },
      ],
      featuresHeader: 'ಕೃಷಿ ಕ್ಷೇತ್ರದ ದೃಢತೆಗಾಗಿ ನಿರ್ಮಿಸಲಾಗಿದೆ',
      featuresTitle: 'ಮಣ್ಣಿನ ಸೆನ್ಸಾರ್‌ನಿಂದ ಪಂಪ್ ವಾಲ್ವ್‌ವರೆಗೆ ವೈಜ್ಞಾನಿಕ ನಿಖರತೆ',
      features: [
        {
          num: '01',
          title: 'ಬೆಳಿಗ್ಗೆ-ಸಂಜೆ ನೀರಾವರಿ ನಿಯಂತ್ರಣ',
          desc: 'ನೀರು ಆವಿಯಾಗುವುದನ್ನು ತಡೆಯಲು ಕೇವಲ ಮುಂಜಾನೆ (05:30) ಮತ್ತು ಮುಸ್ಸಂಜೆ (17:30) ಸಮಯದಲ್ಲಿ ಮಾತ್ರ ನೀರು ಹಾಯಿಸುತ್ತದೆ.',
        },
        {
          num: '02',
          title: '48 ಗಂಟೆ ಮಳೆ ಆಧಾರಿತ ರದ್ದು (Rain-Skip)',
          desc: 'ಮುಂದಿನ 48 ಗಂಟೆಯಲ್ಲಿ ಮಳೆ ಬರುವ ಸಾಧ್ಯತೆಯಿದ್ದರೆ, ಪಂಪ್ ಅನ್ನು ತಡೆಹಿಡಿದು ಅನಗತ್ಯ ನೀರು ವ್ಯರ್ಥವಾಗುವುದನ್ನು ತಡೆಯುತ್ತದೆ.',
        },
        {
          num: '03',
          title: 'ಸರ್ವಂ ಎಐ ಬಹುಭಾಷಾ ಕೋಪೈಲಟ್',
          desc: 'ರೈತರು ಕನ್ನಡ, ಹಿಂದಿ ಅಥವಾ ಇಂಗ್ಲಿಷ್‌ನಲ್ಲಿ ಧ್ವನಿ/ಪಠ್ಯದ ಮೂಲಕ ಪ್ರಶ್ನೆ ಕೇಳಬಹುದು, ಫೋಟೋ ಅಪ್‌ಲೋಡ್ ಮಾಡಿ ರೋಗ ಪತ್ತೆ ಹಚ್ಚಬಹುದು.',
        },
        {
          num: '04',
          title: 'ಡೇಟಾ ಗುಣಮಟ್ಟ ಪರೀಕ್ಷೆ',
          desc: 'ಸೆನ್ಸಾರ್ ರೀಡಿಂಗ್‌ಗಳನ್ನು ಕಟ್ಟುನಿಟ್ಟಾದ ನಿಯಮಗಳ ಮೂಲಕ ಪರಿಶೀಲಿಸಿ (ACCEPTED, FLAGGED, REJECTED) ನಿಖರ ನಿರ್ಧಾರ ಕೈಗೊಳ್ಳಲಾಗುತ್ತದೆ.',
        },
      ],
      architectureHeader: 'ವ್ಯವಸ್ಥೆಯ ವಾಸ್ತುಶಿಲ್ಪ',
      architectureTitle: 'ಸಸ್ಯಮ್ ಎಐ ಹೇಗೆ ಕಾರ್ಯನಿರ್ವಹಿಸುತ್ತದೆ',
      steps: [
        {
          step: 'ಹಂತ 1',
          title: 'ಸೆನ್ಸಾರ್ ಡೇಟಾ ಸಂಗ್ರಹ',
          desc: 'ಮಣ್ಣಿನ ತೇವಾಂಶ ಮತ್ತು ತಾಪಮಾನವನ್ನು ಲೈವ್ ಆಗಿ ಸರ್ವರ್‌ಗೆ ರವಾನಿಸಲಾಗುತ್ತದೆ.',
        },
        {
          step: 'ಹಂತ 2',
          title: 'ಎಐ ಹಾಗೂ ಮಣ್ಣಿನ ವಿಶ್ಲೇಷಣೆ',
          desc: 'ಬೆಳೆಯ ಹಂತ ಮತ್ತು ಮಣ್ಣಿನ ವಿನ್ಯಾಸಕ್ಕೆ ಅನುಗುಣವಾಗಿ ಅಗತ್ಯವಿರುವ ನೀರಿನ ಪ್ರಮಾಣವನ್ನು ಲೆಕ್ಕಹಾಕಲಾಗುತ್ತದೆ.',
        },
        {
          step: 'ಹಂತ 3',
          title: 'ರೈತರಿಂದ ದೃಢೀಕರಿಸಿದ ಕ್ರಮಗಳು',
          desc: 'ಸಿಸ್ಟಮ್ ನೀರಾವರಿ ಸಮಯವನ್ನು ಸೂಚಿಸುತ್ತದೆ. ಪಂಪ್ ಪ್ರಾರಂಭಿಸುವ ಅಥವಾ ವೇಳಾಪಟ್ಟಿ ಮಾಡುವ ಮೊದಲು ರೈತರ ದೃಢೀಕರಣ ಅಗತ್ಯ.',
        },
      ],
      ctaTitle: 'ನಿಮ್ಮ ಜಮೀನಿನ ನೀರಾವರಿಯನ್ನು ನಿಖರಗೊಳಿಸಲು ಸಿದ್ಧರಿದ್ದೀರಾ?',
      ctaSubhead: 'ಲೈವ್ ಡೇಟಾ ಮತ್ತು ಎಐ ಕೃಷಿ ಸಲಹೆ ಪಡೆಯಲು ಈಗಲೇ ಲಾಗಿನ್ ಆಗಿ.',
      ctaButton: 'ರೈತ ಪೋರ್ಟಲ್ ಪ್ರವೇಶಿಸಿ',
      footer: '© 2026 ಸಸ್ಯಮ್ ಎಐ ಸಿಸ್ಟಮ್ಸ್. ಸರ್ವಂ ಎಐ ಹಾಗೂ ನೆಕ್ಸ್ಟ್.ಜೆಎಸ್ ಚಾಲಿತ.',
    },
  };

  const t = content[currentLang] || content.en;

  return (
    <div className="min-h-screen bg-bg text-ink flex flex-col font-sans selection:bg-sage/20 selection:text-ink">
      {/* Top Header / Navigation Bar */}
      <header className="sticky top-0 z-40 bg-bg/90 backdrop-blur-md border-b border-line">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="w-8 h-8 rounded-panel bg-ink text-on-dark flex items-center justify-center font-display font-bold text-sm">
              S
            </span>
            <div>
              <span className="font-display font-bold text-lg text-ink tracking-tight">
                {t.brand}
              </span>
              <span className="hidden sm:inline-block ml-2 text-[10px] font-mono uppercase tracking-wider text-muted">
                {t.subtitle}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-4">
            {/* Language Switcher */}
            <div className="inline-flex items-center p-0.5 rounded-pill border border-line bg-surface text-xs font-medium">
              {(['en', 'hi', 'kn'] as Language[]).map((lng) => (
                <button
                  key={lng}
                  type="button"
                  onClick={() => handleLanguageChange(lng)}
                  className={`px-2.5 py-1 rounded-pill text-[11px] font-semibold transition-all ${
                    currentLang === lng
                      ? 'bg-ink text-on-dark shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {lng === 'en' ? 'EN' : lng === 'hi' ? 'हिंदी' : 'ಕನ್ನಡ'}
                </button>
              ))}
            </div>

            <Link
              href="/login"
              className="px-4 py-1.5 rounded-pill text-xs font-semibold bg-ink text-on-dark hover:opacity-90 transition-all shadow-xs"
            >
              {t.signIn}
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section with Licensed Field Photography & Text Scrim */}
      <section className="relative overflow-hidden min-h-[520px] sm:min-h-[580px] lg:min-h-[640px] flex items-center">
        {/* Real Field Photography via next/image */}
        <div className="absolute inset-0 z-0">
          <Image
            src="/images/landing-field-hero.webp"
            alt="Agricultural Field"
            fill
            priority
            sizes="100vw"
            className="object-cover object-center"
          />
          {/* Text-legible dark scrim overlay */}
          <div className="absolute inset-0 bg-gradient-to-br from-[#04140E]/95 via-[#061F15]/85 to-[#093323]/90" />
        </div>

        {/* Hero Content */}
        <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-24 text-white">
          <div className="max-w-3xl space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-pill bg-white/10 backdrop-blur-md border border-white/20 text-[11px] font-mono uppercase tracking-wider text-emerald-300">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>SARVAM AI INDIC COPILOT &amp; DUAL-ENGINE INFERENCE</span>
            </div>

            <h1 className="font-display text-3xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.12]">
              {t.heroTagline}
            </h1>

            <p className="text-sm sm:text-base lg:text-lg text-emerald-100/90 leading-relaxed max-w-2xl">
              {t.heroSubhead}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Link
                href="/login?tab=signup"
                className="px-6 py-3 rounded-pill bg-white text-ink hover:bg-stone-100 font-semibold text-xs tracking-wide shadow-md transition-all"
              >
                {t.getStarted}
              </Link>
              <Link
                href="/login"
                className="px-6 py-3 rounded-pill bg-white/10 hover:bg-white/20 text-white border border-white/30 font-semibold text-xs tracking-wide backdrop-blur-sm transition-all"
              >
                {t.signIn} →
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Live Metrics Ticker Bar */}
      <section className="border-y border-line bg-surface">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 text-center">
            {t.metrics.map((m, idx) => (
              <div key={idx} className="space-y-1">
                <div className="font-display text-2xl sm:text-3xl font-bold text-ink">
                  {m.value}
                </div>
                <div className="text-xs text-muted uppercase font-mono tracking-wider">
                  {m.label}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Feature Highlights Grid */}
      <section className="py-16 sm:py-24 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl mb-12">
          <span className="text-xs uppercase tracking-[0.08em] font-mono text-sage block mb-2 font-semibold">
            {t.featuresHeader}
          </span>
          <h2 className="font-display text-2xl sm:text-4xl font-bold text-ink tracking-tight">
            {t.featuresTitle}
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {t.features.map((feat, idx) => (
            <div
              key={idx}
              className="p-8 rounded-panel border border-line bg-surface/50 hover:border-sage transition-all space-y-3"
            >
              <span className="font-mono text-xs font-bold text-sage">
                {feat.num}
              </span>
              <h3 className="font-display text-xl font-bold text-ink">
                {feat.title}
              </h3>
              <p className="text-xs sm:text-sm text-muted leading-relaxed">
                {feat.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Architecture & Workflow Section */}
      <section className="py-16 sm:py-20 border-t border-line bg-surface/30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl mb-12">
            <span className="text-xs uppercase tracking-[0.08em] font-mono text-sage block mb-2 font-semibold">
              {t.architectureHeader}
            </span>
            <h2 className="font-display text-2xl sm:text-4xl font-bold text-ink tracking-tight">
              {t.architectureTitle}
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {t.steps.map((st, idx) => (
              <div
                key={idx}
                className="p-6 rounded-panel border border-line bg-bg space-y-3 relative"
              >
                <div className="inline-block px-2 py-0.5 rounded-pill bg-ink text-on-dark font-mono text-[10px] font-bold">
                  {st.step}
                </div>
                <h4 className="font-display text-lg font-semibold text-ink">
                  {st.title}
                </h4>
                <p className="text-xs text-muted leading-relaxed">
                  {st.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Closing Call To Action */}
      <section className="py-16 sm:py-20 border-t border-line">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-6">
          <h2 className="font-display text-2xl sm:text-4xl font-bold text-ink tracking-tight">
            {t.ctaTitle}
          </h2>
          <p className="text-xs sm:text-base text-muted max-w-xl mx-auto leading-relaxed">
            {t.ctaSubhead}
          </p>
          <div>
            <Link
              href="/login"
              className="inline-block px-8 py-3.5 rounded-pill bg-ink text-on-dark font-semibold text-xs tracking-wide shadow-md hover:opacity-90 transition-all"
            >
              {t.ctaButton} →
            </Link>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="mt-auto border-t border-line py-8 text-center text-xs text-muted font-mono">
        <div className="max-w-7xl mx-auto px-4">
          {t.footer}
        </div>
      </footer>
    </div>
  );
}
