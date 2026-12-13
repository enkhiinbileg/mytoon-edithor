import { useEffect, useState } from 'react';

export const clockDuration = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
};

export type VoiceSnapshot = {
  stage: string;
  percent: number;
  partIndex?: number;
  totalParts?: number;
  audioSeconds?: number;
  etaSeconds?: number | null;
  received: number;
};

export default function VoiceProgress({ start, snapshot, message }: {
  start: number; snapshot: VoiceSnapshot; message: string;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const { percent, partIndex, totalParts, audioSeconds, etaSeconds, received, stage } = snapshot;
  const eta = etaSeconds ? received + etaSeconds * 1000 : null;
  const remaining = eta ? Math.ceil((eta - now) / 1000) : null;
  const video = stage === 'chunk-start' || stage === 'chunk';
  const title = video ? 'Дүрс тааруулалт' : 'Хоолой үүсгэх';
  const finish = eta && remaining && remaining > 0
    ? new Date(eta).toLocaleTimeString('en-GB', { hour12: false }) : null;
  return (
    <section style={{ flexShrink: 0, background: '#151924', borderTop: '1px solid #31394e',
      padding: '13px 20px', fontSize: 12, fontVariantNumeric: 'tabular-nums', color: '#c6cde3' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <strong style={{ color: '#f1f5ff' }}>{title}</strong>
        {partIndex != null && !!totalParts && <span>{partIndex} / {totalParts} хэсэг бэлэн</span>}
        {audioSeconds != null && <span>Аудио {clockDuration(audioSeconds)}</span>}
        <strong style={{ marginLeft: 'auto', fontSize: 16, color: '#62dfbd' }}>{percent.toFixed(1)}%</strong>
      </div>
      <div role="progressbar" aria-label={title} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
        style={{ height: 6, borderRadius: 4, background: '#303749', overflow: 'hidden', margin: '9px 0' }}>
        <div style={{ width: percent + '%', height: '100%', background: 'linear-gradient(90deg,#7778fa,#41d6ac)', transition: 'width .2s' }} />
      </div>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        <span>Зарцуулсан <b>{clockDuration((now - start) / 1000)}</b></span>
        {stage === 'tts' && percent < 100 && (finish && remaining != null ? <>
          <span>Уншихад үлдсэн <b>≈ {clockDuration(remaining)}</b></span>
          <span>Уншиж дуусах <b>≈ {finish}</b></span>
        </> : <span>{eta ? 'Хугацааг шинэчилж байна…' : 'Үлдэх хугацааг тооцоолж байна…'}</span>)}
      </div>
      <div style={{ marginTop: 6, color: '#a6b1c9', overflowWrap: 'anywhere' }}>{message}</div>
    </section>
  );
}
