'use client';

import React from 'react';
import { getTimePeriodIllustration, type TimePeriodKey } from '@/lib/schedule/farm-tasks';

interface TimePeriodIllustrationProps {
  startTime: string;
  className?: string;
}

const PERIOD_LABELS: Record<TimePeriodKey, string> = {
  sunrise: '5:00 AM – 7:00 AM · Sunrise',
  morning: '7:00 AM – 10:00 AM · Morning',
  daytime: '10:00 AM – 3:00 PM · Daytime',
  afternoon: '3:00 PM – 5:00 PM · Afternoon',
  sunset: '5:00 PM – 7:00 PM · Sunset',
  night: '7:00 PM – 5:00 AM · Night',
};

export default function TimePeriodIllustration({
  startTime,
  className = 'w-20 h-16',
}: TimePeriodIllustrationProps) {
  const period = getTimePeriodIllustration(startTime);
  const title = PERIOD_LABELS[period];

  return (
    <div
      className={`relative overflow-hidden rounded-xl border border-line/70 flex-shrink-0 shadow-xs ${className}`}
      title={title}
      aria-label={title}
    >
      {period === 'sunrise' && (
        <svg viewBox="0 0 96 72" className="w-full h-full" role="img" aria-label={title}>
          <defs>
            <linearGradient id="sky-sunrise" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FDE68A" />
              <stop offset="55%" stopColor="#FDBA74" />
              <stop offset="100%" stopColor="#FB923C" />
            </linearGradient>
          </defs>
          <rect width="96" height="72" fill="url(#sky-sunrise)" />
          <circle cx="48" cy="46" r="14" fill="#FEF08A" opacity="0.95" />
          <path d="M0 50 Q24 40 48 47 T96 45 L96 72 L0 72 Z" fill="#4D7C0F" />
          <path d="M0 57 Q30 50 60 56 T96 54 L96 72 L0 72 Z" fill="#365314" />
          <path d="M10 64 Q48 58 86 65" stroke="#84CC16" strokeWidth="1.5" fill="none" opacity="0.6" />
        </svg>
      )}

      {period === 'morning' && (
        <svg viewBox="0 0 96 72" className="w-full h-full" role="img" aria-label={title}>
          <defs>
            <linearGradient id="sky-morning" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#BAE6FD" />
              <stop offset="100%" stopColor="#FEF9C3" />
            </linearGradient>
          </defs>
          <rect width="96" height="72" fill="url(#sky-morning)" />
          <circle cx="24" cy="22" r="10" fill="#FACC15" />
          <path d="M0 46 Q28 38 56 45 T96 42 L96 72 L0 72 Z" fill="#65A30D" />
          <path d="M0 55 Q34 49 68 55 T96 53 L96 72 L0 72 Z" fill="#3F6212" />
          <path d="M12 62 L24 62 M34 60 L48 60 M58 63 L76 63" stroke="#BEF264" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )}

      {period === 'daytime' && (
        <svg viewBox="0 0 96 72" className="w-full h-full" role="img" aria-label={title}>
          <defs>
            <linearGradient id="sky-day" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="100%" stopColor="#E0F2FE" />
            </linearGradient>
          </defs>
          <rect width="96" height="72" fill="url(#sky-day)" />
          <circle cx="70" cy="18" r="10" fill="#FDE047" />
          <circle cx="70" cy="18" r="14" fill="#FDE047" opacity="0.28" />
          <ellipse cx="26" cy="20" rx="11" ry="5" fill="#FFFFFF" opacity="0.85" />
          <path d="M0 48 Q30 42 60 47 T96 46 L96 72 L0 72 Z" fill="#16A34A" />
          <path d="M0 56 Q40 52 96 57 L96 72 L0 72 Z" fill="#15803D" />
        </svg>
      )}

      {period === 'afternoon' && (
        <svg viewBox="0 0 96 72" className="w-full h-full" role="img" aria-label={title}>
          <defs>
            <linearGradient id="sky-afternoon" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7DD3FC" />
              <stop offset="65%" stopColor="#FDE68A" />
              <stop offset="100%" stopColor="#FCD34D" />
            </linearGradient>
          </defs>
          <rect width="96" height="72" fill="url(#sky-afternoon)" />
          <circle cx="74" cy="30" r="10" fill="#F59E0B" />
          <path d="M0 49 Q26 42 54 48 T96 46 L96 72 L0 72 Z" fill="#4D7C0F" />
          <path d="M0 58 Q36 53 72 58 T96 56 L96 72 L0 72 Z" fill="#3F6212" />
        </svg>
      )}

      {period === 'sunset' && (
        <svg viewBox="0 0 96 72" className="w-full h-full" role="img" aria-label={title}>
          <defs>
            <linearGradient id="sky-sunset" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7C2D12" />
              <stop offset="45%" stopColor="#EA580C" />
              <stop offset="100%" stopColor="#FDBA74" />
            </linearGradient>
          </defs>
          <rect width="96" height="72" fill="url(#sky-sunset)" />
          <circle cx="48" cy="46" r="13" fill="#FB923C" />
          <path d="M0 49 Q25 43 52 48 T96 47 L96 72 L0 72 Z" fill="#365314" />
          <path d="M0 58 Q32 53 66 58 T96 56 L96 72 L0 72 Z" fill="#1A2E05" />
        </svg>
      )}

      {period === 'night' && (
        <svg viewBox="0 0 96 72" className="w-full h-full" role="img" aria-label={title}>
          <defs>
            <linearGradient id="sky-night" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0F172A" />
              <stop offset="100%" stopColor="#1E293B" />
            </linearGradient>
          </defs>
          <rect width="96" height="72" fill="url(#sky-night)" />
          <circle cx="70" cy="20" r="8" fill="#F8FAFC" />
          <circle cx="74" cy="18" r="7" fill="#0F172A" />
          <circle cx="20" cy="16" r="1.3" fill="#FEF08A" />
          <circle cx="36" cy="24" r="1" fill="#E2E8F0" />
          <circle cx="52" cy="13" r="1.4" fill="#FEF08A" />
          <circle cx="15" cy="34" r="1" fill="#E2E8F0" />
          <path d="M0 50 Q28 43 56 49 T96 47 L96 72 L0 72 Z" fill="#1E293B" />
          <path d="M0 58 Q36 53 72 58 T96 56 L96 72 L0 72 Z" fill="#0F172A" />
        </svg>
      )}
    </div>
  );
}
