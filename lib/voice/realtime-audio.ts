const TARGET_SAMPLE_RATE = 16_000;

export function encodePcm16Base64(samples: Float32Array, sourceSampleRate: number): string {
  if (!Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new Error('Audio sample rate must be a positive number.');
  }
  if (samples.length === 0) return '';

  const ratio = sourceSampleRate / TARGET_SAMPLE_RATE;
  const outputLength = Math.floor(samples.length / ratio);
  const bytes = new Uint8Array(outputLength * 2);
  const dataView = new DataView(bytes.buffer);

  for (let i = 0; i < outputLength; i++) {
    const position = i * ratio;
    const index = Math.floor(position);
    const nextIndex = Math.min(index + 1, samples.length - 1);
    const fraction = position - index;
    const interpolated = samples[index] * (1 - fraction) + samples[nextIndex] * fraction;
    const clamped = Math.max(-1, Math.min(1, interpolated));
    const pcmSample = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    dataView.setInt16(i * 2, pcmSample, true);
  }

  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    const end = Math.min(offset + 0x8000, bytes.length);
    const codeUnits: number[] = [];
    for (let i = offset; i < end; i++) codeUnits.push(bytes[i]);
    binary += String.fromCharCode.apply(null, codeUnits);
  }
  return btoa(binary);
}
