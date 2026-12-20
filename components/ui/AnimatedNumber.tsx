'use client';

import React, { useEffect, useState } from 'react';
import { useMotionValue, useSpring, useReducedMotion } from 'framer-motion';

interface AnimatedNumberProps {
  value: number | string;
  precision?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

/**
 * AnimatedNumber: Smoothly tweens numeric statistics over ~400-600ms
 * Provides live tactile feedback on IoT sensor updates without snapping.
 * Automatically falls back to instant rendering when prefers-reduced-motion is active.
 */
export function AnimatedNumber({
  value,
  precision = 1,
  prefix = '',
  suffix = '',
  className = '',
}: AnimatedNumberProps) {
  const numericValue = typeof value === 'number' ? value : parseFloat(String(value)) || 0;
  const shouldReduceMotion = useReducedMotion();

  const motionValue = useMotionValue(numericValue);
  const springValue = useSpring(motionValue, {
    stiffness: 110,
    damping: 22,
    restDelta: 0.01,
  });

  const [displayValue, setDisplayValue] = useState<string>(() =>
    numericValue.toFixed(precision)
  );

  useEffect(() => {
    if (shouldReduceMotion) {
      setDisplayValue(numericValue.toFixed(precision));
      return;
    }
    motionValue.set(numericValue);
  }, [numericValue, shouldReduceMotion, precision, motionValue]);

  useEffect(() => {
    if (shouldReduceMotion) return;

    const unsubscribe = springValue.on('change', (latest) => {
      setDisplayValue(latest.toFixed(precision));
    });

    return () => unsubscribe();
  }, [springValue, precision, shouldReduceMotion]);

  if (shouldReduceMotion) {
    return (
      <span className={className}>
        {prefix}
        {numericValue.toFixed(precision)}
        {suffix}
      </span>
    );
  }

  return (
    <span className={className}>
      {prefix}
      {displayValue}
      {suffix}
    </span>
  );
}
