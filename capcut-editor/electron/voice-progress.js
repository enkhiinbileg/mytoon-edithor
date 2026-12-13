'use strict';

// Voice Studio splits each editor part again. Count its completed text across
// the whole script, including previously merged parts, without counting pauses.
function createVoiceProgress(plan) {
  const totalChars = plan.reduce((n, p) => n + p.char_count, 0);
  const totalParts = plan.reduce((n, p) => n + p.chunk_count, 0);
  let baseChars = 0, baseParts = 0, baseSeconds = 0, baseAudio = 0;
  let lastPart = -1, lastCount = -1, lastStatus = '';
  return (index, job) => {
    if (index < lastPart || (index === lastPart && job.done_chunks === lastCount && job.status === lastStatus)) return;
    lastStatus = job.status;
    lastPart = index;
    lastCount = job.done_chunks;
    let chars = baseChars, seconds = baseSeconds;
    for (const chunk of job.chunks) {
      if (chunk.status !== 'done') continue;
      chars += Array.from(chunk.text).length;
      seconds += chunk.gen_s || 0;
    }
    const completedCount = baseParts + job.done_chunks;
    const audioSeconds = baseAudio + job.total_audio_s;
    const finished = job.done_chunks === job.total_chunks && job.status === 'done';
    const last = finished && index === plan.length - 1;
    const percent = last ? 100 : Math.min(99.9, Math.floor(1000 * chars / Math.max(1, totalChars)) / 10);
    // gen_s excludes checkpoint loading, queue time and encoding.
    const etaSeconds = !last && seconds > 0 && chars > 0
      ? Math.ceil(seconds * Math.max(0, totalChars - chars) / chars) : null;
    if (finished) {
      baseParts = completedCount;
      baseChars = chars;
      baseSeconds = seconds;
      baseAudio = audioSeconds;
    }
    return { completedCount, totalChunks: totalParts, percent, etaSeconds, audioSeconds,
      message: finished ? 'Уншсан хэсгүүдийг MP3 болгож байна…'
        : job.status === 'preparing' ? 'Vast.ai · Холболт бэлтгэж байна…'
        : job.status === 'routing' ? 'Vast.ai · GPU бэлэн болохыг хүлээж байна. Нэг багцын хязгаар 10 минут. Хувь нь бэлэн аудиог заана.'
        : job.status === 'synthesizing' ? 'Vast.ai · GPU сонгогдлоо. Аудио хүлээж байна…'
        : job.status === 'queued' ? 'Хоолой үүсгэхээр хүлээж байна…' : 'Монгол текстийг уншиж байна…' };
  };
}
module.exports = { createVoiceProgress };
